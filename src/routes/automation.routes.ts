import { FastifyInstance } from 'fastify'
import { automationController } from '../controllers/automation.controller'
import { devicePushTokenController } from '../controllers/device-push-token.controller'
import { authenticate } from '../middlewares/auth'

export async function automationRoutes(fastify: FastifyInstance) {
  // Todas as rotas exigem JWT; o userId autenticado é o único escopo aceito.
  fastify.addHook('preHandler', authenticate)
  fastify.get('/automations', automationController.list)
  fastify.get('/automations/:id', automationController.getById)
  fastify.post('/automations', automationController.create)
  fastify.put('/automations/:id', automationController.update)
  fastify.patch('/automations/:id/active', automationController.toggle)
  fastify.delete('/automations/:id', automationController.remove)
  // Token de push do dispositivo (Fase 7.1.8/7.1.11): o logout só desativa
  // o token que ainda pertence ao usuário autenticado.
  fastify.put('/devices/push-token', devicePushTokenController.register)
  fastify.delete('/devices/push-token', devicePushTokenController.deactivate)
}
