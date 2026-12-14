import { FastifyRequest, FastifyReply } from 'fastify'
import { AutomationService } from '../services/automation.service'
import { idParamSchema } from '../validators/common.validator'
import {
  createAutomationSchema,
  updateAutomationSchema,
  toggleAutomationSchema,
  automationQuerySchema,
} from '../validators/automation.validator'

const service = new AutomationService()

export const automationController = {
  async list(req: FastifyRequest, rep: FastifyReply) {
    const query = automationQuerySchema.parse(req.query)
    return rep.send(await service.list(req.userId, query))
  },

  async getById(req: FastifyRequest, rep: FastifyReply) {
    const { id } = idParamSchema.parse(req.params)
    return rep.send(await service.getById(req.userId, id))
  },

  async create(req: FastifyRequest, rep: FastifyReply) {
    const data = createAutomationSchema.parse(req.body)
    return rep.status(201).send(await service.create(req.userId, data))
  },

  async update(req: FastifyRequest, rep: FastifyReply) {
    const { id } = idParamSchema.parse(req.params)
    const data = updateAutomationSchema.parse(req.body)
    return rep.send(await service.update(req.userId, id, data))
  },

  async toggle(req: FastifyRequest, rep: FastifyReply) {
    const { id } = idParamSchema.parse(req.params)
    const { isActive } = toggleAutomationSchema.parse(req.body)
    return rep.send(await service.toggle(req.userId, id, isActive))
  },

  async remove(req: FastifyRequest, rep: FastifyReply) {
    const { id } = idParamSchema.parse(req.params)
    await service.remove(req.userId, id)
    return rep.status(204).send()
  },
}
