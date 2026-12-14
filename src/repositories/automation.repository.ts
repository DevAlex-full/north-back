import { Prisma, PrismaClient } from '@prisma/client'
import { prisma } from '../lib/prisma'

const automationInclude = {
  triggers: { orderBy: { createdAt: 'asc' } },
  conditions: { orderBy: { order: 'asc' } },
  actions: { orderBy: { order: 'asc' } },
  schedules: true,
} satisfies Prisma.AutomationInclude

/**
 * Fase 7.1 — acesso a automações sempre ancorado no dono. O lock advisory por
 * usuário serializa apenas as escritas que consomem a cota de automações
 * ativas; ele termina junto com a transação curta.
 */
export class AutomationRepository {
  constructor(private readonly db: PrismaClient = prisma) {}

  async findMany(userId: string, pagination: { skip: number; take: number }) {
    return this.db.automation.findMany({
      where: { userId },
      include: automationInclude,
      orderBy: { updatedAt: 'desc' },
      ...pagination,
    })
  }

  async count(userId: string) {
    return this.db.automation.count({ where: { userId } })
  }

  async findById(id: string, userId: string) {
    return this.db.automation.findFirst({ where: { id, userId }, include: automationInclude })
  }

  async findDueSchedules(now: Date, take: number) {
    return this.db.automationSchedule.findMany({
      where: {
        isActive: true,
        nextRunAt: { lte: now },
        automation: { isActive: true },
      },
      include: {
        automation: { include: { conditions: true, actions: true, triggers: true } },
      },
      orderBy: { nextRunAt: 'asc' },
      take,
    })
  }

  /**
   * Fase 7.1.9 — automações ativas do usuário com gatilho EVENT. O filtro
   * pelo tipo exato do evento (`config.event`) é feito no poller: o
   * catálogo é fechado e o volume por usuário é limitado pela cota.
   */
  async findActiveEventAutomations(userId: string) {
    return this.db.automation.findMany({
      where: {
        userId,
        isActive: true,
        triggers: { some: { type: 'EVENT', isActive: true } },
      },
      include: automationInclude,
    })
  }

  private async writeDefinition(
    tx: Prisma.TransactionClient,
    userId: string,
    data: any,
    schedules: any[],
    existingId?: string,
  ) {
    const definition = {
      name: data.name,
      description: data.description ?? null,
      isActive: data.isActive ?? true,
      timezone: data.timezone ?? 'America/Sao_Paulo',
      conditions: {
        // Sem `order` explícito, a posição no array define a ordem — assim
        // qualquer cliente (inclusive o app) mantém a sequência enviada.
        create: (data.conditions ?? []).map((condition: any, index: number) => ({
          order: condition.order ?? index,
          type: condition.type,
          config: condition.config,
          negate: condition.negate ?? false,
        })),
      },
      actions: {
        create: data.actions.map((action: any, index: number) => ({
          order: action.order ?? index,
          type: action.type,
          config: action.config,
          isActive: action.isActive ?? true,
        })),
      },
    }
    const automation = existingId
      ? await tx.automation.update({ where: { id: existingId }, data: definition })
      : await tx.automation.create({ data: { ...definition, userId } })

    // Os gatilhos são criados um a um, na ordem do payload, e o id de cada
    // um é capturado na hora. Um `include: { triggers: true }` NÃO tem ordem
    // garantida (e todos os gatilhos compartilham o mesmo `createdAt` dentro
    // da transação), então indexar o array devolvido pelo Prisma poderia
    // vincular o agendamento ao gatilho errado. Aqui o vínculo é por
    // construção: posição N do payload → id criado na iteração N.
    const triggerIds: string[] = []
    for (const trigger of data.triggers ?? []) {
      const created = await tx.automationTrigger.create({
        data: {
          automationId: automation.id,
          type: trigger.type,
          config: trigger.config,
          isActive: trigger.isActive ?? true,
        },
      })
      triggerIds.push(created.id)
    }

    for (const schedule of schedules) {
      const triggerId = triggerIds[schedule.triggerIndex]
      if (!triggerId) throw { statusCode: 400, message: 'Gatilho do agendamento não encontrado' }
      await tx.automationSchedule.create({
        data: {
          automationId: automation.id,
          triggerId,
          kind: schedule.kind,
          config: schedule.config,
          timezone: schedule.timezone,
          nextRunAt: schedule.nextRunAt,
          isActive: true,
        },
      })
    }

    return tx.automation.findUniqueOrThrow({ where: { id: automation.id }, include: automationInclude })
  }

  async createWithDefinition(userId: string, data: any, schedules: any[], maxActive: number) {
    return this.db.$transaction(async (tx) => {
      await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${'automation-user:' + userId}))`
      if (data.isActive !== false) {
        const active = await tx.automation.count({ where: { userId, isActive: true } })
        if (active >= maxActive) {
          throw { statusCode: 429, message: `Limite de ${maxActive} automações ativas atingido` }
        }
      }
      return this.writeDefinition(tx, userId, data, schedules)
    })
  }

  async updateWithDefinition(id: string, userId: string, data: any, schedules: any[], maxActive: number) {
    return this.db.$transaction(async (tx) => {
      await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${'automation-user:' + userId}))`
      const existing = await tx.automation.findFirst({ where: { id, userId } })
      if (!existing) return null
      if (data.isActive !== false && !existing.isActive) {
        const active = await tx.automation.count({ where: { userId, isActive: true, id: { not: id } } })
        if (active >= maxActive) {
          throw { statusCode: 429, message: `Limite de ${maxActive} automações ativas atingido` }
        }
      }

      await tx.automationSchedule.deleteMany({ where: { automationId: id } })
      await tx.automationTrigger.deleteMany({ where: { automationId: id } })
      await tx.automationCondition.deleteMany({ where: { automationId: id } })
      await tx.automationAction.deleteMany({ where: { automationId: id } })
      return this.writeDefinition(tx, userId, data, schedules, id)
    })
  }

  async setActive(id: string, userId: string, isActive: boolean, maxActive: number) {
    return this.db.$transaction(async (tx) => {
      await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${'automation-user:' + userId}))`
      const existing = await tx.automation.findFirst({ where: { id, userId } })
      if (!existing) return null
      if (isActive && !existing.isActive) {
        const active = await tx.automation.count({ where: { userId, isActive: true, id: { not: id } } })
        if (active >= maxActive) {
          throw { statusCode: 429, message: `Limite de ${maxActive} automações ativas atingido` }
        }
      }
      await tx.automation.update({ where: { id }, data: { isActive } })
      await tx.automationSchedule.updateMany({ where: { automationId: id }, data: { isActive } })
      return tx.automation.findUniqueOrThrow({ where: { id }, include: automationInclude })
    })
  }

  async delete(id: string, userId: string) {
    const result = await this.db.automation.deleteMany({ where: { id, userId } })
    return result.count === 1
  }
}
