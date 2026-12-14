import { test, mock } from 'node:test'
import assert from 'node:assert/strict'
import { ExecutionManager } from '../automation/execution-manager'
import { AutomationRepository } from '../../repositories/automation.repository'
import { AutomationExecutionRepository } from '../../repositories/automation-execution.repository'
import { AutomationEventPoller } from '../automation/event-poller'
import { PushReceiptService } from '../automation/push'

/**
 * Fase 7.1.6 — Execution Manager: claim atômico, retry com backoff,
 * recuperação de órfãos, cota diária e replay seguro.
 *
 * Nenhum acesso real ao banco: todos os repositories e o executor são
 * fakes, e cada chamada é inspecionada.
 */

const NOW = new Date('2026-12-11T12:00:00Z')

const snapshot = {
  timezone: 'America/Sao_Paulo',
  name: 'Rotina',
  triggers: [{ id: 'trigger-1', type: 'SCHEDULE', config: { kind: 'DAILY', time: '08:00' } }],
  conditions: [{ id: 'cond-1', order: 0, type: 'IS_WEEKDAY', config: { weekdays: [5] }, negate: false }],
  actions: [{ id: 'action-1', order: 0, type: 'CREATE_TASK', config: { title: 'Revisar leads' } }],
}

function fakeDeps(overrides: any = {}) {
  const calls: any = {
    createdForSchedule: [],
    created: [],
    claims: [],
    completed: [],
    retries: [],
    executed: [],
    recovered: [],
  }
  const deps = {
    now: () => NOW,
    maxPerDay: 200,
    automationRepository: {
      findDueSchedules: async () => [],
    },
    executionRepository: {
      findDue: async () => [],
      claim: async (id: string) => {
        calls.claims.push(id)
        return true
      },
      complete: async (id: string, status: string, data: any = {}) => {
        calls.completed.push({ id, status, data })
        return { id, status }
      },
      scheduleRetry: async (id: string, nextAttemptAt: Date, errorCode: string, errorMessage: string) => {
        calls.retries.push({ id, nextAttemptAt, errorCode, errorMessage })
        return { id }
      },
      createForSchedule: async (params: any) => {
        calls.createdForSchedule.push(params)
        return { id: 'exec-new', ...params.execution }
      },
      createWithQuota: async (data: any) => {
        calls.created.push(data)
        return { id: 'exec-replay', ...data }
      },
      findByIdForUser: async () => null,
      recoverOrphans: async () => {
        calls.recovered.push(true)
        return 0
      },
    },
    executor: {
      execute: async (execution: any, actions: any[], context: any) => {
        calls.executed.push({ execution, actions, context })
        return { status: 'SUCCESS', results: [] }
      },
    },
    ...overrides,
  }
  return { deps, calls }
}

function executionRow(overrides: any = {}) {
  return {
    id: 'exec-1',
    automationId: 'auto-1',
    userId: 'user-1',
    rootOccurrenceKey: 'sched:2026-12-11',
    occurrenceKey: 'sched:2026-12-11',
    definitionSnapshot: snapshot,
    context: { trigger: { type: 'SCHEDULE' } },
    attempt: 1,
    maxAttempts: 3,
    scheduledFor: NOW,
    ...overrides,
  }
}

test('schedule vencido cria execução com occurrenceKey e avança o próximo disparo', async () => {
  const { deps, calls } = fakeDeps({
    automationRepository: {
      findDueSchedules: async () => [
        {
          id: 'sched-1',
          kind: 'DAILY',
          config: { kind: 'DAILY', time: '08:00' },
          nextRunAt: new Date('2026-12-11T11:00:00Z'),
          triggerId: 'trigger-1',
          automation: { id: 'auto-1', userId: 'user-1', name: 'Rotina', timezone: 'America/Sao_Paulo', triggers: [], conditions: [], actions: [] },
        },
      ],
    },
  })
  const manager = new ExecutionManager(deps as any)
  await manager.tick()

  assert.equal(calls.createdForSchedule.length, 1)
  const params = calls.createdForSchedule[0]
  assert.equal(params.scheduleId, 'sched-1')
  assert.equal(params.execution.occurrenceKey, 'sched:sched-1:2026-12-11T11:00:00.000Z')
  assert.equal(params.execution.rootOccurrenceKey, params.execution.occurrenceKey)
  assert.equal(params.execution.automationId, 'auto-1')
  assert.equal(params.execution.userId, 'user-1')
  assert.ok(params.nextRunAt > params.expectedNextRunAt)
  assert.equal(params.maxPerDay, 200)
})

test('execução só roda quando o claim é vencido', async () => {
  const { deps, calls } = fakeDeps({
    executionRepository: {
      findDue: async () => [executionRow()],
      claim: async () => false,
      complete: async () => ({}),
      scheduleRetry: async () => ({}),
      createForSchedule: async () => null,
      createWithQuota: async () => null,
      findByIdForUser: async () => null,
      recoverOrphans: async () => 0,
    },
  })
  const manager = new ExecutionManager(deps as any)
  await manager.tick()
  assert.equal(calls.executed.length, 0)
  assert.equal(calls.completed.length, 0)
})

