import { DevicePushTokenRepository } from '../repositories/device-push-token.repository'

const repo = new DevicePushTokenRepository()

/** Registro idempotente e remoção segura do token do dispositivo autenticado. */
export class DevicePushTokenService {
  async register(userId: string, token: string, platform: string) {
    await repo.register(userId, token, platform)
    return { registered: true }
  }

  async deactivate(userId: string, token: string) {
    await repo.deactivate(userId, token)
  }
}
