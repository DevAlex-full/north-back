import { randomUUID } from 'node:crypto'
import { AutomationRepository } from '../../repositories/automation.repository'
import { AutomationExecutionRepository } from '../../repositories/automation-execution.repository'
import { IntegrationEventRepository } from '../../repositories/integration-event.repository'
import { automationConfig } from '../../config/automation.config'
import { evaluateConditions } from './condition-evaluator'
import { computeNextRunAt } from './schedule'
import { ActionExecutor } from './action-executor'
import { AutomationEventPoller } from './event-poller'
import { createPushReceiptService } from './push'
import { buildDefinitionSnapshot } from './definition-snapshot'

export { buildDefinitionSnapshot } from './definition-snapshot'

/**
 * Fase 7.1.6 — Execution Manager.
 *
 * Responsabilidades:
 * - transformar agendamentos vencidos em execuções (avançando `nextRunAt` na
 *   MESMA transação da criação — ou os dois acontecem, ou nenhum);
 * - reivindicar execuções de forma ATÔMICA (dois tickers concorrentes nunca
 *   executam a mesma ocorrência);
 * - avaliar condições sobre o snapshot imutável da ocorrência;
 * - reexecutar apenas o que ainda falta, com retry/backoff e órfãos
 *   recuperados (nenhuma automação fica presa em RUNNING);
 * - replay: nova execução com o MESMO `rootOccurrenceKey` (efeitos já
 *   aplicados não se repetem) e o snapshot ORIGINAL (não o da automação
 *   editada depois).
 */

export interface ExecutionManagerDeps {
  now: () => Date
  maxPerDay: number
  batchSize: number
  retryBaseDelayMs: number
  orphanTimeoutMs: number
  /** Fase 7.1 revisão integrada — manutenção de push e retenção. */
  pushAmbiguousTimeoutMs?: number
  retentionDays?: number
  automationRepository: {
    findDueSchedules(now: Date, take: number): Promise<any[]>
  }
  executionRepository: {
    findDue(now: Date, take: number): Promise<any[]>
    claim(id: string, now: Date): Promise<boolean>
    complete(id: string, status: string, data?: any, expectedAttempt?: number): Promise<any>
    scheduleRetry(
      id: string,
      nextAttemptAt: Date,
      errorCode: string,
      errorMessage: string,
      expectedAttempt?: number,
    ): Promise<any>
    createForSchedule(params: any): Promise<any>
    createWithQuota(data: any, maxPerDay: number, now: Date): Promise<any>
    findByIdForUser(id: string, userId: string): Promise<any>
    recoverOrphans(cutoff: Date, now: Date, take: number): Promise<number>
    /** Manutenção (opcional nos fakes de teste). */
    markAmbiguousPushEffects?(cutoff: Date): Promise<{ count: number }>
    deleteExpired?(cutoff: Date, take: number): Promise<number>
  }
  /** Sincronização de receipts da Expo (opcional nos fakes de teste). */
  pushReceipts?: {
    syncReceipts(limit?: number): Promise<number>
  }
  executor: {
    execute(
      execution: { id: string; automationId: string; userId: string; rootOccurrenceKey: string },
      actions: any[],
      context: Record<string, unknown>,
    ): Promise<{ status: 'SUCCESS' | 'FAILED'; results: any[] }>
  }
  /** Fase 7.1.9 — poller de eventos de domínio (opcional nos testes). */
  eventPoller?: {
    poll(now: Date): Promise<{
      dispatched: number
      created: number
      duplicates: number
      errors: number
      lastError?: string | null
    }>
  }
}