test('condição não satisfeita marca a execução como SKIPPED sem executar ações', async () => {
  const { deps, calls } = fakeDeps({
    executionRepository: {
      findDue: async () => [executionRow({ context: { trigger: { type: 'SCHEDULE' } } })],
      claim: async () => true,
      complete: async (id: string, status: string, data: any = {}) => {
        calls.completed.push({ id, status, data })
        return { id, status }
      },
      scheduleRetry: async () => ({}),
      createForSchedule: async () => null,
      createWithQuota: async () => null,
      findByIdForUser: async () => null,
      recoverOrphans: async () => 0,
    },
  })
  const manager = new ExecutionManager(deps as any)
  // 2026-12-12 é sábado → IS_WEEKDAY [5] (sexta) é falsa.
  await manager.runExecution(executionRow({ context: {} }), new Date('2026-12-12T12:00:00Z'))
  assert.equal(calls.completed[0].status, 'SKIPPED')
  assert.equal(calls.executed.length, 0)
})

test('sucesso marca a execução como SUCCESS', async () => {
  const { deps, calls } = fakeDeps()
  const manager = new ExecutionManager(deps as any)
  await manager.runExecution(executionRow(), NOW)
  assert.equal(calls.completed[0].status, 'SUCCESS')
  assert.equal(calls.executed.length, 1)
  assert.equal(calls.executed[0].actions.length, 1)
})

test('falha com tentativas restantes agenda retry com backoff', async () => {
  const { deps, calls } = fakeDeps({
    executor: {
      execute: async () => ({ status: 'FAILED', results: [] }),
    },
  })
  const manager = new ExecutionManager(deps as any)
  await manager.runExecution(executionRow({ attempt: 1 }), NOW)
  assert.equal(calls.retries.length, 1)
  assert.equal(calls.retries[0].id, 'exec-1')
  assert.ok(calls.retries[0].nextAttemptAt.getTime() > NOW.getTime())
  assert.equal(calls.completed.length, 0)
})

test('falha com tentativas esgotadas marca a execução como FAILED', async () => {
  const { deps, calls } = fakeDeps({
    executor: {
      execute: async () => ({ status: 'FAILED', results: [] }),
    },
  })
  const manager = new ExecutionManager(deps as any)
  await manager.runExecution(executionRow({ attempt: 3, maxAttempts: 3 }), NOW)
  assert.equal(calls.completed[0].status, 'FAILED')
  assert.equal(calls.retries.length, 0)
})

test('replay usa o snapshot original e mantém a rootOccurrenceKey', async () => {
  const original = executionRow({ id: 'exec-original', status: 'FAILED' })
  const { deps, calls } = fakeDeps({
    executionRepository: {
      findDue: async () => [],
      claim: async () => true,
      complete: async () => ({}),
      scheduleRetry: async () => ({}),
      createForSchedule: async () => null,
      createWithQuota: async (data: any) => {
        calls.created.push(data)
        return { id: 'exec-replay', ...data }
      },
      findByIdForUser: async () => original,
      recoverOrphans: async () => 0,
    },
  })
  const manager = new ExecutionManager(deps as any)
  const replayed = await manager.replay('exec-original', 'user-1')

  assert.equal(replayed.id, 'exec-replay')
  const data = calls.created[0]
  assert.equal(data.rootOccurrenceKey, original.rootOccurrenceKey)
  assert.notEqual(data.occurrenceKey, original.occurrenceKey)
  assert.deepEqual(data.definitionSnapshot, original.definitionSnapshot)
})

test('replay de execução de outro usuário retorna 404', async () => {
  const { deps } = fakeDeps()
  const manager = new ExecutionManager(deps as any)
  await assert.rejects(
    () => manager.replay('exec-original', 'user-outro'),
    (error: any) => error.statusCode === 404,
  )
})

test('tick recupera execuções órfãs antes de processar novas', async () => {
  const { deps, calls } = fakeDeps()
  const manager = new ExecutionManager(deps as any)
  await manager.tick()
  assert.equal(calls.recovered.length, 1)
})

function scheduleRow(id: string, userId: string) {
  return {
    id,
    kind: 'DAILY',
    config: { kind: 'DAILY', time: '08:00' },
    nextRunAt: new Date('2026-12-11T11:00:00Z'),
    triggerId: 'trigger-1',
    automation: {
      id: `auto-${id}`,
      userId,
      name: 'Rotina',
      timezone: 'America/Sao_Paulo',
      triggers: [],
      conditions: [],
      actions: [],
    },
  }
}

