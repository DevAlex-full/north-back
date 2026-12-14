import { test } from 'node:test'
import assert from 'node:assert/strict'
import { evaluateConditions, resolveContextPath } from '../automation/condition-evaluator'
import { ActionExecutor, buildEffectKey } from '../automation/action-executor'

/**
 * Fase 7.1.4 — evaluator determinístico e executor idempotente.
 *
 * O contexto é montado pelo servidor; o usuário só escolhe o CAMINHO de um
 * campo dentro desse contexto (validado no validator). O executor garante
 * que um efeito já aplicado não é repetido — nem por retry, nem por replay.
 */

const context = {
  event: { type: 'TASK_COMPLETED', id: 'e1' },
  task: { priority: 3, title: 'Revisar leads' },
  lead: { name: 'Studio X', status: 'NEW' },
}

test('resolveContextPath só enxerga propriedades próprias do contexto', () => {
  assert.deepEqual(resolveContextPath(context, 'event.type'), 'TASK_COMPLETED')
  assert.equal(resolveContextPath(context, 'event.missing'), undefined)
  assert.equal(resolveContextPath(context, 'constructor.name'), undefined)
  assert.equal(resolveContextPath(context, '__proto__.polluted'), undefined)
})

test('condições de campo: igualdade, desigualdade, contém e comparação numérica', () => {
  const cond = (type: string, config: any, negate = false) => [{ type, config, negate }]
  assert.equal(evaluateConditions(cond('FIELD_EQUALS', { path: 'event.type', value: 'TASK_COMPLETED' }), context, new Date()), true)
  assert.equal(evaluateConditions(cond('FIELD_EQUALS', { path: 'event.type', value: 'LEAD_CREATED' }), context, new Date()), false)
  assert.equal(evaluateConditions(cond('FIELD_EQUALS', { path: 'event.type', value: 'LEAD_CREATED' }, true), context, new Date()), true)
  assert.equal(evaluateConditions(cond('FIELD_NOT_EQUALS', { path: 'event.type', value: 'LEAD_CREATED' }), context, new Date()), true)
  assert.equal(evaluateConditions(cond('FIELD_CONTAINS', { path: 'lead.name', value: 'Studio' }), context, new Date()), true)
  assert.equal(evaluateConditions(cond('FIELD_GREATER_THAN', { path: 'task.priority', value: 2 }), context, new Date()), true)
  assert.equal(evaluateConditions(cond('FIELD_LESS_THAN', { path: 'task.priority', value: 2 }), context, new Date()), false)
})

test('campo ausente nunca confirma a condição (nem com negate)', () => {
  const missing = [{ type: 'FIELD_EQUALS', config: { path: 'event.id2', value: 'x' }, negate: false }]
  const missingNegated = [{ type: 'FIELD_EQUALS', config: { path: 'event.id2', value: 'x' }, negate: true }]
  const now = new Date('2026-12-11T12:00:00Z')
  assert.equal(evaluateConditions(missing, context, now), false)
  assert.equal(evaluateConditions(missingNegated, context, now), false)
})

test('IS_WEEKDAY e TIME_WINDOW usam o tempo civil de São Paulo', () => {
  const friday = new Date('2026-12-11T12:00:00Z') // 09:00 de sexta em SP
  assert.equal(evaluateConditions([{ type: 'IS_WEEKDAY', config: { weekdays: [5] }, negate: false }], context, friday), true)
  assert.equal(evaluateConditions([{ type: 'IS_WEEKDAY', config: { weekdays: [1] }, negate: false }], context, friday), false)
  assert.equal(evaluateConditions([{ type: 'TIME_WINDOW', config: { start: '08:00', end: '18:00' }, negate: false }], context, friday), true)
  assert.equal(evaluateConditions([{ type: 'TIME_WINDOW', config: { start: '09:30', end: '18:00' }, negate: false }], context, friday), false)
  // Janela que atravessa a meia-noite.
  const night = new Date('2026-12-11T02:00:00Z') // 23:00 de quinta em SP
  assert.equal(evaluateConditions([{ type: 'TIME_WINDOW', config: { start: '22:00', end: '06:00' }, negate: false }], context, night), true)
  const earlyMorning = new Date('2026-12-11T06:00:00Z') // 03:00 de sexta em SP
  assert.equal(evaluateConditions([{ type: 'TIME_WINDOW', config: { start: '22:00', end: '06:00' }, negate: false }], context, earlyMorning), true)
})