function defaultDeps(): ExecutionManagerDeps {
  const executionRepository = new AutomationExecutionRepository()
  const automationRepository = new AutomationRepository()
  return {
    now: () => new Date(),
    maxPerDay: automationConfig.maxExecutionsPerDay,
    batchSize: automationConfig.tickerBatchSize,
    retryBaseDelayMs: automationConfig.retryBaseDelayMs,
    orphanTimeoutMs: automationConfig.orphanTimeoutMs,
    pushAmbiguousTimeoutMs: automationConfig.pushAmbiguousTimeoutMs,
    retentionDays: automationConfig.retentionDays,
    automationRepository: automationRepository as any,
    executionRepository: executionRepository as any,
    executor: new ActionExecutor() as any,
    pushReceipts: createPushReceiptService(executionRepository as any),
    eventPoller: new AutomationEventPoller({
      now: () => new Date(),
      batchSize: automationConfig.eventBatchSize,
      maxPerDay: automationConfig.maxExecutionsPerDay,
      eventRepository: new IntegrationEventRepository() as any,
      automationRepository: automationRepository as any,
      executionRepository: executionRepository as any,
    } as any),
  }
}

export class ExecutionManager {
  constructor(private readonly deps: ExecutionManagerDeps = defaultDeps()) {}

  /**
   * Uma passada do motor: recupera órfãos, cria execuções dos agendamentos
   * vencidos e processa as execuções pendentes. Roda sem `Promise.all` —
   * o pool tem uma conexão.
   */
  async tick(now: Date = this.deps.now()) {
    const summary = {
      recovered: 0,
      created: 0,
      executed: 0,
      skipped: 0,
      failed: 0,
      eventsDispatched: 0,
      eventsCreated: 0,
      eventsDuplicates: 0,
      eventsErrors: 0,
      eventsLastError: null as string | null,
      quotaSkipped: 0,
      pushAmbiguous: 0,
      receiptsSynced: 0,
      expiredRemoved: 0,
      errors: 0,
    }

    const batchSize = this.deps.batchSize ?? automationConfig.tickerBatchSize
    const orphanTimeout = this.deps.orphanTimeoutMs ?? automationConfig.orphanTimeoutMs

    summary.recovered = await this.deps.executionRepository.recoverOrphans(
      new Date(now.getTime() - orphanTimeout),
      now,
      batchSize,
    )

    // Eventos de domínio viram execuções PENDING antes dos agendamentos:
    // a mesma passada já os processa no `findDue` mais abaixo.
    if (this.deps.eventPoller) {
      const events = await this.deps.eventPoller.poll(now)
      summary.eventsDispatched = events.dispatched
      summary.eventsCreated = events.created
      // Observabilidade do poller: erros de evento não podem desaparecer —
      // aparecem no resumo do tick, junto com a última mensagem de erro.
      summary.eventsDuplicates = events.duplicates ?? 0
      summary.eventsErrors = events.errors ?? 0
      summary.eventsLastError = events.lastError ?? null
    }

    // Cada agendamento é ISOLADO: uma falha (cota, dado inválido, erro de
    // banco) não pode abortar o lote nem impedir os retries dos demais
    // usuários — antes, um 429 de cota no primeiro schedule vencia todo o
    // ciclo e o `nextRunAt` nem sequer avançava.
    const schedules = await this.deps.automationRepository.findDueSchedules(now, batchSize)
    for (const schedule of schedules) {
      try {
        const created = await this.createExecutionForSchedule(schedule, now)
        if (!created) continue
        // Cota diária esgotada: o schedule JÁ avançou, a ocorrência é
        // descartada (não há execução para reivindicar).
        if (created.quotaExceeded) {
          summary.quotaSkipped += 1
          continue
        }
        summary.created += 1
        await this.runExecution(created, now)
      } catch {
        summary.errors += 1
      }
    }

    const due = await this.deps.executionRepository.findDue(now, batchSize)
    for (const execution of due) {
      try {
        const outcome = await this.runExecution(execution, now)
        if (outcome === 'SUCCESS') summary.executed += 1
        else if (outcome === 'SKIPPED') summary.skipped += 1
        else if (outcome === 'FAILED') summary.failed += 1
      } catch {
        summary.errors += 1
      }
    }

    // Manutenção: sem ela, SENT nunca vira DELIVERED/FAILED, SENDING nunca
    // vira AMBIGUOUS e o histórico cresce sem retenção. Cada etapa é
    // independente — uma falha não impede as demais nem derruba o ciclo.
    await this.runMaintenance(now, batchSize, summary)

    return summary
  }

