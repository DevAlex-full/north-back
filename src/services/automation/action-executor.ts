import type { Prisma } from '@prisma/client'
import { AutomationExecutionRepository } from '../../repositories/automation-execution.repository'
import { DevicePushTokenRepository } from '../../repositories/device-push-token.repository'
import { sanitizeMetadata } from '../../utils/sanitize-metadata'
import { addDaysToDateStringSP, formatDateStringSP, parseDateOnlySP } from '../../utils/date-sp'
import { createExpoPushSender, type PushResult } from './push'

/**
 * Fase 7.1.4 — executor de ações.
 *
 * Contrato central: um efeito NÃO é repetido.
 *
 * - `effectKey = automationId:rootOccurrenceKey:actionId` é estável entre
 *   retry e replay (o replay cria outra execução, mas a chave do efeito é a
 *   mesma da ocorrência original).
 * - Efeitos locais (CREATE_TASK, ADD_ACTIVITY_LOG) são gravados na MESMA
 *   transação do registro de idempotência: ou os dois existem, ou nenhum.
 *   Se o processo cair depois do efeito e antes do SUCCESS, o replay
 *   encontra o efeito aplicado e NÃO repete a ação.
 * - Push é externo: `SENT` (ticket) não é entrega, e erro de rede vira
 *   AMBIGUOUS — nunca é reenviado automaticamente.
 */

export interface ExecutorExecution {
  id: string
  automationId: string
  userId: string
  rootOccurrenceKey: string
}

export interface ExecutorAction {
  id: string
  order: number
  type: string
  config: any
  isActive?: boolean
}

export interface ExecutorDeps {
  executionRepository: {
    applyLocalEffect(params: any): Promise<{ local: any; reused: boolean; effect?: any }>
    recordActionResult(data: any): Promise<any>
    beginPushEffect(params: any): Promise<{ effect: any; owned: boolean }>
    completePushEffect(
      effectKey: string,
      status: string,
      result?: any,
      errorMessage?: string | null,
    ): Promise<any>
  }
  pushSender: {
    send(userId: string, message: { title: string; body: string }): Promise<PushResult>
  }
  now: () => Date
}

export type ExecutorActionStatus = 'SUCCESS' | 'FAILED' | 'SKIPPED' | 'AMBIGUOUS'

export interface ExecutorActionResult {
  actionId: string
  type: string
  status: ExecutorActionStatus
  effectKey: string
  reused?: boolean
  error?: string
}

export function buildEffectKey(automationId: string, rootOccurrenceKey: string, actionId: string): string {
  return `${automationId}:${rootOccurrenceKey}:${actionId}`
}

function defaultDeps(): ExecutorDeps {
  const tokenRepository = new DevicePushTokenRepository()
  return {
    executionRepository: new AutomationExecutionRepository() as any,
    pushSender: createExpoPushSender(tokenRepository),
    now: () => new Date(),
  }
}

function errorMessage(error: unknown): string {
  if (error && typeof error === 'object' && 'message' in error) {
    return String((error as { message: unknown }).message).slice(0, 2000)
  }
  return 'Erro desconhecido'
}

export class ActionExecutor {
  constructor(private readonly deps: ExecutorDeps = defaultDeps()) {}

  /**
   * Executa as ações em ordem. Uma ação que falha NÃO impede as
   * seguintes: a execução termina como FAILED, mas cada ação registra seu
   * próprio resultado.
   */
  async execute(
    execution: ExecutorExecution,
    actions: ExecutorAction[],
    context: Record<string, unknown> = {},
  ): Promise<{ status: 'SUCCESS' | 'FAILED'; results: ExecutorActionResult[] }> {
    const results: ExecutorActionResult[] = []
    let failed = false

    for (const action of actions) {
      const effectKey = buildEffectKey(execution.automationId, execution.rootOccurrenceKey, action.id)

      if (action.isActive === false) {
        results.push({ actionId: action.id, type: action.type, status: 'SKIPPED', effectKey })
        continue
      }

      try {
        const result = await this.runAction(execution, action, effectKey)
        results.push(result)
        if (result.status === 'FAILED' || result.status === 'AMBIGUOUS') failed = true
      } catch (error) {
        failed = true
        results.push({
          actionId: action.id,
          type: action.type,
          status: 'FAILED',
          effectKey,
          error: errorMessage(error),
        })
      }
    }

    return { status: failed ? 'FAILED' : 'SUCCESS', results }
  }

