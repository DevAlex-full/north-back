import { test, mock, afterEach } from 'node:test'
import assert from 'node:assert/strict'

import { TaskRepository } from '../../repositories/task.repository'
import { LeadRepository } from '../../repositories/lead.repository'
import { IntegrationEventRepository } from '../../repositories/integration-event.repository'
import { AutomationExecutionRepository } from '../../repositories/automation-execution.repository'
import { AutomationRepository } from '../../repositories/automation.repository'
import { TaskService } from '../task.service'
import { LeadService } from '../lead.service'
import { DomainEventService } from '../automation/domain-events'
import { AutomationEventPoller } from '../automation/event-poller'
import { ExecutionManager } from '../automation/execution-manager'

/**
 * Fase 7.1.9 — eventos de domínio.
 *
 * `IntegrationEvent` é a fonte de eventos de domínio: quem conclui uma
 * tarefa ou cria um lead registra um evento (best-effort, sem derrubar o
 * fluxo), e o poller transforma eventos em execuções com
 * `occurrenceKey = event:<id>` — a constraint única garante que o mesmo
 * evento nunca dispara a mesma automação duas vezes.
 */

const NOW = new Date('2026-12-11T12:00:00Z')

afterEach(() => {
  mock.restoreAll()
})

function domainEvent(overrides: any = {}) {
  return {
    id: 'evt-1',
    userId: 'user-1',
    integration: 'NORTH_APP',
    operation: 'TASK_COMPLETED',
    status: 'SUCCESS',
    metadata: { taskId: 'task-1' },
    createdAt: NOW,
    ...overrides,
  }
}

function automation(overrides: any = {}) {
  return {
    id: 'auto-1',
    userId: 'user-1',
    name: 'Ao concluir tarefa',
    timezone: 'America/Sao_Paulo',
    isActive: true,
    triggers: [{ id: 'trig-1', type: 'EVENT', config: { event: 'TASK_COMPLETED' }, isActive: true }],
    conditions: [],
    actions: [{ id: 'act-1', order: 0, type: 'ADD_ACTIVITY_LOG', config: { title: 'Registrado' } }],
    ...overrides,
  }
}

function fakePollerDeps(overrides: any = {}) {
  const calls: any = { created: [], dispatched: [], automationsFor: [] }
  const deps = {
    now: () => NOW,
    batchSize: 25,
    maxPerDay: 200,
    eventRepository: {
      findUndispatched: async () => [domainEvent()],
      markDispatched: async (id: string) => {
        calls.dispatched.push(id)
        return { id }
      },
    },
    automationRepository: {
      findActiveEventAutomations: async (userId: string) => {
        calls.automationsFor.push(userId)
        return [automation()]
      },
    },
    executionRepository: {
      createWithQuota: async (data: any) => {
        calls.created.push(data)
        return { id: `exec-${calls.created.length}`, ...data }
      },
    },
    ...overrides,
  }
  return { deps, calls }
}

/* -------------------------------------------------------------------------- */
/* Emissão                                                                     */
/* -------------------------------------------------------------------------- */

test('emit registra o evento de domínio com metadata sanitizada', async () => {
  const create = mock.method(IntegrationEventRepository.prototype, 'create', async (data: any) => ({
    id: 'evt-1',
    ...data,
  }))
  const service = new DomainEventService()
  const result = await service.emit({
    userId: 'user-1',
    event: 'TASK_COMPLETED',
    payload: { taskId: 'task-1', title: 'Ligar para o lead', token: 'não-pode-ser-persistido' },
  })

  assert.equal(result?.id, 'evt-1')
  const data = create.mock.calls[0].arguments[0] as any
  assert.equal(data.integration, 'NORTH_APP')
  assert.equal(data.operation, 'TASK_COMPLETED')
  assert.equal(data.status, 'SUCCESS')
  assert.equal(data.userId, 'user-1')
  assert.equal(data.metadata.taskId, 'task-1')
  assert.equal(data.metadata.token, undefined)
})

test('emit não propaga falha do registro (best-effort)', async () => {
  mock.method(IntegrationEventRepository.prototype, 'create', async () => {
    throw new Error('banco indisponível')
  })
  const service = new DomainEventService()
  const result = await service.emit({ userId: 'user-1', event: 'LEAD_CREATED', payload: {} })
  assert.equal(result, null)
})

