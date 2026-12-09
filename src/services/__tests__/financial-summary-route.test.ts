import { test, before, after } from 'node:test'
import assert from 'node:assert/strict'
import Fastify, { FastifyInstance } from 'fastify'
import jwt from '@fastify/jwt'

import { financialRoutes } from '../../routes/financial.routes'
import { errorHandler } from '../../middlewares/errorHandler'
import { FinancialRepository } from '../../repositories/financial.repository'

/**
 * Testes de ROTA (HTTP via fastify.inject) para os filtros históricos de
 * Finanças. Cobrem o contrato HTTP real — autenticação, validação Zod,
 * precedência de startDate/endDate sobre `period` e compatibilidade do
 * contrato antigo — sem tocar no banco: o repositório é mockado e cada
 * chamada registra o intervalo UTC efetivamente consultado.
 *
 * Nenhum lançamento financeiro é criado, alterado ou removido.
 */

const USER_ID = 'user-route-test'
let app: FastifyInstance
let token: string
let calls: Array<{ userId: string; start: Date; end: Date }>

before(async () => {
  app = Fastify({ logger: false })
  await app.register(jwt, { secret: 'route-test-secret' })
  app.setErrorHandler(errorHandler)
  await app.register(financialRoutes, { prefix: '/api/v1' })
  await app.ready()
  token = app.jwt.sign({ sub: USER_ID })
})

after(async () => {
  await app.close()
})

function mockRepo(t: any) {
  calls = []
  t.mock.method(
    FinancialRepository.prototype,
    'getSummary',
    async (userId: string, start: Date, end: Date) => {
      calls.push({ userId, start, end })
      return { income: 100, expense: 40, profit: 60 }
    }
  )
}

async function getSummary(query: string, auth = true) {
  return app.inject({
    method: 'GET',
    url: `/api/v1/financial/summary${query}`,
    headers: auth ? { authorization: `Bearer ${token}` } : {},
  })
}

test('rota: dia atual consulta exatamente [dia 03:00Z, dia seguinte 03:00Z)', async (t) => {
  mockRepo(t)
  const res = await getSummary('?startDate=2026-12-09&endDate=2026-12-09')
  assert.equal(res.statusCode, 200)
  assert.deepEqual(res.json(), { income: 100, expense: 40, profit: 60 })
  assert.equal(calls.length, 1)
  assert.equal(calls[0].userId, USER_ID)
  assert.equal(calls[0].start.toISOString(), '2026-12-09T03:00:00.000Z')
  assert.equal(calls[0].end.toISOString(), '2026-12-10T03:00:00.000Z')
})

test('rota: dia anterior', async (t) => {
  mockRepo(t)
  const res = await getSummary('?startDate=2026-12-08&endDate=2026-12-08')
  assert.equal(res.statusCode, 200)
  assert.equal(calls[0].start.toISOString(), '2026-12-08T03:00:00.000Z')
  assert.equal(calls[0].end.toISOString(), '2026-12-09T03:00:00.000Z')
})

test('rota: semana anterior', async (t) => {
  mockRepo(t)
  const res = await getSummary('?startDate=2026-11-30&endDate=2026-12-06')
  assert.equal(res.statusCode, 200)
  assert.equal(calls[0].start.toISOString(), '2026-11-30T03:00:00.000Z')
  assert.equal(calls[0].end.toISOString(), '2026-12-07T03:00:00.000Z')
})

test('rota: mês atual (dezembro/2026) vai até 01/01/2027', async (t) => {
  mockRepo(t)
  const res = await getSummary('?startDate=2026-12-01&endDate=2026-12-31')
  assert.equal(res.statusCode, 200)
  assert.equal(calls[0].start.toISOString(), '2026-12-01T03:00:00.000Z')
  assert.equal(calls[0].end.toISOString(), '2027-01-01T03:00:00.000Z')
})

test('rota: mês anterior (novembro/2026)', async (t) => {
  mockRepo(t)
  const res = await getSummary('?startDate=2026-11-01&endDate=2026-11-30')
  assert.equal(res.statusCode, 200)
  assert.equal(calls[0].start.toISOString(), '2026-11-01T03:00:00.000Z')
  assert.equal(calls[0].end.toISOString(), '2026-12-01T03:00:00.000Z')
})

test('rota: histórico de outro ano (dezembro/2025) não é limitado', async (t) => {
  mockRepo(t)
  const res = await getSummary('?startDate=2025-12-01&endDate=2025-12-31')
  assert.equal(res.statusCode, 200)
  assert.equal(calls[0].start.toISOString(), '2025-12-01T03:00:00.000Z')
  assert.equal(calls[0].end.toISOString(), '2026-01-01T03:00:00.000Z')
})

test('rota: contrato antigo period=day continua funcionando', async (t) => {
  mockRepo(t)
  const res = await getSummary('?period=day')
  assert.equal(res.statusCode, 200)
  assert.deepEqual(res.json(), { income: 100, expense: 40, profit: 60 })
  assert.equal(calls.length, 1)
})

test('rota: contrato antigo period=month continua funcionando', async (t) => {
  mockRepo(t)
  const res = await getSummary('?period=month')
  assert.equal(res.statusCode, 200)
  assert.equal(calls.length, 1)
})

test('rota: sem query usa o padrão antigo (period=day)', async (t) => {
  mockRepo(t)
  const res = await getSummary('')
  assert.equal(res.statusCode, 200)
  assert.equal(calls.length, 1)
})

test('rota: range explícito tem precedência sobre period', async (t) => {
  mockRepo(t)
  const res = await getSummary('?period=day&startDate=2026-11-01&endDate=2026-11-30')
  assert.equal(res.statusCode, 200)
  assert.equal(calls[0].start.toISOString(), '2026-11-01T03:00:00.000Z')
  assert.equal(calls[0].end.toISOString(), '2026-12-01T03:00:00.000Z')
})

test('rota: range incompleto retorna 400', async (t) => {
  mockRepo(t)
  const res = await getSummary('?startDate=2026-12-01')
  assert.equal(res.statusCode, 400)
  assert.equal(calls.length, 0)
})

test('rota: range invertido retorna 400', async (t) => {
  mockRepo(t)
  const res = await getSummary('?startDate=2026-12-10&endDate=2026-12-01')
  assert.equal(res.statusCode, 400)
  assert.equal(calls.length, 0)
})

test('rota: data civil inexistente (2026-02-30) retorna 400', async (t) => {
  mockRepo(t)
  const res = await getSummary('?startDate=2026-02-30&endDate=2026-02-30')
  assert.equal(res.statusCode, 400)
  assert.equal(calls.length, 0)
})

test('rota: formato fora de YYYY-MM-DD retorna 400', async (t) => {
  mockRepo(t)
  const res = await getSummary('?startDate=09%2F12%2F2026&endDate=09%2F12%2F2026')
  assert.equal(res.statusCode, 400)
  assert.equal(calls.length, 0)
})

test('rota: sem autenticação retorna 401 e não consulta o banco', async (t) => {
  mockRepo(t)
  const res = await getSummary('?startDate=2026-12-01&endDate=2026-12-31', false)
  assert.equal(res.statusCode, 401)
  assert.equal(calls.length, 0)
})