  private async runAction(
    execution: ExecutorExecution,
    action: ExecutorAction,
    effectKey: string,
  ): Promise<ExecutorActionResult> {
    const config = action.config ?? {}
    const startedAt = this.deps.now()

    if (action.type === 'CREATE_TASK') {
      return this.runLocalEffect(execution, action, effectKey, startedAt, async (tx) => {
        const dueOffsetDays = typeof config.dueOffsetDays === 'number' ? config.dueOffsetDays : 0
        const date = parseDateOnlySP(addDaysToDateStringSP(formatDateStringSP(startedAt), dueOffsetDays))
        return tx.task.create({
          data: {
            userId: execution.userId,
            title: config.title,
            description: config.description ?? null,
            date,
            priority: typeof config.priority === 'number' ? config.priority : 2,
            status: 'PENDING',
          },
        })
      })
    }

    if (action.type === 'ADD_ACTIVITY_LOG') {
      return this.runLocalEffect(execution, action, effectKey, startedAt, async (tx) => {
        const metadata = config.metadata ? sanitizeMetadata(config.metadata) : undefined
        return tx.activityLog.create({
          data: {
            userId: execution.userId,
            type: config.type ?? 'NOTE',
            title: config.title,
            description: config.description ?? null,
            source: 'AUTO',
            occurredAt: startedAt,
            metadata:
              metadata === undefined || metadata === null
                ? undefined
                : (metadata as Prisma.InputJsonValue),
          },
        })
      })
    }

    if (action.type === 'SEND_PUSH') {
      return this.runPush(execution, action, effectKey, startedAt)
    }

    // Tipo desconhecido (não passa pelo validator): nada é executado.
    await this.deps.executionRepository.recordActionResult({
      executionId: execution.id,
      effectKey,
      actionId: action.id,
      order: action.order,
      type: action.type,
      status: 'SKIPPED',
      errorMessage: `Tipo de ação não suportado: ${action.type}`,
      startedAt,
      finishedAt: this.deps.now(),
    })
    return { actionId: action.id, type: action.type, status: 'SKIPPED', effectKey }
  }

  private async runLocalEffect(
    execution: ExecutorExecution,
    action: ExecutorAction,
    effectKey: string,
    startedAt: Date,
    localCreate: (tx: any) => Promise<any>,
  ): Promise<ExecutorActionResult> {
    const outcome = await this.deps.executionRepository.applyLocalEffect({
      effectKey,
      automationId: execution.automationId,
      actionId: action.id,
      userId: execution.userId,
      effectData: {
        effectKey,
        automationId: execution.automationId,
        actionId: action.id,
        userId: execution.userId,
        status: 'APPLIED',
      },
      localCreate,
    })

    if (outcome.reused) {
      await this.deps.executionRepository.recordActionResult({
        executionId: execution.id,
        effectKey,
        actionId: action.id,
        order: action.order,
        type: action.type,
        status: 'SKIPPED',
        result: { reused: true },
        startedAt,
        finishedAt: this.deps.now(),
      })
      return { actionId: action.id, type: action.type, status: 'SKIPPED', effectKey, reused: true }
    }

    await this.deps.executionRepository.recordActionResult({
      executionId: execution.id,
      effectKey,
      actionId: action.id,
      order: action.order,
      type: action.type,
      status: 'SUCCESS',
      result: outcome.local?.id ? { id: outcome.local.id } : undefined,
      startedAt,
      finishedAt: this.deps.now(),
    })
    return { actionId: action.id, type: action.type, status: 'SUCCESS', effectKey }
  }

