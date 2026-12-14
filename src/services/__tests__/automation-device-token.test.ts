import { test, before, after } from 'node:test'
import assert from 'node:assert/strict'
import Fastify, { FastifyInstance } from 'fastify'
import jwt from '@fastify/jwt'

import { DevicePushTokenRepository } from '../../repositories/device-push-token.repository'
import { automationRoutes } from '../../routes/automation.routes'
import { errorHandler } from '../../middlewares/errorHandler'

const USER_ID = 'user-device-token'
const EXPO_TOKEN = 'ExponentPushToken[teste-automation-device]'
let app: FastifyInstance
let authToken: string

before(async () => {
  app = Fastify({ logger: false })
  await app.register(jwt, { secret: 'automation-device-secret' })
  app.setErrorHandler(errorHandler)
  await app.register(automationRoutes, { prefix: '/api/v1' })
  await app.ready()
  authToken = app.jwt.sign({ sub: USER_ID })
})

after(async () => {
  await app.close()
})

test('rota: registro de push token exige autenticação', async (t) => {
  let called = false
  t.mock.method(DevicePushTokenRepository.prototype, 'register', async () => {
    called = true
    return {}
  })

  const response = await app.inject({
    method: 'PUT',
    url: '/api/v1/devices/push-token',
    payload: { token: EXPO_TOKEN, platform: 'android' },
  })

  assert.equal(response.statusCode, 401)
  assert.equal(called, false)
})

test('rota: PUT registra o token somente para o usuário autenticado', async (t) => {
  const calls: any[] = []
  t.mock.method(DevicePushTokenRepository.prototype, 'register', async (...args: any[]) => {
    calls.push(args)
    return { id: 'device-1' }
  })

  const response = await app.inject({
    method: 'PUT',
    url: '/api/v1/devices/push-token',
    headers: { authorization: `Bearer ${authToken}` },
    payload: { token: EXPO_TOKEN, platform: 'android' },
  })

  assert.equal(response.statusCode, 200)
  assert.deepEqual(response.json(), { registered: true })
  assert.deepEqual(calls, [[USER_ID, EXPO_TOKEN, 'android']])
})

test('rota: registro aplica a plataforma android por padrão', async (t) => {
  const calls: any[] = []
  t.mock.method(DevicePushTokenRepository.prototype, 'register', async (...args: any[]) => {
    calls.push(args)
    return { id: 'device-1' }
  })

  const response = await app.inject({
    method: 'PUT',
    url: '/api/v1/devices/push-token',
    headers: { authorization: `Bearer ${authToken}` },
    payload: { token: EXPO_TOKEN },
  })

  assert.equal(response.statusCode, 200)
  assert.deepEqual(calls[0], [USER_ID, EXPO_TOKEN, 'android'])
})

test('rota: payload inválido é rejeitado sem tocar no banco', async (t) => {
  let called = false
  t.mock.method(DevicePushTokenRepository.prototype, 'register', async () => {
    called = true
    return {}
  })

  const response = await app.inject({
    method: 'PUT',
    url: '/api/v1/devices/push-token',
    headers: { authorization: `Bearer ${authToken}` },
    payload: { token: 'curto', platform: 'windows' },
  })

  assert.equal(response.statusCode, 400)
  assert.equal(called, false)
})

test('rota: DELETE desativa o token no escopo do usuário autenticado', async (t) => {
  const calls: any[] = []
  t.mock.method(DevicePushTokenRepository.prototype, 'deactivate', async (...args: any[]) => {
    calls.push(args)
    return { count: 1 }
  })

  const response = await app.inject({
    method: 'DELETE',
    url: '/api/v1/devices/push-token',
    headers: { authorization: `Bearer ${authToken}` },
    payload: { token: EXPO_TOKEN },
  })

  assert.equal(response.statusCode, 204)
  assert.deepEqual(calls, [[USER_ID, EXPO_TOKEN]])
})