  private async runMaintenance(now: Date, batchSize: number, summary: any) {
    const ambiguousTimeout = this.deps.pushAmbiguousTimeoutMs ?? automationConfig.pushAmbiguousTimeoutMs
    const retentionDays = this.deps.retentionDays ?? automationConfig.retentionDays

    try {
      const result = await this.deps.executionRepository.markAmbiguousPushEffects?.(
        new Date(now.getTime() - ambiguousTimeout),
      )
      summary.pushAmbiguous = result?.count ?? 0
    } catch {
      summary.errors += 1
    }

    try {
      summary.receiptsSynced = (await this.deps.pushReceipts?.syncReceipts(batchSize)) ?? 0
    } catch {
      summary.errors += 1
    }

    try {
      summary.expiredRemoved =
        (await this.deps.executionRepository.deleteExpired?.(
          new Date(now.getTime() - retentionDays * 86_400_000),
          batchSize,
        )) ?? 0
    } catch {
      summary.errors += 1
    }
  }

  /**
   * Cria a execução de um agendamento vencido e avança o próximo disparo na
   * mesma transação (repository). A ocorrência é única por
   * `automationId + occurrenceKey`.
   */
  async createExecutionForSchedule(schedule: any, now: Date = this.deps.now()) {
    const occurrenceKey = `sched:${schedule.id}:${schedule.nextRunAt.toISOString()}`
    const nextRunAt =
      computeNextRunAt(schedule.config, now, schedule.timezone ?? 'America/Sao_Paulo') ??
      new Date(schedule.nextRunAt.getTime() + 86_400_000)

    const definitionSnapshot = buildDefinitionSnapshot(schedule.automation)
    const context = {
      trigger: { type: schedule.kind, config: schedule.config },
      scheduledFor: schedule.nextRunAt.toISOString(),
    }

    return this.deps.executionRepository.createForSchedule({
      scheduleId: schedule.id,
      expectedNextRunAt: schedule.nextRunAt,
      nextRunAt,
      maxPerDay: this.deps.maxPerDay,
      now,
      execution: {
        automationId: schedule.automationId ?? schedule.automation?.id,
        userId: schedule.automation.userId,
        triggerId: schedule.triggerId ?? null,
        status: 'PENDING',
        occurrenceKey,
        rootOccurrenceKey: occurrenceKey,
        definitionSnapshot,
        context,
        scheduledFor: schedule.nextRunAt,
        maxAttempts: 3,
        correlationId: randomUUID(),
      },
    })
  }