test('todas as condições precisam passar (AND)', () => {
  const now = new Date('2026-12-11T12:00:00Z')
  const all = [
    { type: 'FIELD_EQUALS', config: { path: 'event.type', value: 'TASK_COMPLETED' }, negate: false },
    { type: 'IS_WEEKDAY', config: { weekdays: [5] }, negate: false },
  ]
  assert.equal(evaluateConditions(all, context, now), true)
  assert.equal(evaluateConditions([...all, { type: 'IS_WEEKDAY', config: { weekdays: [0] }, negate: false }], context, now), false)
  assert.equal(evaluateConditions([], context, now), true)
})

/* ------------------------------- Executor --------------------------------- */

const execution = {
  id: 'exec-1',
  automationId: 'auto-1',
  userId: 'user-1',
  rootOccurrenceKey: 'sched:2026-12-11T08:00',
  attempt: 1,
}

function fakeDeps(overrides: any = {}) {
  const calls: any = {
    applyLocalEffect: [],
    recordActionResult: [],
    beginPushEffect: [],
    completePushEffect: [],
    taskCreates: [],
    activityCreates: [],
    pushSends: [],
  }
  const tx: any = {
    task: {
      create: async (args: any) => {
        calls.taskCreates.push(args)
        return { id: 'task-1' }
      },
    },
    activityLog: {
      create: async (args: any) => {
        calls.activityCreates.push(args)
        return { id: 'act-1' }
      },
    },
  }
  const deps = {
    now: () => new Date('2026-12-11T12:00:00Z'),
    executionRepository: {
      applyLocalEffect: async (params: any) => {
        calls.applyLocalEffect.push(params)
        const local = await params.localCreate(tx)
        return { local, reused: false }
      },
      recordActionResult: async (data: any) => {
        calls.recordActionResult.push(data)
        return data
      },
      beginPushEffect: async (params: any) => {
        calls.beginPushEffect.push(params)
        return { effect: { status: 'SENDING' }, owned: true }
      },
      completePushEffect: async (effectKey: string, status: string, result?: any, errorMessage?: any) => {
        calls.completePushEffect.push({ effectKey, status, result, errorMessage })
        return { effectKey, status }
      },
    },
    pushSender: {
      send: async (userId: string, message: { title: string; body: string }) => {
        calls.pushSends.push({ userId, message })
        return { status: 'SENT' as const, ticketId: 'ticket-1' }
      },
    },
    ...overrides,
  }
  return { deps, calls }
}

test('effectKey é estável por automação + ocorrência raiz + ação', () => {
  assert.equal(buildEffectKey('auto-1', 'root-1', 'action-1'), 'auto-1:root-1:action-1')
})

test('CREATE_TASK grava tarefa e efeito na mesma transação', async () => {
  const { deps, calls } = fakeDeps()
  const executor = new ActionExecutor(deps as any)
  const result = await executor.execute(execution as any, [
    { id: 'action-1', order: 0, type: 'CREATE_TASK', config: { title: 'Revisar leads', priority: 1, dueOffsetDays: 1 } },
  ], context)

  assert.equal(result.status, 'SUCCESS')
  assert.equal(calls.taskCreates.length, 1)
  assert.equal(calls.taskCreates[0].data.title, 'Revisar leads')
  assert.equal(calls.taskCreates[0].data.priority, 1)
  assert.equal(calls.taskCreates[0].data.userId, 'user-1')
  assert.equal(calls.applyLocalEffect[0].effectKey, 'auto-1:sched:2026-12-11T08:00:action-1')
  assert.equal(calls.applyLocalEffect[0].effectData.status, 'APPLIED')
  assert.equal(calls.recordActionResult[0].status, 'SUCCESS')
})

test('efeito já aplicado não repete a tarefa (retry/replay)', async () => {
  const { deps, calls } = fakeDeps({
    executionRepository: {
      applyLocalEffect: async (params: any) => {
        calls.applyLocalEffect.push(params)
        return { local: null, reused: true }
      },
      recordActionResult: async (data: any) => {
        calls.recordActionResult.push(data)
        return data
      },
      beginPushEffect: async () => ({ effect: { status: 'SENDING' }, owned: true }),
      completePushEffect: async () => ({}),
    },
  })
  const executor = new ActionExecutor(deps as any)
  const result = await executor.execute(execution as any, [
    { id: 'action-1', order: 0, type: 'CREATE_TASK', config: { title: 'Revisar leads' } },
  ], context)

  assert.equal(result.results[0].status, 'SKIPPED')
  assert.equal(result.results[0].reused, true)
  assert.equal(calls.taskCreates.length, 0)
})