test('concluir uma tarefa emite TASK_COMPLETED', async () => {
  const emit = mock.method(DomainEventService.prototype, 'emit', async () => ({ id: 'evt-1' }))
  mock.method(TaskRepository.prototype, 'findById', async () => ({
    id: 'task-1',
    userId: 'user-1',
    title: 'Ligar para o lead',
    status: 'PENDING',
    completedAt: null,
  }))
  mock.method(TaskRepository.prototype, 'update', async (id: string, userId: string, payload: any) => ({
    id,
    userId,
    title: 'Ligar para o lead',
    ...payload,
  }))

  await new TaskService().updateTask('user-1', 'task-1', { status: 'DONE' })

  assert.equal(emit.mock.callCount(), 1)
  const input = emit.mock.calls[0].arguments[0] as any
  assert.equal(input.event, 'TASK_COMPLETED')
  assert.equal(input.userId, 'user-1')
  assert.equal(input.payload.taskId, 'task-1')
})

test('atualizar tarefa sem concluir não emite evento', async () => {
  const emit = mock.method(DomainEventService.prototype, 'emit', async () => ({ id: 'evt-1' }))
  mock.method(TaskRepository.prototype, 'findById', async () => ({
    id: 'task-1',
    userId: 'user-1',
    status: 'PENDING',
    completedAt: null,
  }))
  mock.method(TaskRepository.prototype, 'update', async (id: string, userId: string, payload: any) => ({
    id,
    ...payload,
  }))

  await new TaskService().updateTask('user-1', 'task-1', { status: 'IN_PROGRESS' })
  assert.equal(emit.mock.callCount(), 0)
})

test('tarefa que já estava concluída não emite evento de novo', async () => {
  const emit = mock.method(DomainEventService.prototype, 'emit', async () => ({ id: 'evt-1' }))
  mock.method(TaskRepository.prototype, 'findById', async () => ({
    id: 'task-1',
    userId: 'user-1',
    status: 'DONE',
    completedAt: NOW,
  }))
  mock.method(TaskRepository.prototype, 'update', async (id: string, userId: string, payload: any) => ({
    id,
    ...payload,
  }))

  await new TaskService().updateTask('user-1', 'task-1', { status: 'DONE' })
  assert.equal(emit.mock.callCount(), 0)
})

test('criar lead emite LEAD_CREATED', async () => {
  const emit = mock.method(DomainEventService.prototype, 'emit', async () => ({ id: 'evt-1' }))
  mock.method(LeadRepository.prototype, 'create', async (data: any) => ({
    id: 'lead-1',
    status: 'NEW',
    ...data,
  }))

  await new LeadService().createLead('user-1', { name: 'Lead Teste' })

  assert.equal(emit.mock.callCount(), 1)
  const input = emit.mock.calls[0].arguments[0] as any
  assert.equal(input.event, 'LEAD_CREATED')
  assert.equal(input.userId, 'user-1')
  assert.equal(input.payload.leadId, 'lead-1')
})

test('falha na emissão não derruba a conclusão da tarefa', async () => {
  mock.method(DomainEventService.prototype, 'emit', async () => {
    throw new Error('falha ao registrar evento')
  })
  mock.method(TaskRepository.prototype, 'findById', async () => ({
    id: 'task-1',
    userId: 'user-1',
    status: 'PENDING',
    completedAt: null,
  }))
  const update = mock.method(TaskRepository.prototype, 'update', async (id: string, userId: string, payload: any) => ({
    id,
    ...payload,
  }))

  const updated = await new TaskService().updateTask('user-1', 'task-1', { status: 'DONE' })
  assert.equal(updated.id, 'task-1')
  assert.equal(update.mock.callCount(), 1)
})

/* -------------------------------------------------------------------------- */
/* Poller                                                                      */
/* -------------------------------------------------------------------------- */

test('evento de domínio cria execução com occurrenceKey event:<id>', async () => {
  const { deps, calls } = fakePollerDeps()
  const poller = new AutomationEventPoller(deps as any)
  const result = await poller.poll(NOW)

  assert.equal(calls.created.length, 1)
  const data = calls.created[0]
  assert.equal(data.occurrenceKey, 'event:evt-1')
  assert.equal(data.rootOccurrenceKey, 'event:evt-1')
  assert.equal(data.automationId, 'auto-1')
  assert.equal(data.userId, 'user-1')
  assert.equal(data.triggerId, 'trig-1')
  assert.equal(data.status, 'PENDING')
  assert.deepEqual(calls.dispatched, ['evt-1'])
  assert.deepEqual(calls.automationsFor, ['user-1'])
  assert.equal(result.created, 1)
})

