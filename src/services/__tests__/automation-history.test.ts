import { test, before, after } from 'node:test'
import assert from 'node:assert/strict'
import Fastify, { FastifyInstance } from 'fastify'
import jwt from '@fastify/jwt'

import { AutomationExecutionService } from '../automation-execution.service'
import { AutomationExecutionRepository } from '../../repositories/automation-execution.repository'
import { ExecutionManager } from '../automation/execution-manager'
import { automationExecutionRoutes } from '../../routes/automation-execution.routes'
import { errorHandler } from '../../middlewares/errorHandler'

/**
 * Fase 7.1.10 — histórico, detalhe e replay.
 *
 * Isolamento por usuário em TODAS as operações: o `userId` autenticado é
 * o único escopo aceito, tanto na listagem quanto no detalhe e no replay.
 * Um id de execução de outro usuário devolve 404 (nunca 403 — não existe
 * vazamento de existência).
 */

const USER_ID = 'user-history-test'
const OTHER_USER_ID = 'user-other'

/* ------------------------------ Service ---------------------------------- */

test('list pagina o histórico e sempre filtra pelo usuário autenticado', async (t) => {
  const calls: any[] = []
  t.mock.method(AutomationExecutionRepository.prototype, 'findManyForUser', async (...args: any[]) => {
    calls.push(args)
    return [{ id: 'exec-1', status: 'SUCCESS' }]
  })
  t.mock.method(AutomationExecutionRepository.prototype, 'countForUser', async () => 1)

  const result = await new AutomationExecutionService().list(USER_ID, { page: 2, limit: 10 })

  assert.deepEqual(result, {
    items: [{ id: 'exec-1', status: 'SUCCESS' }],
    total: 1,
    page: 2,
    limit: 10,
  })
  assert.equal(calls[0][0], USER_ID)
  assert.deepEqual(calls[0][1], { automationId: undefined, status: undefined, skip: 10, take: 10 })
})

test('list filtra por automação e status quando informados', async (t) => {
  const calls: any[] = []
  t.mock.method(AutomationExecutionRepository.prototype, 'findManyForUser', async (...args: any[]) => {
    calls.push(args)
    return []
  })
  t.mock.method(AutomationExecutionRepository.prototype, 'countForUser', async () => 0)

  await new AutomationExecutionService().list(USER_ID, {
    automationId: 'auto-1',
    status: 'FAILED',
    page: 1,
    limit: 20,
  })

  assert.deepEqual(calls[0][1], { automationId: 'auto-1', status: 'FAILED', skip: 0, take: 20 })
})

test('detalhe de execução de outro usuário retorna 404', async (t) => {
  t.mock.method(AutomationExecutionRepository.prototype, 'findByIdForUser', async () => null)
  await assert.rejects(
    () => new AutomationExecutionService().getById(OTHER_USER_ID, 'exec-1'),
    (error: any) => error.statusCode === 404,
  )
})

test('detalhe inclui o resultado de cada ação', async (t) => {
  t.mock.method(AutomationExecutionRepository.prototype, 'findByIdForUser', async () => ({
    id: 'exec-1',
    status: 'SUCCESS',
    actions: [{ id: 'act-1', type: 'SEND_PUSH', status: 'SUCCESS', effectKey: 'k' }],
  }))
  const detail = await new AutomationExecutionService().getById(USER_ID, 'exec-1')
  assert.equal(detail.actions.length, 1)
  assert.equal(detail.actions[0].status, 'SUCCESS')
})

test('replay delega ao execution manager com o usuário autenticado', async (t) => {
  const calls: any[] = []
  t.mock.method(ExecutionManager.prototype, 'replay', async (...args: any[]) => {
    calls.push(args)
    return { id: 'exec-replay' }
  })
  const result = await new AutomationExecutionService().replay(USER_ID, 'exec-1')
  assert.deepEqual(result, { id: 'exec-replay' })
  assert.deepEqual(calls[0], ['exec-1', USER_ID])
})

