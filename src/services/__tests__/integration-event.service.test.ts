import { test } from 'node:test'
import assert from 'node:assert/strict'
import { IntegrationEventRepository } from '../../repositories/integration-event.repository'
import { IntegrationEventService } from '../integration-event.service'

/**
 * Fase 6.2.2 — Testes do `IntegrationEventService`. Como o projeto não
 * usa injeção de dependência em nenhum service (`IntegrationEventService`
 * segue a mesma convenção — instancia `IntegrationEventRepository`
 * diretamente), os testes interceptam `IntegrationEventRepository.prototype.create`
 * com o mock nativo do `node:test` em vez de bater num banco real —
 * nenhuma dependência nova, nenhum banco necessário para rodar esta
 * suíte.
 */

function mockCreate(t: any) {
  const calls: any[] = []
  t.mock.method(IntegrationEventRepository.prototype, 'create', async (data: any) => {
    calls.push(data)
    return { id: 'evt_fake', createdAt: new Date(), ...data }
  })
  return calls
}

test('registra evento SUCCESS com os campos esperados', async (t) => {
  const calls = mockCreate(t)
  const service = new IntegrationEventService()

  const result = await service.record({
    integration: 'NORTH_SDR',
    operation: 'INGEST_LEAD',
    status: 'SUCCESS',
  })

  assert.equal(calls.length, 1)
  assert.equal(calls[0].integration, 'NORTH_SDR')
  assert.equal(calls[0].operation, 'INGEST_LEAD')
  assert.equal(calls[0].status, 'SUCCESS')
  assert.equal(calls[0].attemptNumber, 1)
  assert.equal(result.integration, 'NORTH_SDR')
})

test('registra evento FAILURE com errorCode/errorMessage', async (t) => {
  const calls = mockCreate(t)
  const service = new IntegrationEventService()

  await service.record({
    integration: 'NORTH_SDR',
    operation: 'INGEST_LEAD',
    status: 'FAILURE',
    errorCode: 'VALIDATION_FAILED',
    errorMessage: 'Payload inválido',
  })

  assert.equal(calls[0].status, 'FAILURE')
  assert.equal(calls[0].errorCode, 'VALIDATION_FAILED')
  assert.equal(calls[0].errorMessage, 'Payload inválido')
})

test('gera correlationId automaticamente quando nenhum é fornecido', async (t) => {
  const calls = mockCreate(t)
  const service = new IntegrationEventService()

  await service.record({ integration: 'NORTH_SDR', operation: 'INGEST_LEAD', status: 'SUCCESS' })

  assert.ok(calls[0].correlationId)
  assert.equal(typeof calls[0].correlationId, 'string')
  assert.ok(calls[0].correlationId.length > 0)
  // formato de UUID v4 (crypto.randomUUID())
  assert.match(calls[0].correlationId, /^[0-9a-f-]{36}$/)
})

test('preserva o correlationId fornecido exatamente', async (t) => {
  const calls = mockCreate(t)
  const service = new IntegrationEventService()

  await service.record({
    integration: 'NORTH_SDR',
    operation: 'INGEST_LEAD',
    status: 'SUCCESS',
    correlationId: 'corr_fixo_123',
  })

  assert.equal(calls[0].correlationId, 'corr_fixo_123')
})

test('evento sem idempotencyKey é válido', async (t) => {
  const calls = mockCreate(t)
  const service = new IntegrationEventService()

  await service.record({ integration: 'NORTH_SDR', operation: 'INGEST_LEAD', status: 'SUCCESS' })

  assert.equal(calls[0].idempotencyKey, null)
})

test('duas tentativas com mesma correlationId e mesma idempotencyKey usam attemptNumber diferente', async (t) => {
  const calls = mockCreate(t)
  const service = new IntegrationEventService()

  await service.record({
    integration: 'NORTH_SDR',
    operation: 'INGEST_LEAD',
    status: 'FAILURE',
    correlationId: 'corr_retry',
    idempotencyKey: 'idem_abc',
    attemptNumber: 1,
    errorCode: 'TARGET_UNREACHABLE',
  })
  await service.record({
    integration: 'NORTH_SDR',
    operation: 'INGEST_LEAD',
    status: 'SUCCESS',
    correlationId: 'corr_retry',
    idempotencyKey: 'idem_abc',
    attemptNumber: 2,
  })

  assert.equal(calls.length, 2)
  assert.equal(calls[0].correlationId, calls[1].correlationId)
  assert.equal(calls[0].idempotencyKey, calls[1].idempotencyKey)
  assert.equal(calls[0].attemptNumber, 1)
  assert.equal(calls[1].attemptNumber, 2)
  assert.equal(calls[0].status, 'FAILURE')
  assert.equal(calls[1].status, 'SUCCESS')
})

test('metadata JSON válida é persistida', async (t) => {
  const calls = mockCreate(t)
  const service = new IntegrationEventService()

  await service.record({
    integration: 'NORTH_SDR',
    operation: 'INGEST_LEAD',
    status: 'SUCCESS',
    metadata: { leadId: '123', provider: 'n8n', httpStatus: 200 },
  })

  assert.deepEqual(calls[0].metadata, { leadId: '123', provider: 'n8n', httpStatus: 200 })
})

