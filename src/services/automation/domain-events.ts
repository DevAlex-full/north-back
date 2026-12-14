import { IntegrationEventService } from '../integration-event.service'
import { DOMAIN_EVENT_INTEGRATION } from '../../types/integration-event.types'
import type { AutomationEvent } from '../../types/automation.types'

/**
 * Fase 7.1.9 — emissão de eventos de domínio.
 *
 * A fonte de eventos é o `IntegrationEvent` já existente (append-only):
 * quem conclui uma tarefa ou cria um lead registra um evento com
 * `integration = NORTH_APP` e `operation = <evento>`.
 *
 * É BEST-EFFORT por contrato: a emissão nunca derruba o fluxo de negócio.
 * Se o registro falhar, o evento se perde (e a automação correspondente
 * não dispara) — preferível a impedir o usuário de concluir uma tarefa.
 */
export interface DomainEventInput {
  userId: string
  event: AutomationEvent
  payload: Record<string, unknown>
}

export class DomainEventService {
  constructor(
    private readonly integrationEvents: { record(input: any): Promise<any> } = new IntegrationEventService(),
  ) {}

  async emit(input: DomainEventInput): Promise<{ id: string } | null> {
    try {
      return await this.integrationEvents.record({
        userId: input.userId,
        integration: DOMAIN_EVENT_INTEGRATION,
        operation: input.event,
        status: 'SUCCESS',
        // Metadata passa pelo sanitizador compartilhado dentro do service:
        // nenhum segredo presente no payload chega ao banco.
        metadata: { event: input.event, ...input.payload },
      })
    } catch {
      return null
    }
  }
}
