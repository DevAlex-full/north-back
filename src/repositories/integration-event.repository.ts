import { Prisma, PrismaClient } from '@prisma/client'
import { prisma } from '../lib/prisma'
import {
  DOMAIN_EVENT_DISPATCHED_OPERATION,
  DOMAIN_EVENT_INTEGRATION,
} from '../types/integration-event.types'

/**
 * Fase 6.2.2 — Repository da fundação de eventos de integração.
 *
 * `IntegrationEvent` continua append-only: não existe update nem delete.
 * A Fase 7.1.9 acrescenta apenas LEITURAS e o recibo de despacho (outra
 * linha append-only), sem alterar o contrato original de `create`/`findById`.
 */
export class IntegrationEventRepository {
  constructor(private readonly db: PrismaClient = prisma) {}

  async create(data: any) {
    return this.db.integrationEvent.create({ data })
  }

  async findById(id: string) {
    return this.db.integrationEvent.findUnique({ where: { id } })
  }

  /**
   * Fase 7.1.9 — eventos de domínio ainda não despachados pelo poller.
   *
   * Anti-join com o recibo (`AUTOMATION_DISPATCHED`, `correlationId = id`),
   * ordenado do mais antigo para o mais novo. É uma consulta fixa e
   * parametrizada do servidor — nada aqui vem do usuário.
   */
  async findUndispatched(operations: string[], take: number) {
    if (operations.length === 0) return []
    return this.db.$queryRaw<any[]>`
      SELECT e.*
      FROM integration_events e
      WHERE e.integration = ${DOMAIN_EVENT_INTEGRATION}
        AND e.operation IN (${Prisma.join(operations)})
        AND NOT EXISTS (
          SELECT 1
          FROM integration_events m
          WHERE m.integration = ${DOMAIN_EVENT_INTEGRATION}
            AND m.operation = ${DOMAIN_EVENT_DISPATCHED_OPERATION}
            AND m."correlationId" = e.id
        )
      ORDER BY e."createdAt" ASC
      LIMIT ${take}
    `
  }

  /**
   * Recibo de despacho: marca o evento como já lido pelo poller. É uma
   * nova linha append-only (nunca um update no evento original).
   */
  async markDispatched(eventId: string, now: Date) {
    return this.db.integrationEvent.create({
      data: {
        integration: DOMAIN_EVENT_INTEGRATION,
        operation: DOMAIN_EVENT_DISPATCHED_OPERATION,
        status: 'SUCCESS',
        correlationId: eventId,
        idempotencyKey: `automation-dispatched:${eventId}`,
        attemptNumber: 1,
        metadata: { dispatchedAt: now.toISOString() },
      },
    })
  }
}
