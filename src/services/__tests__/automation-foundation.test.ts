import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { prisma } from '../../lib/prisma'
import { AutomationRepository } from '../../repositories/automation.repository'
import { AutomationExecutionRepository } from '../../repositories/automation-execution.repository'
import { DevicePushTokenRepository } from '../../repositories/device-push-token.repository'

const MIGRATION = join(__dirname, '../../../prisma/migrations/20261211000000_add_automation_engine/migration.sql')

/**
 * TabelasNovas — todas as tabelas criadas por esta fase. A migration pode
 * apenas FAZER FKs nestas tabelas; qualquer `ALTER TABLE` em tabela
 * preexistente (tasks, users, ...) seria uma migration não aditiva.
 */
const NEW_TABLES = [
  'automations',
  'automation_triggers',
  'automation_conditions',
  'automation_actions',
  'automation_schedules',
  'automation_executions',
  'automation_execution_actions',
  'automation_action_effects',
  'device_push_tokens',
]

/**
 * Os delegates do Prisma expõem métodos como ACESSORES (getter), e o
 * `mock.method` do node:test lê o `value` do descritor — que é `undefined`
 * para acessores, quebrando o mock. Por isso os repositories recebem o
 * client por injeção (padrão: o singleton real) e o teste injeta um client
 * falso com funções comuns.
 */
function fakeDb(models: Record<string, any>): any {
  return models
}

test('migration é aditiva e contém as constraints de idempotência', () => {
  const sql = readFileSync(MIGRATION, 'utf8')
  assert.equal((sql.match(/CREATE TABLE/g) || []).length, 9)
  assert.doesNotMatch(sql, /DROP\s+(TABLE|INDEX|COLUMN)|ALTER\s+COLUMN|RENAME\s+TO/i)
  const alteredTables = [...sql.matchAll(/ALTER TABLE "([^"]+)"/g)].map((m) => m[1])
  assert.ok(alteredTables.length > 0)
  for (const table of alteredTables) {
    assert.ok(NEW_TABLES.includes(table), `ALTER inesperado em tabela preexistente: ${table}`)
  }
  assert.match(sql, /"automation_executions_automationId_occurrenceKey_key"/)
  assert.match(sql, /"automation_action_effects_effectKey_key"/)
  assert.match(sql, /"automation_execution_actions_executionId_effectKey_key"/)
})

test('automation por id sempre restringe a consulta ao usuário dono', async () => {
  const calls: any[] = []
  const db = fakeDb({
    automation: {
      findFirst: async (args: any) => {
        calls.push(args)
        return { id: 'a1', userId: 'user-1' }
      },
    },
  })
  const repo = new AutomationRepository(db)
  await repo.findById('a1', 'user-1')
  await repo.findById('a1', 'user-2')
  assert.deepEqual(calls.map((c) => c.where), [
    { id: 'a1', userId: 'user-1' },
    { id: 'a1', userId: 'user-2' },
  ])
})

test('listagem de automações sempre filtra por userId', async () => {
  const calls: any[] = []
  const db = fakeDb({
    automation: {
      findMany: async (args: any) => {
        calls.push(args)
        return []
      },
    },
  })
  await new AutomationRepository(db).findMany('user-1', { skip: 0, take: 20 })
  assert.equal(calls[0].where.userId, 'user-1')
})

test('claim só é vencido quando o UPDATE condicional muda uma linha', async () => {
  const calls: any[] = []
  let count = 1
  const db = fakeDb({
    automationExecution: {
      updateMany: async (args: any) => {
        calls.push(args)
        const result = count
        count = 0
        return { count: result }
      },
    },
  })
  const repo = new AutomationExecutionRepository(db)
  const now = new Date('2026-12-11T12:00:00Z')
  assert.equal(await repo.claim('exec-1', now), true)
  assert.equal(await repo.claim('exec-1', now), false)
  assert.equal(calls[0].where.id, 'exec-1')
  assert.equal(calls[0].where.status, 'PENDING')
  assert.deepEqual(calls[0].data.attempt, { increment: 1 })
  assert.equal(calls[0].data.status, 'RUNNING')
})

test('execução duplicada na constraint de ocorrência retorna null', async (t) => {
  t.mock.method(prisma, '$transaction', async () => {
    throw { code: 'P2002', meta: { target: ['automationId', 'occurrenceKey'] } }
  })
  const result = await new AutomationExecutionRepository().createWithQuota(
    { automationId: 'a1', userId: 'u1' },
    200,
    new Date('2026-12-11T12:00:00Z'),
  )
  assert.equal(result, null)
})

test('cota diária usa lock por usuário e impede criação acima do limite', async (t) => {
  const calls: string[] = []
  const tx: any = {
    $executeRaw: async () => { calls.push('lock'); return 1 },
    automationExecution: {
      count: async () => { calls.push('count'); return 200 },
      create: async () => { calls.push('create'); return { id: 'unexpected' } },
    },
  }
  t.mock.method(prisma, '$transaction', async (callback: any) => callback(tx))
  await assert.rejects(
    () => new AutomationExecutionRepository().createWithQuota(
      { automationId: 'a1', userId: 'u1' },
      200,
      new Date('2026-12-11T12:00:00Z'),
    ),
    (error: any) => error.statusCode === 429,
  )
  assert.deepEqual(calls, ['lock', 'count'])
})

test('cota esgotada no agendamento avança nextRunAt e descarta a ocorrência sem lançar 429', async (t) => {
  const calls: string[] = []
  const tx: any = {
    $executeRaw: async () => { calls.push('lock'); return 1 },
    automationSchedule: {
      updateMany: async () => { calls.push('advance'); return { count: 1 } },
    },
    automationExecution: {
      count: async () => { calls.push('count'); return 200 },
      create: async () => { calls.push('create'); return { id: 'unexpected' } },
    },
  }
  t.mock.method(prisma, '$transaction', async (callback: any) => callback(tx))

  const result = await new AutomationExecutionRepository().createForSchedule({
    scheduleId: 's1',
    expectedNextRunAt: new Date('2026-12-11T11:00:00Z'),
    nextRunAt: new Date('2026-12-12T11:00:00Z'),
    execution: { automationId: 'a1', userId: 'u1' },
    maxPerDay: 200,
    now: new Date('2026-12-11T12:00:00Z'),
  })

  assert.deepEqual(result, { quotaExceeded: true })
  assert.deepEqual(calls, ['lock', 'advance', 'count'])
})

test('token de push é reatribuído ao usuário atual e logout não desativa token de outro usuário', async () => {
  const upserts: any[] = []
  const updates: any[] = []
  const db = fakeDb({
    devicePushToken: {
      upsert: async (args: any) => {
        upserts.push(args)
        return { id: 'device-1' }
      },
      updateMany: async (args: any) => {
        updates.push(args)
        return { count: 0 }
      },
    },
  })
  const repo = new DevicePushTokenRepository(db)
  await repo.register('user-1', 'ExponentPushToken[fake]', 'android')
  await repo.deactivate('user-2', 'ExponentPushToken[fake]')
  assert.equal(upserts[0].update.userId, 'user-1')
  assert.equal(upserts[0].update.isActive, true)
  assert.deepEqual(updates[0].where, { token: 'ExponentPushToken[fake]', userId: 'user-2' })
})