test('evento repetido não duplica a execução', async () => {
  const store = new Set<string>()
  const { deps, calls } = fakePollerDeps({
    executionRepository: {
      createWithQuota: async (data: any) => {
        const key = `${data.automationId}|${data.occurrenceKey}`
        if (store.has(key)) return null
        store.add(key)
        calls.created.push(data)
        return { id: `exec-${store.size}`, ...data }
      },
    },
  })
  const poller = new AutomationEventPoller(deps as any)
  await poller.poll(NOW)
  const second = await poller.poll(NOW)

  assert.equal(store.size, 1)
  assert.equal(calls.created.length, 1)
  assert.equal(second.created, 0)
  assert.equal(second.duplicates, 1)
})

test('evento sem automação correspondente é marcado como despachado sem execução', async () => {
  const { deps, calls } = fakePollerDeps({
    automationRepository: {
      findActiveEventAutomations: async () => [
        automation({
          triggers: [{ id: 'trig-1', type: 'EVENT', config: { event: 'LEAD_CREATED' }, isActive: true }],
        }),
      ],
    },
  })
  const poller = new AutomationEventPoller(deps as any)
  const result = await poller.poll(NOW)

  assert.equal(calls.created.length, 0)
  assert.deepEqual(calls.dispatched, ['evt-1'])
  assert.equal(result.created, 0)
})

test('automação de outro usuário não recebe o evento', async () => {
  const { deps, calls } = fakePollerDeps({
    automationRepository: {
      findActiveEventAutomations: async () => [automation({ userId: 'user-outro' })],
    },
  })
  const poller = new AutomationEventPoller(deps as any)
  const result = await poller.poll(NOW)

  assert.equal(calls.created.length, 0)
  assert.equal(result.created, 0)
})

test('evento sem dono não gera execução', async () => {
  const { deps, calls } = fakePollerDeps({
    eventRepository: {
      findUndispatched: async () => [domainEvent({ userId: null })],
      markDispatched: async (id: string) => {
        calls.dispatched.push(id)
        return { id }
      },
    },
  })
  const poller = new AutomationEventPoller(deps as any)
  const result = await poller.poll(NOW)

  assert.equal(calls.created.length, 0)
  assert.equal(calls.automationsFor.length, 0)
  assert.deepEqual(calls.dispatched, ['evt-1'])
  assert.equal(result.created, 0)
})

test('falha ao criar a execução não marca o evento como despachado', async () => {
  const { deps, calls } = fakePollerDeps({
    executionRepository: {
      createWithQuota: async () => {
        throw { statusCode: 429, message: 'Limite de execuções atingido' }
      },
    },
  })
  const poller = new AutomationEventPoller(deps as any)
  const result = await poller.poll(NOW)

  assert.equal(calls.dispatched.length, 0)
  assert.equal(result.errors, 1)
})

test('tick do motor despacha eventos antes de processar agendamentos', async () => {
  const order: string[] = []
  const manager = new ExecutionManager({
    now: () => NOW,
    maxPerDay: 200,
    batchSize: 25,
    retryBaseDelayMs: 1000,
    orphanTimeoutMs: 1000,
    eventPoller: {
      poll: async () => {
        order.push('events')
        return { dispatched: 1, created: 1, duplicates: 0, errors: 0 }
      },
    },
    automationRepository: {
      findDueSchedules: async () => {
        order.push('schedules')
        return []
      },
    },
    executionRepository: {
      recoverOrphans: async () => {
        order.push('orphans')
        return 0
      },
      findDue: async () => [],
      claim: async () => false,
      complete: async () => ({}),
      scheduleRetry: async () => ({}),
      createForSchedule: async () => null,
      createWithQuota: async () => null,
      findByIdForUser: async () => null,
    },
    executor: {
      execute: async () => ({ status: 'SUCCESS', results: [] }),
    },
  } as any)

  const summary = await manager.tick()
  assert.deepEqual(order, ['orphans', 'events', 'schedules'])
  assert.equal(summary.eventsCreated, 1)
  assert.equal(summary.eventsDispatched, 1)
})

test('composição padrão do motor injeta o repository de eventos no poller', async () => {
  const findUndispatched = mock.method(
    IntegrationEventRepository.prototype,
    'findUndispatched',
    async () => [],
  )
  mock.method(AutomationExecutionRepository.prototype, 'recoverOrphans', async () => 0)
  mock.method(AutomationExecutionRepository.prototype, 'findDue', async () => [])
  mock.method(AutomationRepository.prototype, 'findDueSchedules', async () => [])

  const summary = await new ExecutionManager().tick(NOW)

  assert.equal(findUndispatched.mock.callCount(), 1)
  assert.equal(summary.eventsDispatched, 0)
  assert.equal(summary.eventsCreated, 0)
})
