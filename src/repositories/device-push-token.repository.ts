import { PrismaClient } from '@prisma/client'
import { prisma } from '../lib/prisma'

/**
 * Fase 7.1 — tokens de push nunca são logados. O token é a chave única do
 * dispositivo; o logout só desativa o token se ele ainda pertencer ao usuário
 * autenticado (evita desativar o dispositivo após reatribuição a outra conta).
 */
export class DevicePushTokenRepository {
  constructor(private readonly db: PrismaClient = prisma) {}

  async register(userId: string, token: string, platform: string) {
    return this.db.devicePushToken.upsert({
      where: { token },
      create: { userId, token, platform, isActive: true, lastSeenAt: new Date() },
      update: { userId, platform, isActive: true, lastSeenAt: new Date() },
    })
  }

  async deactivate(userId: string, token: string) {
    return this.db.devicePushToken.updateMany({
      where: { token, userId },
      data: { isActive: false },
    })
  }

  async findActiveForUser(userId: string) {
    return this.db.devicePushToken.findMany({ where: { userId, isActive: true } })
  }

  async deactivateInvalidTokens(tokens: string[]) {
    if (tokens.length === 0) return { count: 0 }
    return this.db.devicePushToken.updateMany({
      where: { token: { in: tokens }, isActive: true },
      data: { isActive: false },
    })
  }

  async areNotificationsEnabled(userId: string) {
    const settings = await this.db.notificationSetting.findUnique({ where: { userId } })
    return settings?.enabled ?? true
  }
}
