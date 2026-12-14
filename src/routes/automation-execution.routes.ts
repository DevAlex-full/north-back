import { FastifyInstance } from 'fastify'
import { automationExecutionController } from '../controllers/automation-execution.controller'
import { authenticate } from '../middlewares/auth'

/**
 * Fase 7.1.10 — histórico, detalhe e replay.
 *
 * Prefixo próprio (`/automation-executions`) para não colidir com
 * `/automations/:id` do CRUD. Todas as rotas exigem JWT.
 */
export async function automationExecutionRoutes(fastify: FastifyInstance) {
  fastify.addHook('preHandler', authenticate)
  fastify.get('/automation-executions', automationExecutionController.list)
  fastify.get('/automation-executions/:id', automationExecutionController.getById)
  fastify.post('/automation-executions/:id/replay', automationExecutionController.replay)
}
