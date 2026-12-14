import { FastifyInstance, FastifyPluginOptions } from 'fastify'
import { automationConfig } from '../config/automation.config'
import { AutomationTicker, TickerManager } from '../services/automation/ticker'

/**
 * Fase 7.1.7 — plugin de lifecycle do ticker.
 *
 * O ticker roda dentro do processo web (acelerador) e é complementado pelo
 * GitHub Actions (plano gratuito), que chama o endpoint interno.
 *
 * Lifecycle:
 * - `onReady`: inicia o ticker e DISPARA um catch-up imediato (cobre o que
 *   ficou para trás enquanto o processo estava fora do ar). O catch-up NÃO
 *   é aguardado: se ele demorar (banco lento, chamada externa), o servidor
 *   ainda assim começa a escutar — o `listen()` nunca fica refém do motor;
 * - `onClose`: para o ticker (nenhum timer fica pendurado no shutdown).
 */
export interface AutomationTickerPluginOptions extends FastifyPluginOptions {
  manager?: TickerManager
  intervalMs?: number
  enabled?: boolean
}

declare module 'fastify' {
  interface FastifyInstance {
    automationTicker: AutomationTicker
  }
}

export async function automationTickerPlugin(
  fastify: FastifyInstance,
  options: AutomationTickerPluginOptions = {},
) {
  const ticker = new AutomationTicker({
    manager: options.manager ?? {
      tick: async () => {
        const { ExecutionManager } = await import('../services/automation/execution-manager')
        return new ExecutionManager().tick()
      },
    },
    intervalMs: options.intervalMs ?? automationConfig.tickerIntervalMs,
    onError: (error) => {
      fastify.log.error({ err: error }, 'Falha no ciclo do motor de automações')
    },
  })

  fastify.decorate('automationTicker', ticker)

  fastify.addHook('onReady', async () => {
    if (options.enabled === false) return
    ticker.start()
    // Catch-up no boot: o banco é o coordenador, o ticker é o acelerador.
    // Não é aguardado — um catch-up lento não pode impedir o `listen()`.
    // `runOnce` captura o erro e chama `onError`.
    void ticker.runOnce()
  })

  fastify.addHook('onClose', async () => {
    ticker.stop()
  })
}
