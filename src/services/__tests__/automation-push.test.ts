import { test } from 'node:test'
import assert from 'node:assert/strict'
import { ExpoPushSender, PushReceiptService } from '../automation/push'

/**
 * Fase 7.1.8 — envio via Expo Push com `fetch` nativo (sem dependência nova).
 *
 * Regras que os testes fixam:
 * - "SENT" significa que a Expo ACEITOU o envio (há ticket) — NÃO que o
 *   dispositivo recebeu a notificação. Entrega só é afirmada após receipt.
 * - Erro de rede é AMBIGUOUS (resultado desconhecido → não reenvia).
 * - Token reportado como inválido pela Expo é DESATIVADO.
 * - Falha de push não derruba as demais ações do motor.
 */

function jsonResponse(body: any, status = 200) {
  return {
    ok: status >= 200 && status < 300,
    status,
    json: async () => body,
    text: async () => JSON.stringify(body),
  } as any
}

function fakeDeps(overrides: any = {}) {
  const calls: any = {
    fetches: [],
    deactivated: [],
    completed: [],
  }
  const tokenRepository = {
    findActiveForUser: async () => [{ token: 'ExponentPushToken[aaa]' }, { token: 'ExponentPushToken[bbb]' }],
    deactivateInvalidTokens: async (tokens: string[]) => {
      calls.deactivated.push(tokens)
      return { count: tokens.length }
    },
    areNotificationsEnabled: async () => true,
  }
  const deps = {
    tokenRepository,
    fetchImpl: async (url: string, init: any) => {
      calls.fetches.push({ url, init })
      return jsonResponse({ data: [{ status: 'ok', id: 'ticket-1' }] })
    },
    pushUrl: 'https://exp.host/--/api/v2/push/send',
    receiptsUrl: 'https://exp.host/--/api/v2/push/getReceipts',
    getAccessToken: () => undefined,
    ...overrides,
  }
  return { deps, calls }
}

test('envia a mensagem para todos os tokens ativos e devolve o ticket', async () => {
  const { deps, calls } = fakeDeps()
  const sender = new ExpoPushSender(deps as any)
  const result = await sender.send('user-1', { title: 'North', body: 'Bom dia' })

  assert.equal(result.status, 'SENT')
  assert.equal(result.ticketId, 'ticket-1')
  const body = JSON.parse(calls.fetches[0].init.body)
  assert.equal(body.length, 2)
  assert.equal(body[0].to, 'ExponentPushToken[aaa]')
  assert.equal(body[0].title, 'North')
})

test('token inválido reportado pela Expo é desativado', async () => {
  const { deps, calls } = fakeDeps({
    // A Expo responde um resultado por token enviado.
    fetchImpl: async () =>
      jsonResponse({
        data: [
          { status: 'error', details: { error: 'DeviceNotRegistered' } },
          { status: 'error', details: { error: 'DeviceNotRegistered' } },
        ],
      }),
  })
  const sender = new ExpoPushSender(deps as any)
  const result = await sender.send('user-1', { title: 'North', body: 'x' })

  assert.equal(result.status, 'FAILED')
  assert.deepEqual(calls.deactivated, [['ExponentPushToken[aaa]', 'ExponentPushToken[bbb]']])
})

test('erro de rede é AMBIGUOUS — não FAILED, para não reenviar', async () => {
  const { deps } = fakeDeps({
    fetchImpl: async () => {
      throw new Error('socket hang up')
    },
  })
  const sender = new ExpoPushSender(deps as any)
  const result = await sender.send('user-1', { title: 'North', body: 'x' })
  assert.equal(result.status, 'AMBIGUOUS')
})

test('sem dispositivo ativo o resultado é NO_DEVICES', async () => {
  const { deps } = fakeDeps({
    tokenRepository: {
      findActiveForUser: async () => [],
      deactivateInvalidTokens: async () => ({ count: 0 }),
      areNotificationsEnabled: async () => true,
    },
  })
  const sender = new ExpoPushSender(deps as any)
  const result = await sender.send('user-1', { title: 'North', body: 'x' })
  assert.equal(result.status, 'NO_DEVICES')
})

