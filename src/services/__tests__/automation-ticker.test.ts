import { test, before, after } from 'node:test'
import assert from 'node:assert/strict'
import Fastify, { FastifyInstance } from 'fastify'
import rateLimit from '@fastify/rate-limit'

import { internalAutomationRoutes } from '../../routes/internal-automation.routes'
import { automationTickerPlugin } from '../../plugins/automation-ticker'
import { errorHandler } from '../../middlewares/errorHandler'
import { AutomationTicker } from '../automation/ticker'

/**
 * Fase 7.1.7 — ticker do motor e endpoint interno.
 *
 * O endpoint é acionado pelo GitHub Actions (plano gratuito) e nunca por
 * um usuário comum: exige segredo interno, comparado de forma constante,
 * com rate limit próprio. Sem o segredo configurado, responde 503 (o
 * processo continua no ar — nada de derrubar o boot).
 *
 * Os testes usam um manager falso: o motor real fala com o banco, e a
 * suíte não pode depender de banco.
 */

const SECRET = 'segredo-interno-do-ticker-123456'

let app: FastifyInstance
let ticks = 0

before(async () => {
  app = Fastify({ logger: false })
  await app.register(rateLimit, { max: 100, timeWindow: '1 minute' })
  app.setErrorHandler(errorHandler)
  await app.register(internalAutomationRoutes, {
    prefix: '/api/v1',
    manager: {
      tick: async () => {
        ticks += 1
        return { executed: 1 }
      },
    },
  })
  await app.ready()
})

after(async () => {
  await app.close()
})

function setSecret(value?: string) {
  if (value === undefined) delete process.env.AUTOMATION_TICKER_SECRET
  else process.env.AUTOMATION_TICKER_SECRET = value
}

test('endpoint interno sem segredo configurado responde 503', async () => {
  setSecret(undefined)
  const res = await app.inject({
    method: 'POST',
    url: '/api/v1/internal/automation/tick',
    headers: { 'x-automation-secret': SECRET },
  })
  assert.equal(res.statusCode, 503)
})

test('endpoint interno sem cabeçalho de segredo responde 401', async () => {
  setSecret(SECRET)
  const res = await app.inject({ method: 'POST', url: '/api/v1/internal/automation/tick' })
  assert.equal(res.statusCode, 401)
})

test('endpoint interno com segredo errado responde 401', async () => {
  setSecret(SECRET)
  const res = await app.inject({
    method: 'POST',
    url: '/api/v1/internal/automation/tick',
    headers: { 'x-automation-secret': 'outro-segredo-errado-123456' },
  })
  assert.equal(res.statusCode, 401)
})

test('endpoint interno com segredo correto executa um ciclo do motor', async () => {
  setSecret(SECRET)
  const before = ticks
  const res = await app.inject({
    method: 'POST',
    url: '/api/v1/internal/automation/tick',
    headers: { 'x-automation-secret': SECRET },
  })
  assert.equal(res.statusCode, 200)
  assert.equal(res.json().ok, true)
  assert.equal(ticks, before + 1)
})

test('ticker executa um ciclo e não propaga erro', async () => {
  const errors: unknown[] = []
  const ticker = new AutomationTicker({
    manager: {
      tick: async () => {
        throw new Error('falha no motor')
      },
    },
    intervalMs: 60_000,
    onError: (error) => errors.push(error),
  })
  await ticker.runOnce()
  assert.equal(errors.length, 1)
})

test('ticker não sobrepõe execuções', async () => {
  let running = 0
  let maxConcurrent = 0
  const ticker = new AutomationTicker({
    manager: {
      tick: async () => {
        running += 1
        maxConcurrent = Math.max(maxConcurrent, running)
        await new Promise((resolve) => setTimeout(resolve, 20))
        running -= 1
      },
    },
    intervalMs: 60_000,
  })
  await Promise.all([ticker.runOnce(), ticker.runOnce()])
  assert.equal(maxConcurrent, 1)
})

test('ticker parado não executa novos ciclos', async () => {
  let calls = 0
  const ticker = new AutomationTicker({
    manager: {
      tick: async () => {
        calls += 1
      },
    },
    intervalMs: 60_000,
  })
  ticker.start()
  assert.equal(ticker.running, true)
  ticker.stop()
  assert.equal(ticker.running, false)
  await ticker.runOnce()
  assert.equal(calls, 0)
})

test('plugin não bloqueia o boot enquanto o catch-up está em andamento', async () => {
  let release: () => void = () => {}
  const gate = new Promise<void>((resolve) => {
    release = resolve
  })
  const instance = Fastify({ logger: false })
  await automationTickerPlugin(instance, {
    manager: {
      tick: async () => {
        await gate
        return {}
      },
    },
    intervalMs: 60_000,
  })

  const readyPromise = instance.ready().then(() => 'ready')
  const result = await Promise.race([
    readyPromise,
    new Promise<string>((resolve) => setTimeout(() => resolve('blocked'), 100)),
  ])

  release()
  await readyPromise
  await instance.close()
  assert.equal(result, 'ready')
})

test('plugin faz catch-up no boot e para o ticker no encerramento', async () => {
  let calls = 0
  const instance = Fastify({ logger: false })
  await automationTickerPlugin(instance, {
    manager: {
      tick: async () => {
        calls += 1
        return {}
      },
    },
    intervalMs: 60_000,
  })
  await instance.ready()
  assert.equal(calls, 1)
  assert.equal(instance.automationTicker.running, true)
  await instance.close()
  assert.equal(instance.automationTicker.running, false)
})
