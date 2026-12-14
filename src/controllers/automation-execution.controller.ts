import { FastifyRequest, FastifyReply } from 'fastify'
import { AutomationExecutionService } from '../services/automation-execution.service'
import { idParamSchema } from '../validators/common.validator'
import { executionHistoryQuerySchema } from '../validators/automation.validator'

const service = new AutomationExecutionService()

export const automationExecutionController = {
  async list(req: FastifyRequest, rep: FastifyReply) {
    const query = executionHistoryQuerySchema.parse(req.query)
    return rep.send(await service.list(req.userId, query))
  },

  async getById(req: FastifyRequest, rep: FastifyReply) {
    const { id } = idParamSchema.parse(req.params)
    return rep.send(await service.getById(req.userId, id))
  },

  async replay(req: FastifyRequest, rep: FastifyReply) {
    const { id } = idParamSchema.parse(req.params)
    return rep.send(await service.replay(req.userId, id))
  },
}
