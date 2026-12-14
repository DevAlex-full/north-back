import { randomUUID } from 'node:crypto'
import { automationConfig } from '../../config/automation.config'
import { AUTOMATION_EVENTS } from '../../types/automation.types'
import { AutomationRepository } from '../../repositories/automation.repository'
import { AutomationExecutionRepository } from '../../repositories/automation-execution.repository'
import { IntegrationEventRepository } from '../../repositories/integration-event.repository'
import { buildDefinitionSnapshot } from './definition-snapshot'

/**
 * Fase 7.1.9 — poller de eventos de domínio.
 *
 * Lê os eventos ainda não despachados (`IntegrationEvent` com
 * `integration = NORTH_APP`) e cria UMA execução por automação cujo
 * gatilho EVENT corresponde ao tipo do evento.
 *
 * Idempotência em duas camadas:
 * - `occurrenceKey = event:<id>` com a constraint única
 *   `(automationId, occurrenceKey)` — o mesmo evento nunca dispara a
 *   mesma automação duas vezes, nem em replay nem em polls concorrentes;
 * - recibo de despacho (`AUTOMATION_DISPATCHED` com `correlationId = id`)
 *   — o evento não é relido nas próximas passadas, inclusive quando
 *   nenhuma automação corresponde a ele.
 *
 * Se a criação da execução falhar (ex.: cota diária), o recibo NÃO é
 * gravado: o evento volta na próxima passada.
 */
export interface EventPollerDeps {
  now: () => Date
  batchSize: number
  maxPerDay: number
  eventRepository: {
    findUndispatched(operations: string[], take: number): Promise<any[]>
    markDispatched(eventId: string, now: Date): Promise<any>
  }
  automationRepository: {
    findActiveEventAutomations(userId: string): Promise<any[]>
  }
  executionRepository: {
    createWithQuota(data: any, maxPerDay: number, now: Date): Promise<any>
  }
  /**
   * Observabilidade: Called a cada falha por evento. O poller nunca engole
   * o erro em silêncio — ele conta, registra a mensagem e a entrega ao
   * logger do processo.
   */
  onError?: (error: unknown, context: { eventId?: string }) => void
}

function defaultDeps(): EventPollerDeps {
  return {
    now: () => new Date(),
    batchSize: automationConfig.eventBatchSize,
    maxPerDay: automationConfig.maxExecutionsPerDay,
    eventRepository: new IntegrationEventRepository() as any,
    automationRepository: new AutomationRepository() as any,
    executionRepository: new AutomationExecutionRepository() as any,
    onError: (error, context) => {
      const message = error instanceof Error ? error.message : String(error)
      console.error('[automation] poller de eventos falhou', {
        eventId: context?.eventId,
        error: message,
      })
    },
  }
}

function matchingTrigger(automation: any, eventType: string) {
  return (automation?.triggers ?? []).find(
    (trigger: any) =>
      trigger.type === 'EVENT' && trigger.isActive !== false && trigger.config?.event === eventType,
  )
}

export class AutomationEventPoller {
  constructor(private readonly deps: EventPollerDeps = defaultDeps()) {}

  async poll(now: Date = this.deps.now()) {
    const summary = { dispatched: 0, created: 0, duplicates: 0, errors: 0, lastError: null as string | null }

    const events = await this.deps.eventRepository.findUndispatched(
      [...AUTOMATION_EVENTS],
      this.deps.batchSize ?? automationConfig.eventBatchSize,
    )

    for (const event of events) {
      try {
        if (event.userId) {
          const automations = await this.deps.automationRepository.findActiveEventAutomations(
            event.userId,
          )

          for (const automation of automations) {
            // Defesa em profundidade: o repository já filtra por usuário,
            // mas um evento nunca pode disparar automação de outro dono.
            if (automation.userId !== event.userId) continue

            const trigger = matchingTrigger(automation, event.operation)
            if (!trigger) continue

            const occurrenceKey = `event:${event.id}`
            const created = await this.deps.executionRepository.createWithQuota(
              {
                automationId: automation.id,
                userId: event.userId,
                triggerId: trigger.id,
                status: 'PENDING',
                occurrenceKey,
                rootOccurrenceKey: occurrenceKey,
                definitionSnapshot: buildDefinitionSnapshot(automation),
                context: {
                  event: { id: event.id, type: event.operation, occurredAt: event.createdAt },
                  payload: event.metadata ?? {},
                },
                scheduledFor: now,
                maxAttempts: 3,
                correlationId: randomUUID(),
              },
              this.deps.maxPerDay,
              now,
            )

            if (created) summary.created += 1
            else summary.duplicates += 1
          }
        }

        await this.deps.eventRepository.markDispatched(event.id, now)
        summary.dispatched += 1
      } catch (error) {
        // Sem recibo: o evento será tentado de novo na próxima passada.
        // O erro NÃO é engolido em silêncio: ele é contado, registrado no
        // resumo e entregue ao logger.
        summary.errors += 1
        summary.lastError = error instanceof Error ? error.message : String(error)
        try {
          this.deps.onError?.(error, { eventId: event?.id })
        } catch {
          // Um logger quebrado não pode derrubar o poller.
        }
      }
    }

    return summary
  }
}
