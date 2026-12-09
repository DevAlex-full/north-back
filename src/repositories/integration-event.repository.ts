import { prisma } from '../lib/prisma'

/**
 * Fase 6.2.2 — Repository da fundação de eventos de integração.
 *
 * Deliberadamente expõe APENAS `create` e `findById`: `IntegrationEvent` é
 * append-only, então não existe método de update ou delete aqui.
 */
export class IntegrationEventRepository {
  async create(data: any) {
    return prisma.integrationEvent.create({ data })
  }

  async findById(id: string) {
    return prisma.integrationEvent.findUnique({ where: { id } })
  }
}