test('sanitização remove chaves sensíveis recursivamente e preserva o resto', async (t) => {
  const calls = mockCreate(t)
  const service = new IntegrationEventService()

  await service.record({
    integration: 'NORTH_SDR',
    operation: 'INGEST_LEAD',
    status: 'SUCCESS',
    metadata: {
      leadId: '123',
      authorization: 'Bearer segredo',
      nested: {
        apiKey: 'segredo',
        provider: 'n8n',
      },
    },
  })

  const persisted = calls[0].metadata
  assert.equal(persisted.leadId, '123')
  assert.equal(persisted.nested.provider, 'n8n')
  assert.equal('authorization' in persisted, false)
  assert.equal('apiKey' in persisted.nested, false)
})

test('sanitização cobre outras variações de chave sensível (password, token, secret, cookie)', async (t) => {
  const calls = mockCreate(t)
  const service = new IntegrationEventService()

  await service.record({
    integration: 'NORTH_SDR',
    operation: 'INGEST_LEAD',
    status: 'SUCCESS',
    metadata: {
      password: 'x',
      senha: 'x',
      token: 'x',
      secret: 'x',
      cookie: 'x',
      api_key: 'x',
      keep: 'isso fica',
    },
  })

  const persisted = calls[0].metadata
  assert.equal(Object.keys(persisted).length, 1)
  assert.equal(persisted.keep, 'isso fica')
})

test('errorMessage grande é truncado no limite definido (2000 caracteres)', async (t) => {
  const calls = mockCreate(t)
  const service = new IntegrationEventService()
  const huge = 'x'.repeat(5000)

  await service.record({
    integration: 'NORTH_SDR',
    operation: 'INGEST_LEAD',
    status: 'FAILURE',
    errorMessage: huge,
  })

  assert.equal(calls[0].errorMessage.length, 2000)
})

test('não existe método de atualização — append-only', () => {
  const service = new IntegrationEventService() as unknown as Record<string, unknown>
  assert.equal(service.update, undefined)
  assert.equal(service.updateStatus, undefined)
})

// --- Correção pós-auditoria (V2) ---

test('metadata ausente é omitida na escrita (campo undefined, nunca null forçado)', async (t) => {
  const calls = mockCreate(t)
  const service = new IntegrationEventService()

  await service.record({ integration: 'NORTH_SDR', operation: 'INGEST_LEAD', status: 'SUCCESS' })

  assert.equal(calls[0].metadata, undefined)
})

test('metadata null é tratada como ausente (também omitida, não persistida como null)', async (t) => {
  const calls = mockCreate(t)
  const service = new IntegrationEventService()

  await service.record({
    integration: 'NORTH_SDR',
    operation: 'INGEST_LEAD',
    status: 'SUCCESS',
    metadata: null,
  })

  assert.equal(calls[0].metadata, undefined)
})

test('metadata objeto continua sendo persistida normalmente', async (t) => {
  const calls = mockCreate(t)
  const service = new IntegrationEventService()

  await service.record({
    integration: 'NORTH_SDR',
    operation: 'INGEST_LEAD',
    status: 'SUCCESS',
    metadata: { leadId: '456' },
  })

  assert.deepEqual(calls[0].metadata, { leadId: '456' })
})

test('correlationId com espaços nas pontas é preservado EXATAMENTE (nenhum trim aplicado ao valor persistido)', async (t) => {
  const calls = mockCreate(t)
  const service = new IntegrationEventService()

  await service.record({
    integration: 'NORTH_SDR',
    operation: 'INGEST_LEAD',
    status: 'SUCCESS',
    correlationId: ' corr_fixo_123 ',
  })

  assert.equal(calls[0].correlationId, ' corr_fixo_123 ')
})

test('correlationId vazio ou só espaços gera um novo UUID (não é preservado literalmente)', async (t) => {
  const calls = mockCreate(t)
  const service = new IntegrationEventService()

  await service.record({ integration: 'NORTH_SDR', operation: 'INGEST_LEAD', status: 'SUCCESS', correlationId: '   ' })

  assert.notEqual(calls[0].correlationId, '   ')
  assert.match(calls[0].correlationId, /^[0-9a-f-]{36}$/)
})

test('attemptNumber = 0 é rejeitado', async () => {
  const service = new IntegrationEventService()
  await assert.rejects(
    () => service.record({ integration: 'NORTH_SDR', operation: 'INGEST_LEAD', status: 'SUCCESS', attemptNumber: 0 }),
    (err: any) => err.statusCode === 400
  )
})

test('attemptNumber negativo é rejeitado', async () => {
  const service = new IntegrationEventService()
  await assert.rejects(
    () => service.record({ integration: 'NORTH_SDR', operation: 'INGEST_LEAD', status: 'SUCCESS', attemptNumber: -1 }),
    (err: any) => err.statusCode === 400
  )
})