test('replay de execução de outro usuário retorna 404', async (t) => {
  t.mock.method(ExecutionManager.prototype, 'replay', async () => {
    throw { statusCode: 404, message: 'Execução não encontrada' }
  })
  await assert.rejects(
    () => new AutomationExecutionService().replay(OTHER_USER_ID, 'exec-1'),
    (error: any) => error.statusCode === 404,
  )
})

/* ------------------------------- Routes ----------------------------------- */

let app: FastifyInstance
let token: string

before(async () => {
  app = Fastify({ logger: false })
  await app.register(jwt, { secret: 'automation-history-secret' })
  app.setErrorHandler(errorHandler)
  await app.register(automationExecutionRoutes, { prefix: '/api/v1' })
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
  t.mock.method(AutomationExecutionRepository.prototype, 'findManyForUser', async () => {
    called = true
    return []
  })
  const res = await app.inject({ method: 'GET', url: '/api/v1/automation-executions' })
  assert.equal(res.statusCode, 401)
  assert.equal(called, false)
})

test('rota: GET lista o histórico do usuário autenticado', async (t) => {
  const calls: any[] = []
  t.mock.method(AutomationExecutionRepository.prototype, 'findManyForUser', async (...args: any[]) => {
    calls.push(args)
    return []
  })
  t.mock.method(AutomationExecutionRepository.prototype, 'countForUser', async () => 0)

  const res = await app.inject({
    method: 'GET',
    url: '/api/v1/automation-executions?page=1&limit=5&status=FAILED',
    headers: authHeaders(),
  })

  assert.equal(res.statusCode, 200)
  assert.deepEqual(res.json(), { items: [], total: 0, page: 1, limit: 5 })
  assert.equal(calls[0][0], USER_ID)
  assert.equal(calls[0][1].status, 'FAILED')
})

test('rota: GET /:id devolve o detalhe da execução', async (t) => {
  t.mock.method(AutomationExecutionRepository.prototype, 'findByIdForUser', async () => ({
    id: 'exec-1',
    status: 'SUCCESS',
    actions: [{ id: 'act-1', type: 'CREATE_TASK', status: 'SUCCESS' }],
  }))

  const res = await app.inject({
    method: 'GET',
    url: '/api/v1/automation-executions/exec-1',
    headers: authHeaders(),
  })

  assert.equal(res.statusCode, 200)
  assert.equal(res.json().id, 'exec-1')
  assert.equal(res.json().actions.length, 1)
})

test('rota: GET /:id de execução de outro usuário retorna 404', async (t) => {
  t.mock.method(AutomationExecutionRepository.prototype, 'findByIdForUser', async () => null)
  const res = await app.inject({
    method: 'GET',
    url: '/api/v1/automation-executions/exec-1',
    headers: authHeaders(),
  })
  assert.equal(res.statusCode, 404)
})

test('rota: POST /:id/replay reexecuta a ocorrência com segurança', async (t) => {
  const calls: any[] = []
  t.mock.method(ExecutionManager.prototype, 'replay', async (...args: any[]) => {
    calls.push(args)
    return { id: 'exec-replay', status: 'SUCCESS' }
  })

  const res = await app.inject({
    method: 'POST',
    url: '/api/v1/automation-executions/exec-1/replay',
    headers: authHeaders(),
  })

  assert.equal(res.statusCode, 200)
  assert.equal(res.json().id, 'exec-replay')
  assert.deepEqual(calls[0], ['exec-1', USER_ID])
})

test('rota: POST /:id/replay de execução de outro usuário retorna 404', async (t) => {
  t.mock.method(ExecutionManager.prototype, 'replay', async () => {
    throw { statusCode: 404, message: 'Execução não encontrada' }
  })
  const res = await app.inject({
    method: 'POST',
    url: '/api/v1/automation-executions/exec-1/replay',
    headers: authHeaders(),
  })
  assert.equal(res.statusCode, 404)
})