  /**
   * Executa uma ocorrência: reivindica (claim atômico), avalia as condições
   * sobre o snapshot e executa as ações. Devolve o desfecho.
   */
  async runExecution(
    execution: any,
    now: Date = this.deps.now(),
  ): Promise<'SUCCESS' | 'FAILED' | 'SKIPPED' | 'NOT_CLAIMED'> {
    const claimed = await this.deps.executionRepository.claim(execution.id, now)
    if (!claimed) return 'NOT_CLAIMED'

    // Token de fencing: o `claim` incrementa `attempt` no banco, então a
    // tentativa que ESTA execução detém é a seguinte à lida. Gravar o
    // desfecho só é aceito se a linha ainda estiver RUNNING NESSA tentativa
    // — uma execução recuperada como órfã (e depois reivindicada de novo)
    // não pode ser sobrescrita por um finish tardio.
    const expectedAttempt = (execution.attempt ?? 0) + 1

    const snapshot = execution.definitionSnapshot ?? {}
    const context = (execution.context ?? {}) as Record<string, unknown>
    const conditions = snapshot.conditions ?? []

    if (!evaluateConditions(conditions, context, now)) {
      await this.deps.executionRepository.complete(
        execution.id,
        'SKIPPED',
        {
          finishedAt: now,
          durationMs: 0,
        },
        expectedAttempt,
      )
      return 'SKIPPED'
    }

    try {
      const result = await this.deps.executor.execute(
        {
          id: execution.id,
          automationId: execution.automationId,
          userId: execution.userId,
          rootOccurrenceKey: execution.rootOccurrenceKey,
        },
        snapshot.actions ?? [],
        context,
      )

      if (result.status === 'SUCCESS') {
        await this.deps.executionRepository.complete(
          execution.id,
          'SUCCESS',
          {
            finishedAt: this.deps.now(),
          },
          expectedAttempt,
        )
        return 'SUCCESS'
      }

      return this.scheduleFailure(execution, now, 'AÇÃO_FAILED', 'Uma ou mais ações falharam.')
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error)
      return this.scheduleFailure(execution, now, 'EXECUTION_ERROR', message.slice(0, 2000))
    }
  }

  /**
   * Falha: ainda há tentativa? agenda retry com backoff exponencial.
   * Sem tentativas restantes: encerra como FAILED (nada fica preso em
   * RUNNING).
   */
  private async scheduleFailure(
    execution: any,
    now: Date,
    errorCode: string,
    errorMessage: string,
  ): Promise<'FAILED'> {
    // Mesmo token de fencing do caminho de sucesso: retry e encerramento
    // também só valem para a tentativa que este processo reivindicou.
    const attempt = (execution.attempt ?? 0) + 1
    const maxAttempts = execution.maxAttempts ?? 3

    if (attempt < maxAttempts) {
      // Fallback: sem base válida o retry seria agendado com data inválida.
      const baseDelay = this.deps.retryBaseDelayMs ?? automationConfig.retryBaseDelayMs
      const delay = baseDelay * Math.pow(2, Math.max(0, attempt - 1))
      await this.deps.executionRepository.scheduleRetry(
        execution.id,
        new Date(now.getTime() + delay),
        errorCode,
        errorMessage,
        attempt,
      )
      return 'FAILED'
    }

    await this.deps.executionRepository.complete(
      execution.id,
      'FAILED',
      {
        finishedAt: this.deps.now(),
        errorCode,
        errorMessage: errorMessage.slice(0, 2000),
      },
      attempt,
    )
    return 'FAILED'
  }

  /**
   * Replay seguro e isolado: cria uma NOVA execução com o snapshot original
   * e a MESMA `rootOccurrenceKey` — de modo que as ações já aplicadas
   * (registro de efeito existente) não sejam repetidas.
   */
  async replay(executionId: string, userId: string, now: Date = this.deps.now()) {
    const original = await this.deps.executionRepository.findByIdForUser(executionId, userId)
    if (!original) throw { statusCode: 404, message: 'Execução não encontrada' }

    const created = await this.deps.executionRepository.createWithQuota(
      {
        automationId: original.automationId,
        userId,
        triggerId: original.triggerId ?? null,
        status: 'PENDING',
        // UUID, não timestamp: dois replays no mesmo milissegundo (clique
        // duplo, retry do cliente) geram ocorrências distintas em vez de
        // colidir na constraint única e voltar 409 sem motivo.
        occurrenceKey: `replay:${original.rootOccurrenceKey}:${randomUUID()}`,
        rootOccurrenceKey: original.rootOccurrenceKey,
        definitionSnapshot: original.definitionSnapshot,
        context: original.context ?? {},
        scheduledFor: now,
        maxAttempts: 3,
        correlationId: randomUUID(),
      },
      this.deps.maxPerDay,
      now,
    )

    if (!created) {
      throw { statusCode: 409, message: 'Replay não pôde ser criado (ocorrência duplicada ou cota)' }
    }

    await this.runExecution(created, now)
    return created
  }
}