test('attemptNumber = 2 é aceito', async (t) => {
  const calls = mockCreate(t)
  const service = new IntegrationEventService()

  await service.record({ integration: 'NORTH_SDR', operation: 'INGEST_LEAD', status: 'SUCCESS', attemptNumber: 2 })

  assert.equal(calls[0].attemptNumber, 2)
})

test('attemptNumber = 1.5 (não-inteiro) é rejeitado', async () => {
  const service = new IntegrationEventService()
  await assert.rejects(
    () => service.record({ integration: 'NORTH_SDR', operation: 'INGEST_LEAD', status: 'SUCCESS', attemptNumber: 1.5 }),
    (err: any) => err.statusCode === 400
  )
})

test('attemptNumber = NaN é rejeitado', async () => {
  const service = new IntegrationEventService()
  await assert.rejects(
    () => service.record({ integration: 'NORTH_SDR', operation: 'INGEST_LEAD', status: 'SUCCESS', attemptNumber: NaN }),
    (err: any) => err.statusCode === 400
  )
})

test('attemptNumber = Infinity é rejeitado', async () => {
  const service = new IntegrationEventService()
  await assert.rejects(
    () => service.record({ integration: 'NORTH_SDR', operation: 'INGEST_LEAD', status: 'SUCCESS', attemptNumber: Infinity }),
    (err: any) => err.statusCode === 400
  )
})

test('attemptNumber acima do limite de Int32 (2147483647) é rejeitado', async () => {
  const service = new IntegrationEventService()
  await assert.rejects(
    () => service.record({ integration: 'NORTH_SDR', operation: 'INGEST_LEAD', status: 'SUCCESS', attemptNumber: 2147483648 }),
    (err: any) => err.statusCode === 400
  )
})

test('attemptNumber = 2147483647 (exatamente o limite de Int32) é aceito', async (t) => {
  const calls = mockCreate(t)
  const service = new IntegrationEventService()

  await service.record({ integration: 'NORTH_SDR', operation: 'INGEST_LEAD', status: 'SUCCESS', attemptNumber: 2147483647 })

  assert.equal(calls[0].attemptNumber, 2147483647)
})

test('durationMs negativo é rejeitado', async () => {
  const service = new IntegrationEventService()
  await assert.rejects(
    () => service.record({ integration: 'NORTH_SDR', operation: 'INGEST_LEAD', status: 'SUCCESS', durationMs: -500 }),
    (err: any) => err.statusCode === 400
  )
})

test('durationMs = -1 é rejeitado', async () => {
  const service = new IntegrationEventService()
  await assert.rejects(
    () => service.record({ integration: 'NORTH_SDR', operation: 'INGEST_LEAD', status: 'SUCCESS', durationMs: -1 }),
    (err: any) => err.statusCode === 400
  )
})

test('durationMs = 1.5 (não-inteiro) é rejeitado', async () => {
  const service = new IntegrationEventService()
  await assert.rejects(
    () => service.record({ integration: 'NORTH_SDR', operation: 'INGEST_LEAD', status: 'SUCCESS', durationMs: 1.5 }),
    (err: any) => err.statusCode === 400
  )
})

test('durationMs = NaN é rejeitado', async () => {
  const service = new IntegrationEventService()
  await assert.rejects(
    () => service.record({ integration: 'NORTH_SDR', operation: 'INGEST_LEAD', status: 'SUCCESS', durationMs: NaN }),
    (err: any) => err.statusCode === 400
  )
})

test('durationMs = Infinity é rejeitado', async () => {
  const service = new IntegrationEventService()
  await assert.rejects(
    () => service.record({ integration: 'NORTH_SDR', operation: 'INGEST_LEAD', status: 'SUCCESS', durationMs: Infinity }),
    (err: any) => err.statusCode === 400
  )
})

test('durationMs acima do limite de Int32 (2147483647) é rejeitado', async () => {
  const service = new IntegrationEventService()
  await assert.rejects(
    () => service.record({ integration: 'NORTH_SDR', operation: 'INGEST_LEAD', status: 'SUCCESS', durationMs: 2147483648 }),
    (err: any) => err.statusCode === 400
  )
})

test('durationMs = 0 é aceito', async (t) => {
  const calls = mockCreate(t)
  const service = new IntegrationEventService()

  await service.record({ integration: 'NORTH_SDR', operation: 'INGEST_LEAD', status: 'SUCCESS', durationMs: 0 })

  assert.equal(calls[0].durationMs, 0)
})

test('durationMs positivo é aceito', async (t) => {
  const calls = mockCreate(t)
  const service = new IntegrationEventService()

  await service.record({ integration: 'NORTH_SDR', operation: 'INGEST_LEAD', status: 'SUCCESS', durationMs: 1250 })

  assert.equal(calls[0].durationMs, 1250)
})

test('durationMs = 2147483647 (exatamente o limite de Int32) é aceito', async (t) => {
  const calls = mockCreate(t)
  const service = new IntegrationEventService()

  await service.record({ integration: 'NORTH_SDR', operation: 'INGEST_LEAD', status: 'SUCCESS', durationMs: 2147483647 })

  assert.equal(calls[0].durationMs, 2147483647)
})
