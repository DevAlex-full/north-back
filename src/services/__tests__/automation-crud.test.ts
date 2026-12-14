import { test, before, after } from 'node:test'
import assert from 'node:assert/strict'
import Fastify, { FastifyInstance } from 'fastify'
import jwt from '@fastify/jwt'

import { AutomationService } from '../automation.service'
import { AutomationRepository } from '../../repositories/automation.repository'
import { automationRoutes } from '../../routes/automation.routes'
import { errorHandler } from '../../middlewares/errorHandler'

/**
 * Fase 7.1.2 — CRUD de automações: isolamento por usuário, cota de 50
 * ativas, validação e contrato HTTP. O banco nunca é tocado: o repository
 * é mockado no prototype (mesma convenção dos demais testes do projeto).
 */

const USER_ID = 'user-automation-test'
const OTHER_USER_ID = 'user-other'

const validPayload = {
  name: 'Rotina da manhã',
  triggers: [
    { type: 'SCHEDULE', config: { kind: 'DAILY', time: '08:00' } },
    { type: 'INTERVAL', config: { every: 30, unit: 'MINUTES' } },
  ],
  conditions: [],
  actions: [{ type: 'SEND_PUSH', config: { title: 'North', body: 'Bom dia' } }],
}

/* ------------------------------ Service ---------------------------------- */

test('create calcula os agendamentos e aplica o limite de 50 automações ativas', async (t) => {
  const calls: any[] = []
  t.mock.method(AutomationRepository.prototype, 'createWithDefinition', async (...args: any[]) => {
    calls.push(args)
    return { id: 'a1', name: validPayload.name, userId: USER_ID }
  })
  const result = await new AutomationService().create(USER_ID, validPayload as any)
  assert.equal(result.id, 'a1')
  const [userId, data, schedules, maxActive] = calls[0]
  assert.equal(userId, USER_ID)
  assert.equal(data.name, validPayload.name)
  assert.equal(maxActive, 50)
  assert.equal(schedules.length, 2)
  assert.equal(schedules[0].kind, 'DAILY')
  assert.ok(schedules[0].nextRunAt instanceof Date)
  assert.equal(schedules[1].kind, 'INTERVAL')
})

test('create com gatilho EVENT não cria agendamento', async (t) => {
  const calls: any[] = []
  t.mock.method(AutomationRepository.prototype, 'createWithDefinition', async (...args: any[]) => {
    calls.push(args)
    return { id: 'a2' }
  })
  await new AutomationService().create(USER_ID, {
    ...validPayload,
    triggers: [{ type: 'EVENT', config: { event: 'TASK_COMPLETED' } }],
  } as any)
  assert.deepEqual(calls[0][2], [])
})

test('list pagina e sempre filtra pelo usuário autenticado', async (t) => {
  const calls: any[] = []
  t.mock.method(AutomationRepository.prototype, 'findMany', async (...args: any[]) => {
    calls.push(args)
    return [{ id: 'a1' }]
  })
  t.mock.method(AutomationRepository.prototype, 'count', async () => 1)
  const result = await new AutomationService().list(USER_ID, { page: 2, limit: 10 })
  assert.deepEqual(result, { items: [{ id: 'a1' }], total: 1, page: 2, limit: 10 })
  assert.deepEqual(calls[0], [USER_ID, { skip: 10, take: 10 }])
})

test('getById de automação inexistente ou de outro usuário retorna 404', async (t) => {
  t.mock.method(AutomationRepository.prototype, 'findById', async () => null)
  await assert.rejects(
    () => new AutomationService().getById(OTHER_USER_ID, 'a1'),
    (error: any) => error.statusCode === 404,
  )
})

test('update e delete de automação inexistente retornam 404', async (t) => {
  t.mock.method(AutomationRepository.prototype, 'updateWithDefinition', async () => null)
  t.mock.method(AutomationRepository.prototype, 'delete', async () => false)
  await assert.rejects(
    () => new AutomationService().update(OTHER_USER_ID, 'a1', validPayload as any),
    (error: any) => error.statusCode === 404,
  )
  await assert.rejects(
    () => new AutomationService().remove(OTHER_USER_ID, 'a1'),
    (error: any) => error.statusCode === 404,
  )
})

test('toggle no limite de automações ativas propaga 429', async (t) => {
  t.mock.method(AutomationRepository.prototype, 'setActive', async () => {
    throw { statusCode: 429, message: 'Limite de 50 automações ativas atingido' }
  })
  await assert.rejects(
    () => new AutomationService().toggle(USER_ID, 'a1', true),
    (error: any) => error.statusCode === 429,
  )
})