test('SEND_PUSH envia uma vez e registra ticket sem tratar como entregue', async () => {
  const { deps, calls } = fakeDeps()
  const executor = new ActionExecutor(deps as any)
  const result = await executor.execute(execution as any, [
    { id: 'action-2', order: 0, type: 'SEND_PUSH', config: { title: 'North', body: 'Bom dia' } },
  ], context)

  assert.equal(result.status, 'SUCCESS')
  assert.equal(calls.pushSends.length, 1)
  assert.equal(calls.pushSends[0].userId, 'user-1')
  assert.equal(calls.completePushEffect[0].status, 'SENT')
  assert.equal(calls.completePushEffect[0].result.ticketId, 'ticket-1')
  assert.equal(calls.recordActionResult[0].status, 'SUCCESS')
})

test('push já enviado ou ambíguo não é reenviado', async () => {
  const { deps, calls } = fakeDeps({
    executionRepository: {
      applyLocalEffect: async () => ({ local: null, reused: true }),
      recordActionResult: async (data: any) => data,
      beginPushEffect: async () => ({ effect: { status: 'SENT' }, owned: false }),
      completePushEffect: async () => ({}),
    },
  })
  const executor = new ActionExecutor(deps as any)
  const result = await executor.execute(execution as any, [
    { id: 'action-2', order: 0, type: 'SEND_PUSH', config: { title: 'North', body: 'Bom dia' } },
  ], context)

  assert.equal(calls.pushSends.length, 0)
  assert.equal(result.results[0].status, 'SKIPPED')
})

test('erro de rede no push é AMBIGUOUS (não reenviado) e não impede as demais ações', async () => {
  const { deps, calls } = fakeDeps({
    pushSender: {
      send: async () => {
        throw new Error('Expo indisponível')
      },
    },
  })
  const executor = new ActionExecutor(deps as any)
  const result = await executor.execute(execution as any, [
    { id: 'action-1', order: 0, type: 'SEND_PUSH', config: { title: 'North', body: 'Boom' } },
    { id: 'action-2', order: 1, type: 'CREATE_TASK', config: { title: 'Revisar leads' } },
  ], context)

  assert.equal(result.status, 'FAILED')
  assert.equal(result.results[0].status, 'AMBIGUOUS')
  assert.equal(result.results[1].status, 'SUCCESS')
  assert.equal(calls.taskCreates.length, 1)
  assert.equal(calls.completePushEffect[0].status, 'AMBIGUOUS')
})

test('falha explícita da Expo marca a ação como FAILED', async () => {
  const { deps, calls } = fakeDeps({
    pushSender: {
      send: async () => ({ status: 'FAILED' as const, error: 'DeviceNotRegistered' }),
    },
  })
  const executor = new ActionExecutor(deps as any)
  const result = await executor.execute(execution as any, [
    { id: 'action-2', order: 0, type: 'SEND_PUSH', config: { title: 'North', body: 'Boom' } },
  ], context)

  assert.equal(result.status, 'FAILED')
  assert.equal(result.results[0].status, 'FAILED')
  assert.equal(calls.completePushEffect[0].status, 'FAILED')
})

test('ADD_ACTIVITY_LOG registra atividade com source AUTO e metadata sanitizada', async () => {
  const { deps, calls } = fakeDeps()
  const executor = new ActionExecutor(deps as any)
  await executor.execute(execution as any, [
    {
      id: 'action-3',
      order: 0,
      type: 'ADD_ACTIVITY_LOG',
      config: { title: 'Rotina executada', description: 'ok', type: 'NOTE', metadata: { password: 'segredo', ok: 1 } },
    },
  ], context)

  assert.equal(calls.activityCreates.length, 1)
  const created = calls.activityCreates[0].data
  assert.equal(created.source, 'AUTO')
  assert.equal(created.type, 'NOTE')
  assert.equal(created.userId, 'user-1')
  assert.equal(JSON.stringify(created.metadata).includes('segredo'), false)
})
