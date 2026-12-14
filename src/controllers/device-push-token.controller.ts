import { FastifyRequest, FastifyReply } from 'fastify'
import { DevicePushTokenService } from '../services/device-push-token.service'
import { devicePushTokenSchema } from '../validators/automation.validator'

const service = new DevicePushTokenService()

export const devicePushTokenController = {
  async register(req: FastifyRequest, rep: FastifyReply) {
    const { token, platform } = devicePushTokenSchema.parse(req.body)
    return rep.send(await service.register(req.userId, token, platform))
  },

  async deactivate(req: FastifyRequest, rep: FastifyReply) {
    const { token } = devicePushTokenSchema.parse(req.body)
    await service.deactivate(req.userId, token)
    return rep.status(204).send()
  },
}