  private async runPush(
    execution: ExecutorExecution,
    action: ExecutorAction,
    effectKey: string,
    startedAt: Date,
  ): Promise<ExecutorActionResult> {
    const begun = await this.deps.executionRepository.beginPushEffect({
      effectKey,
      automationId: execution.automationId,
      actionId: action.id,
      userId: execution.userId,
    })

    if (!begun.owned) {
      // Efeito já registrado: SENT/DELIVERED (já enviado), SENDING (outra
      // tentativa em curso) ou AMBIGUOUS (resultado desconhecido) — nada
      // é reenviado.
      const previous = begun.effect?.status
      const status: ExecutorActionStatus =
        previous === 'AMBIGUOUS' ? 'AMBIGUOUS' : previous === 'FAILED' ? 'FAILED' : 'SKIPPED'
      await this.deps.executionRepository.recordActionResult({
        executionId: execution.id,
        effectKey,
        actionId: action.id,
        order: action.order,
        type: action.type,
        status,
        result: { reused: true, previousStatus: previous ?? null },
        startedAt,
        finishedAt: this.deps.now(),
      })
      return { actionId: action.id, type: action.type, status, effectKey, reused: true }
    }

    let result: PushResult
    try {
      result = await this.deps.pushSender.send(execution.userId, {
        title: action.config?.title ?? 'North',
        body: action.config?.body ?? '',
      })
    } catch (error) {
      // Resultado desconhecido: marca AMBIGUOUS e NÃO reenvia.
      const message = errorMessage(error)
      await this.deps.executionRepository.completePushEffect(
        effectKey,
        'AMBIGUOUS',
        null,
        `Falha de rede ao enviar push: ${message}`,
      )
      await this.deps.executionRepository.recordActionResult({
        executionId: execution.id,
        effectKey,
        actionId: action.id,
        order: action.order,
        type: action.type,
        status: 'AMBIGUOUS',
        errorMessage: message,
        startedAt,
        finishedAt: this.deps.now(),
      })
      return { actionId: action.id, type: action.type, status: 'AMBIGUOUS', effectKey, error: message }
    }

    if (result.status === 'SENT') {
      await this.deps.executionRepository.completePushEffect(effectKey, 'SENT', {
        ticketId: result.ticketId ?? null,
      })
      await this.deps.executionRepository.recordActionResult({
        executionId: execution.id,
        effectKey,
        actionId: action.id,
        order: action.order,
        type: action.type,
        status: 'SUCCESS',
        result: { ticketId: result.ticketId ?? null, delivered: false },
        startedAt,
        finishedAt: this.deps.now(),
      })
      return { actionId: action.id, type: action.type, status: 'SUCCESS', effectKey }
    }

    if (result.status === 'AMBIGUOUS') {
      await this.deps.executionRepository.completePushEffect(
        effectKey,
        'AMBIGUOUS',
        null,
        'Resultado do envio push desconhecido — não reenviado.',
      )
      await this.deps.executionRepository.recordActionResult({
        executionId: execution.id,
        effectKey,
        actionId: action.id,
        order: action.order,
        type: action.type,
        status: 'AMBIGUOUS',
        startedAt,
        finishedAt: this.deps.now(),
      })
      return { actionId: action.id, type: action.type, status: 'AMBIGUOUS', effectKey }
    }

    if (result.status === 'DISABLED') {
      await this.deps.executionRepository.completePushEffect(
        effectKey,
        'SKIPPED',
        null,
        'Notificações push desativadas pelo usuário.',
      )
      await this.deps.executionRepository.recordActionResult({
        executionId: execution.id,
        effectKey,
        actionId: action.id,
        order: action.order,
        type: action.type,
        status: 'SKIPPED',
        startedAt,
        finishedAt: this.deps.now(),
      })
      return { actionId: action.id, type: action.type, status: 'SKIPPED', effectKey }
    }

    const error = result.status === 'FAILED' ? result.error : 'Nenhum dispositivo ativo para push'
    await this.deps.executionRepository.completePushEffect(effectKey, 'FAILED', null, error)
    await this.deps.executionRepository.recordActionResult({
      executionId: execution.id,
      effectKey,
      actionId: action.id,
      order: action.order,
      type: action.type,
      status: 'FAILED',
      errorMessage: error,
      startedAt,
      finishedAt: this.deps.now(),
    })
    return { actionId: action.id, type: action.type, status: 'FAILED', effectKey, error }
  }
}
