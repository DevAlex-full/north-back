import { automationConfig } from '../../config/automation.config'

/**
 * Fase 7.1.7 — ticker do motor.
 *
 * O ticker é um ACELERADOR, não a fonte da verdade: o banco é o
 * coordenador (`nextRunAt`), o ticker apenas acelera a execução. Por isso
 * ele pode perder ciclos e ainda assim o resultado é correto — a próxima
 * passada pega o que ficou para trás.
 *
 * Garantias:
 * - nunca sobrepõe ciclos (o pool tem 1 conexão; ciclos concorrentes
 *   disputariam a mesma conexão e o claim atômico do banco);
 * - nunca propaga erro para o processo (uma falha no motor não derruba o
 *   servidor nem impede os próximos ciclos);
 * - para de forma limpa no encerramento do app.
 */
export interface TickerManager {
  tick(now?: Date): Promise<unknown>
}

export interface AutomationTickerDeps {
  manager: TickerManager
  intervalMs: number
  onError?: (error: unknown) => void
}

export class AutomationTicker {
  private timer: NodeJS.Timeout | null = null
  private enabled = true
  private inFlight = false

  constructor(private readonly deps: AutomationTickerDeps) {}

  /** Verdadeiro enquanto o intervalo estiver agendado. */
  get running(): boolean {
    return this.timer !== null
  }

  /** Inicia o ciclo periódico. Não dispara execução imediata. */
  start(): void {
    this.enabled = true
    if (this.timer) return
    this.timer = setInterval(() => {
      void this.runOnce()
    }, this.deps.intervalMs ?? automationConfig.tickerIntervalMs)
    // O timer não deve segurar o processo aberto sozinho.
    this.timer.unref?.()
  }

  /** Para o ciclo periódico e bloqueia execuções manuais subsequentes. */
  stop(): void {
    if (this.timer) {
      clearInterval(this.timer)
      this.timer = null
    }
    this.enabled = false
  }

  /**
   * Executa um ciclo. Chamadas concorrentes são ignoradas (não enfileiradas):
   * o ciclo seguinte do intervalo cobre o que ficou para trás.
   */
  async runOnce(): Promise<void> {
    if (!this.enabled) return
    if (this.inFlight) return
    this.inFlight = true
    try {
      await this.deps.manager.tick()
    } catch (error) {
      this.deps.onError?.(error)
    } finally {
      this.inFlight = false
    }
  }
}