test('cota esgotada de um usuário não aborta o tick nem bloqueia outros schedules e retries', async () => {
  const { deps, calls } = fakeDeps({
    automationRepository: {
      findDueSchedules: async () => [scheduleRow('sched-cota', 'user-1'), scheduleRow('sched-ok', 'user-2')],
    },
    executionRepository: {
      findDue: async () => [executionRow({ id: 'exec-retry' })],
      claim: async (id: string) => {
        calls.claims.push(id)
        return true
      },
      complete: async (id: string, status: string, data: any = {}) => {
        calls.completed.push({ id, status, data })
        return { id, status }
      },
      scheduleRetry: async () => ({}),
      createForSchedule: async (params: any) => {
        calls.createdForSchedule.push(params)
        if (params.scheduleId === 'sched-cota') {
          throw { statusCode: 429, message: 'Limite de 200 execuções por dia atingido' }
        }
        return { id: `exec-${params.scheduleId}`, ...params.execution }
      },
      createWithQuota: async () => null,
      findByIdForUser: async () => null,
      recoverOrphans: async () => 0,
    },
  })

  const summary = await new ExecutionManager(deps as any).tick()

  assert.equal(calls.createdForSchedule.length, 2)
  assert.ok(calls.claims.includes('exec-sched-ok'))
  assert.ok(calls.claims.includes('exec-retry'))
  assert.equal(summary.errors, 1)
})

test('schedule cuja ocorrência foi descartada pela cota não é executado', async () => {
  const { deps, calls } = fakeDeps({
    automationRepository: {
      findDueSchedules: async () => [scheduleRow('sched-cota', 'user-1')],
    },
    executionRepository: {
      findDue: async () => [],
      claim: async (id: string) => {
        calls.claims.push(id)
        return true
      },
      complete: async () => ({}),
      scheduleRetry: async () => ({}),
      createForSchedule: async () => ({ quotaExceeded: true }),
      createWithQuota: async () => null,
      findByIdForUser: async () => null,
      recoverOrphans: async () => 0,
    },
  })

  const summary = await new ExecutionManager(deps as any).tick()

  assert.equal(summary.quotaSkipped, 1)
  assert.equal(summary.created, 0)
  assert.equal(calls.claims.length, 0)
  assert.equal(calls.executed.length, 0)
})

test('tick marca push antigo como AMBIGUOUS, sincroniza receipts e aplica retenção', async () => {
  const { deps } = fakeDeps()
  const maintenance: any[] = []
  ;(deps.executionRepository as any).markAmbiguousPushEffects = async (cutoff: Date) => {
    maintenance.push(['ambiguous', cutoff])
    return { count: 2 }
  }
  ;(deps.executionRepository as any).deleteExpired = async (cutoff: Date, take: number) => {
    maintenance.push(['expired', cutoff, take])
    return 5
  }
  ;(deps as any).pushReceipts = {
    syncReceipts: async (limit: number) => {
      maintenance.push(['receipts', limit])
      return 3
    },
  }
  ;(deps as any).pushAmbiguousTimeoutMs = 600_000
  ;(deps as any).retentionDays = 90

  const summary = await new ExecutionManager(deps as any).tick()

  assert.deepEqual(maintenance, [
    ['ambiguous', new Date(NOW.getTime() - 600_000)],
    ['receipts', 25],
    ['expired', new Date(NOW.getTime() - 90 * 86_400_000), 25],
  ])
  assert.equal(summary.pushAmbiguous, 2)
  assert.equal(summary.receiptsSynced, 3)
  assert.equal(summary.expiredRemoved, 5)
})

test('falha em uma etapa de manutenção não derruba o ciclo nem impede as demais', async () => {
  const { deps } = fakeDeps()
  let receipts = 0
  let expired = 0
  ;(deps.executionRepository as any).markAmbiguousPushEffects = async () => {
    throw new Error('banco indisponível')
  }
  ;(deps.executionRepository as any).deleteExpired = async () => {
    expired += 1
    return 0
  }
  ;(deps as any).pushReceipts = {
    syncReceipts: async () => {
      receipts += 1
      return 0
    },
  }

  const summary = await new ExecutionManager(deps as any).tick()

  assert.equal(receipts, 1)
  assert.equal(expired, 1)
  assert.equal(summary.errors, 1)
})

test('composição padrão conecta receipts, ambiguidade e retenção ao tick', async () => {
  const syncReceipts = mock.method(PushReceiptService.prototype, 'syncReceipts', async () => 0)
  const ambiguous = mock.method(
    AutomationExecutionRepository.prototype,
    'markAmbiguousPushEffects',
    async () => ({ count: 0 }),
  )
  const expired = mock.method(AutomationExecutionRepository.prototype, 'deleteExpired', async () => 0)
  mock.method(AutomationExecutionRepository.prototype, 'recoverOrphans', async () => 0)
  mock.method(AutomationExecutionRepository.prototype, 'findDue', async () => [])
  mock.method(AutomationRepository.prototype, 'findDueSchedules', async () => [])
  mock.method(AutomationEventPoller.prototype, 'poll', async () => ({
    dispatched: 0,
    created: 0,
    duplicates: 0,
    errors: 0,
  }))

  await new ExecutionManager().tick(NOW)

  assert.equal(syncReceipts.mock.callCount(), 1)
  assert.equal(ambiguous.mock.callCount(), 1)
  assert.equal(expired.mock.callCount(), 1)
})