test('notificações desativadas nas preferências não enviam nada', async () => {
  const { deps, calls } = fakeDeps({
    tokenRepository: {
      findActiveForUser: async () => [{ token: 'ExponentPushToken[aaa]' }],
      deactivateInvalidTokens: async () => ({ count: 0 }),
      areNotificationsEnabled: async () => false,
    },
  })
  const sender = new ExpoPushSender(deps as any)
  const result = await sender.send('user-1', { title: 'North', body: 'x' })
  assert.equal(result.status, 'DISABLED')
  assert.equal(calls.fetches.length, 0)
})

test('receipt "ok" confirma entrega; receipt "error" marca falha', async () => {
  const { deps, calls } = fakeDeps({
    fetchImpl: async () => jsonResponse({ data: { 'ticket-1': { status: 'ok' }, 'ticket-2': { status: 'error' } } }),
  })
  const service = new PushReceiptService({
    ...deps,
    executionRepository: {
      findEffectsByStatus: async () => [
        { effectKey: 'e1', result: { ticketId: 'ticket-1' } },
        { effectKey: 'e2', result: { ticketId: 'ticket-2' } },
      ],
      completePushEffect: async (effectKey: string, status: string, result?: any) => {
        calls.completed.push({ effectKey, status, result })
        return { effectKey, status }
      },
    },
  } as any)

  const synced = await service.syncReceipts()
  assert.equal(synced, 2)
  assert.deepEqual(calls.completed.map((c: any) => [c.effectKey, c.status]), [
    ['e1', 'DELIVERED'],
    ['e2', 'FAILED'],
  ])
})

test('envio à Expo tem timeout: conexão travada vira AMBIGUOUS em vez de pendurar o tick', async () => {
  const { deps, calls } = fakeDeps({
    timeoutMs: 20,
    fetchImpl: async (_url: string, init: any) => {
      calls.fetches.push({ init })
      if (!init?.signal) return jsonResponse({ data: [{ status: 'ok', id: 'ticket-1' }] })
      return new Promise((_resolve, reject) => {
        init.signal.addEventListener('abort', () => reject(new Error('The operation was aborted')))
      })
    },
  })
  const sender = new ExpoPushSender(deps as any)
  const result = await sender.send('user-1', { title: 'North', body: 'x' })

  assert.ok(calls.fetches[0].init.signal instanceof AbortSignal)
  assert.equal(result.status, 'AMBIGUOUS')
})

test('consulta de receipts também usa timeout e não trava o ciclo', async () => {
  const { deps, calls } = fakeDeps({
    timeoutMs: 20,
    fetchImpl: async (_url: string, init: any) => {
      calls.fetches.push({ init })
      if (!init?.signal) return jsonResponse({ data: {} })
      return new Promise((_resolve, reject) => {
        init.signal.addEventListener('abort', () => reject(new Error('The operation was aborted')))
      })
    },
  })
  const service = new PushReceiptService({
    ...deps,
    executionRepository: {
      findEffectsByStatus: async () => [{ effectKey: 'e1', result: { ticketId: 'ticket-1' } }],
      completePushEffect: async () => ({}),
    },
  } as any)

  const synced = await service.syncReceipts()

  assert.ok(calls.fetches[0].init.signal instanceof AbortSignal)
  assert.equal(synced, 0)
})

test('SENT não é tratado como entregue: só o receipt confirma', async () => {
  const { deps, calls } = fakeDeps()
  const sender = new ExpoPushSender(deps as any)
  const result = await sender.send('user-1', { title: 'North', body: 'x' })
  assert.equal(result.status, 'SENT')
  assert.notEqual(result.status, 'DELIVERED')
  assert.equal(calls.completed.length, 0)
})