/* ------------------------------- Routes ----------------------------------- */

let app: FastifyInstance
let token: string

before(async () => {
  app = Fastify({ logger: false })
  await app.register(jwt, { secret: 'automation-route-secret' })
  app.setErrorHandler(errorHandler)
  await app.register(automationRoutes, { prefix: '/api/v1' })
  await app.ready()
  token = app.jwt.sign({ sub: USER_ID })
})

after(async () => {
  await app.close()
})

function authHeaders() {
  return { authorization: `Bearer ${token}` }
}

test('rota: sem autenticação retorna 401 e não consulta o repository', async (t) => {
  let called = false
  t.mock.method(AutomationRepository.prototype, 'findMany', async () => {
    called = true
    return []
  })
  const res = await app.inject({ method: 'GET', url: '/api/v1/automations' })
  assert.equal(res.statusCode, 401)
  assert.equal(called, false)
})

test('rota: POST válido retorna 201 com a automação criada', async (t) => {
  t.mock.method(AutomationRepository.prototype, 'createWithDefinition', async () => ({
    id: 'a1',
    name: validPayload.name,
    userId: USER_ID,
    isActive: true,
  }))
  const res = await app.inject({
    method: 'POST',
    url: '/api/v1/automations',
    headers: authHeaders(),
    payload: validPayload,
  })
  assert.equal(res.statusCode, 201)
  assert.equal(res.json().id, 'a1')
})

test('rota: POST com tipo desconhecido retorna 400', async () => {
  const res = await app.inject({
    method: 'POST',
    url: '/api/v1/automations',
    headers: authHeaders(),
    payload: { ...validPayload, actions: [{ type: 'CREATE_TRANSACTION', config: { amount: 1 } }] },
  })
  assert.equal(res.statusCode, 400)
})

test('rota: POST sem ações retorna 400', async () => {
  const res = await app.inject({
    method: 'POST',
    url: '/api/v1/automations',
    headers: authHeaders(),
    payload: { ...validPayload, actions: [] },
  })
  assert.equal(res.statusCode, 400)
})

test('rota: GET /:id de automação de outro usuário retorna 404', async (t) => {
  t.mock.method(AutomationRepository.prototype, 'findById', async () => null)
  const res = await app.inject({
    method: 'GET',
    url: '/api/v1/automations/a1',
    headers: authHeaders(),
  })
  assert.equal(res.statusCode, 404)
})

test('rota: GET lista as automações do usuário autenticado', async (t) => {
  const calls: any[] = []
  t.mock.method(AutomationRepository.prototype, 'findMany', async (...args: any[]) => {
    calls.push(args)
    return []
  })
  t.mock.method(AutomationRepository.prototype, 'count', async () => 0)
  const res = await app.inject({
    method: 'GET',
    url: '/api/v1/automations?page=1&limit=5',
    headers: authHeaders(),
  })
  assert.equal(res.statusCode, 200)
  assert.deepEqual(res.json(), { items: [], total: 0, page: 1, limit: 5 })
  assert.equal(calls[0][0], USER_ID)
  assert.deepEqual(calls[0][1], { skip: 0, take: 5 })
})

test('rota: DELETE retorna 204 e 404 quando não existe', async (t) => {
  t.mock.method(AutomationRepository.prototype, 'delete', async () => true)
  const ok = await app.inject({
    method: 'DELETE',
    url: '/api/v1/automations/a1',
    headers: authHeaders(),
  })
  assert.equal(ok.statusCode, 204)

  t.mock.method(AutomationRepository.prototype, 'delete', async () => false)
  const missing = await app.inject({
    method: 'DELETE',
    url: '/api/v1/automations/a2',
    headers: authHeaders(),
  })
  assert.equal(missing.statusCode, 404)
})

test('rota: PATCH /:id/active alterna o estado da automação', async (t) => {
  const calls: any[] = []
  t.mock.method(AutomationRepository.prototype, 'setActive', async (...args: any[]) => {
    calls.push(args)
    return { id: 'a1', isActive: false }
  })
  const res = await app.inject({
    method: 'PATCH',
    url: '/api/v1/automations/a1/active',
    headers: authHeaders(),
    payload: { isActive: false },
  })
  assert.equal(res.statusCode, 200)
  assert.equal(res.json().isActive, false)
  assert.deepEqual(calls[0].slice(0, 3), ['a1', USER_ID, false])
})
