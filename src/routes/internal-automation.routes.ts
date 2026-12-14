import { timingSafeEqual } from 'node:crypto'
import { FastifyInstance, FastifyPluginOptions } from 'fastify'
import { getAutomationTickerSecret } from '../config/automation.config'
import { ExecutionManager } from '../services/automation/execution-manager'

/**
 * Fase 7.1.7 — endpoint interno do motor.
 *
 * Este endpoint NÃO é de usuário: é acionado pelo GitHub Actions (plano
 * gratuito), que não pode abrir sessão nem guardar JWT. A proteção é o
 * segredo interno (`AUTOMATION_TICKER_SECRET`), comparado em tempo
 * constante, com rate limit próprio.
 *
 * - sem segredo configurado → 503 (o endpoint fica desabilitado, o
 *   processo continua no ar);
 * - segredo ausente ou errado → 401;
 * - segredo correto → executa um ciclo do motor.
 *
 * O segredo nunca é registrado em log nem devolvido na resposta.
 */
export interface InternalAutomationRoutesOptions extends FastifyPluginOptions {
  manager?: { tick: (now?: Date) => Promise<unknown> }
}

function secretMatches(provided: string | undefined, expected: string): boolean {
  if (!provided) return false
  const a = Buffer.from(provided)
  const b = Buffer.from(expected)
  if (a.length !== b.length) return false
  return timingSafeEqual(a, b)
}

export async function internalAutomationRoutes(
  fastify: FastifyInstance,
  options: InternalAutomationRoutesOptions = {},
) {
  const manager = options.manager ?? new ExecutionManager()

  fastify.post(
    '/internal/automation/tick',
    {
      config: {
        rateLimit: {
          max: 10,
          timeWindow: '1 minute',
        },
      },
    },
    async (request, reply) => {
      const expected = getAutomationTickerSecret()
      if (!expected) {
        return reply.status(503).send({
          error: 'Ticker indisponível',
          message: 'O endpoint interno do motor está desabilitado (segredo não configurado).',
        })
      }

      const provided = request.headers['x-automation-secret']
      const headerValue = Array.isArray(provided) ? provided[0] : provided
      if (!secretMatches(headerValue, expected)) {
        return reply.status(401).send({
          error: 'Não autorizado',
          message: 'Credencial interna inválida.',
        })
      }

      try {
        const summary = await manager.tick()
        return reply.status(200).send({ ok: true, ...(summary as object) })
      } catch (error) {
        request.log.error({ err: error }, 'Falha ao executar ciclo do motor de automações')
        return reply.status(500).send({
          error: 'Erro interno do motor',
          message: 'Não foi possível executar o ciclo de automações.',
        })
      }
    },
  )
}
