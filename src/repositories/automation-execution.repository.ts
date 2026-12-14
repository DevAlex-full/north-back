import { Prisma, PrismaClient } from '@prisma/client'
import { prisma } from '../lib/prisma'
import { formatDateStringSP, getDayRangeSP } from '../utils/date-sp'

const executionInclude = {
  actions: { orderBy: { order: 'asc' } },
  automation: { select: { id: true, name: true, userId: true, timezone: true } },
} satisfies Prisma.AutomationExecutionInclude

function isUniqueViolation(error: any): boolean {
  return error?.code === 'P2002'
}

/**
 * Fase 7.1 — execução, claim atômico, cota e idempotência por ação.
 *
 * Regras estruturais:
 * - `claim` só vencе quando o UPDATE condicional afeta exatamente uma linha —
 *   dois tickers concorrentes nunca executam a mesma ocorrência.
 * - `createWithQuota` serializa por usuário (advisory lock) e conta o dia
 *   civil em America/Sao_Paulo, então a cota não é burlada por concorrência.
 * - Efeitos locais (tarefa/atividade) são gravados na MESMA transação do
 *   registro de idempotência da ação: uma queda depois do efeito e antes do
 *   SUCCESS não pode deixar o efeito "sem registro".
 */
export class AutomationExecutionRepository {
  constructor(private readonly db: PrismaClient = prisma) {}

  /**
   * Anexa a cada ação o status REAL do efeito (SENDING/SENT/DELIVERED/
   * FAILED/AMBIGUOUS). A ação da execução é registrada como SUCCESS quando a
   * Expo ACEITA o push — status esse que vive na tabela de efeitos. Sem esta
   * junção, a tela de detalhe não tem como distinguir "entregue" de
   * "aceito pela Expo".
   */
  private async fetchPushStatuses(effectKeys: string[]): Promise<Map<string, string>> {
    const statusByKey = new Map<string, string>()
    if (effectKeys.length === 0) return statusByKey

    const model = (this.db as any).automationActionEffect
    if (!model?.findMany) return statusByKey

    const effects = await model.findMany({
      where: { effectKey: { in: effectKeys } },
      select: { effectKey: true, status: true },
    })
    for (const effect of effects ?? []) {
      statusByKey.set(effect.effectKey, effect.status)
    }
    return statusByKey
  }

  private applyPushStatus(actions: any[], statusByKey: Map<string, string>) {
    for (const action of actions) {
      action.pushStatus = action?.effectKey ? statusByKey.get(action.effectKey) ?? null : null
    }
  }

  private async attachPushStatus<T>(execution: T): Promise<T> {
    // `T` sem restrição preserva o tipo completo do Prisma (inclusive null):
    // quem chama continua vendo `actions` como campo obrigatório.
    if (!execution) return execution
    const actions: any[] = (execution as any).actions ?? []
    const effectKeys = actions.map((action: any) => action?.effectKey).filter(Boolean)
    if (effectKeys.length === 0) return execution

    const statusByKey = await this.fetchPushStatuses(effectKeys)
    this.applyPushStatus(actions, statusByKey)
    return execution
  }

  async findById(id: string) {
    const execution = await this.db.automationExecution.findUnique({
      where: { id },
      include: executionInclude,
    })
    return this.attachPushStatus(execution)
  }

  async findByIdForUser(id: string, userId: string) {
    const execution = await this.db.automationExecution.findFirst({
      where: { id, userId },
      include: executionInclude,
    })
    return this.attachPushStatus(execution)
  }

  async findManyForUser(
    userId: string,
    filters: { automationId?: string; status?: string; skip: number; take: number },
  ) {
    const { skip, take, ...where } = filters
    const executions = await this.db.automationExecution.findMany({
      where: { userId, ...where },
      include: executionInclude,
      orderBy: { createdAt: 'desc' },
      skip,
      take,
    })
    // UMA consulta de efeitos para toda a página (o pool tem uma conexão):
    // as ações de todas as execuções da lista são resolvidas juntas.
    const effectKeys: string[] = []
    for (const execution of executions ?? []) {
      for (const action of (execution as any).actions ?? []) {
        if (action?.effectKey) effectKeys.push(action.effectKey)
      }
    }
    const statusByKey = await this.fetchPushStatuses(effectKeys)
    for (const execution of executions ?? []) {
      this.applyPushStatus((execution as any).actions ?? [], statusByKey)
    }
    return executions
  }

  async countForUser(userId: string, filters: { automationId?: string; status?: string }) {
    return this.db.automationExecution.count({ where: { userId, ...filters } })
  }

  async findDue(now: Date, take: number) {
    return this.db.automationExecution.findMany({
      where: {
        status: 'PENDING',
        OR: [{ nextAttemptAt: null }, { nextAttemptAt: { lte: now } }],
      },
      orderBy: { scheduledFor: 'asc' },
      take,
    })
  }

  /**
   * Claim atômico: só a transação que conseguir mudar `PENDING` → `RUNNING`
   * executa a ocorrência. O `attempt` é incrementado no mesmo UPDATE, de modo
   * que duas competing claims nunca acontecem.
   */
  async claim(id: string, now: Date): Promise<boolean> {
    const result = await this.db.automationExecution.updateMany({
      where: { id, status: 'PENDING' },
      data: {
        status: 'RUNNING',
        startedAt: now,
        nextAttemptAt: null,
        attempt: { increment: 1 },
      },
    })
    return result.count === 1
  }

  /**
   * Cria a execução respeitando a cota diária do usuário. O lock advisory por
   * usuário serializa a contagem — duas requisições simultâneas não podem
   * ultrapassar o limite. Retorna `null` quando a ocorrência já existe
   * (constraint única), o que torna a criação idempotente.
   */
  async createWithQuota(data: any, maxPerDay: number, now: Date) {
    try {
      return await this.db.$transaction(async (tx) => {
        await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${'automation-user:' + data.userId}))`
        const { start, end } = getDayRangeSP(formatDateStringSP(now))
        const used = await tx.automationExecution.count({
          where: { userId: data.userId, createdAt: { gte: start, lt: end } },
        })
        if (used >= maxPerDay) {
          throw { statusCode: 429, message: `Limite de ${maxPerDay} execuções por dia atingido` }
        }
        return tx.automationExecution.create({ data })
      })
    } catch (error) {
      if (isUniqueViolation(error)) return null
      throw error
    }
  }

  /**
   * Avança o agendamento e cria a execução na MESMA transação: ou os dois
   * acontecem, ou nenhum — uma queda entre os dois não perde nem duplica a
   * ocorrência.
   *
   * Quando a cota diária do usuário já está esgotada, a ocorrência é
   * DESCARTADA e o agendamento MESMO ASSIM avança (`nextRunAt`), para que o
   * schedule não fique permanentemente vencido. O descarte é devolvido como
   * `{ quotaExceeded: true }` — nunca como erro 429: um 429 aqui abortaria
   * o lote inteiro do ticker e impediria os demais usuários de executar.
   */
  async createForSchedule(params: {
    scheduleId: string
    expectedNextRunAt: Date
    nextRunAt: Date
    execution: any
    maxPerDay: number
    now: Date
  }): Promise<any> {
    try {
      return await this.db.$transaction(async (tx) => {
        await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${'automation-user:' + params.execution.userId}))`
        const moved = await tx.automationSchedule.updateMany({
          where: {
            id: params.scheduleId,
            isActive: true,
            nextRunAt: params.expectedNextRunAt,
          },
          data: { nextRunAt: params.nextRunAt, lastRunAt: params.expectedNextRunAt },
        })
        if (moved.count !== 1) return null

        const { start, end } = getDayRangeSP(formatDateStringSP(params.now))
        const used = await tx.automationExecution.count({
          where: { userId: params.execution.userId, createdAt: { gte: start, lt: end } },
        })
        if (used >= params.maxPerDay) {
          return { quotaExceeded: true }
        }
        return tx.automationExecution.create({ data: params.execution })
      })
    } catch (error) {
      if (isUniqueViolation(error)) return null
      throw error
    }
  }

  /**
   * Fencing: o desfecho só é gravado se a execução AINDA estiver RUNNING na
   * tentativa que este processo reivindicou. Sem essa revalidação, um
   * processo lento que termina depois da recuperação de órfão sobrescreve
   * o estado definido pela recuperação (e pode reverter um FAILED para
   * SUCCESS, ou um PENDING para SUCCESS).
   */
  async complete(id: string, status: string, data: any = {}, expectedAttempt?: number) {
    const where: Prisma.AutomationExecutionWhereInput = { id, status: 'RUNNING' }
    if (expectedAttempt !== undefined) where.attempt = expectedAttempt
    return this.db.automationExecution.updateMany({
      where,
      data: { status, ...data },
    })
  }

  async scheduleRetry(
    id: string,
    nextAttemptAt: Date,
    errorCode: string,
    errorMessage: string,
    expectedAttempt?: number,
  ) {
    const where: Prisma.AutomationExecutionWhereInput = { id, status: 'RUNNING' }
    if (expectedAttempt !== undefined) where.attempt = expectedAttempt
    return this.db.automationExecution.updateMany({
      where,
      data: {
        status: 'PENDING',
        nextAttemptAt,
        startedAt: null,
        errorCode,
        errorMessage: errorMessage.slice(0, 2000),
      },
    })
  }

  /**
   * Recupera execuções órfãs (RUNNING cujo processo morreu). Nenhuma
   * automação pode ficar presa em RUNNING: ou volta para PENDING (retry),
   * ou é encerrada como FAILED.
   */
  async recoverOrphans(cutoff: Date, now: Date, take: number) {
    const orphans = await this.db.automationExecution.findMany({
      where: { status: 'RUNNING', startedAt: { lt: cutoff } },
      orderBy: { startedAt: 'asc' },
      take,
    })

    let recovered = 0
    for (const orphan of orphans) {
      if (orphan.attempt < orphan.maxAttempts) {
        const result = await this.db.automationExecution.updateMany({
          where: { id: orphan.id, status: 'RUNNING' },
          data: {
            status: 'PENDING',
            nextAttemptAt: now,
            startedAt: null,
            errorCode: 'ORPHAN_RECOVERED',
            errorMessage: 'Execução interrompida por reinicialização; retomada automaticamente.',
          },
        })
        recovered += result.count
      } else {
        const result = await this.db.automationExecution.updateMany({
          where: { id: orphan.id, status: 'RUNNING' },
          data: {
            status: 'FAILED',
            finishedAt: now,
            errorCode: 'ORPHAN_EXHAUSTED',
            errorMessage: 'Execução interrompida por reinicialização e sem tentativas restantes.',
          },
        })
        recovered += result.count
      }
    }
    return recovered
  }

  async recordActionResult(data: {
    executionId: string
    effectKey: string
    actionId?: string | null
    order: number
    type: string
    status: string
    result?: Prisma.InputJsonValue
    errorMessage?: string | null
    startedAt?: Date | null
    finishedAt?: Date | null
  }) {
    const payload = {
      order: data.order,
      type: data.type,
      status: data.status,
      actionId: data.actionId ?? null,
      result: data.result,
      errorMessage: data.errorMessage ? data.errorMessage.slice(0, 2000) : null,
      startedAt: data.startedAt ?? null,
      finishedAt: data.finishedAt ?? null,
    }
    return this.db.automationExecutionAction.upsert({
      where: { executionId_effectKey: { executionId: data.executionId, effectKey: data.effectKey } },
      create: {
        executionId: data.executionId,
        effectKey: data.effectKey,
        order: data.order,
        type: data.type,
        status: data.status,
        actionId: data.actionId ?? null,
        result: data.result,
        errorMessage: payload.errorMessage,
        startedAt: payload.startedAt,
        finishedAt: payload.finishedAt,
      },
      update: payload,
    })
  }

  async findEffect(effectKey: string) {
    return this.db.automationActionEffect.findUnique({ where: { effectKey } })
  }

  /**
   * Efeito local + registro de idempotência na MESMA transação. Se a transação
   * falhar, nenhum dos dois existe; se ela confirmar, ambos existem. Não há
   * janela em que o efeito happened e o registro não.
   */
  async applyLocalEffect(params: {
    effectKey: string
    automationId: string
    actionId?: string | null
    userId: string
    effectData: any
    localCreate: (tx: Prisma.TransactionClient) => Promise<any>
  }) {
    try {
      const result = await this.db.$transaction(async (tx) => {
        await tx.automationActionEffect.create({ data: params.effectData })
        const local = await params.localCreate(tx)
        return { local, reused: false }
      })
      return result
    } catch (error) {
      if (isUniqueViolation(error)) {
        const effect = await this.db.automationActionEffect.findUnique({ where: { effectKey: params.effectKey } })
        if (effect) return { local: null, reused: true, effect }
      }
      throw error
    }
  }

  async beginPushEffect(params: {
    effectKey: string
    automationId: string
    actionId?: string | null
    userId: string
  }) {
    try {
      const effect = await this.db.automationActionEffect.create({
        data: {
          effectKey: params.effectKey,
          automationId: params.automationId,
          actionId: params.actionId ?? null,
          userId: params.userId,
          status: 'SENDING',
        },
      })
      return { effect, owned: true }
    } catch (error) {
      if (!isUniqueViolation(error)) throw error
      const existing = await this.db.automationActionEffect.findUnique({ where: { effectKey: params.effectKey } })
      if (!existing) throw error
      if (existing.status === 'FAILED') {
        const reclaimed = await this.db.automationActionEffect.updateMany({
          where: { effectKey: params.effectKey, status: 'FAILED' },
          data: { status: 'SENDING', errorMessage: null },
        })
        if (reclaimed.count === 1) return { effect: { ...existing, status: 'SENDING' }, owned: true }
      }
      return { effect: existing, owned: false }
    }
  }

  async completePushEffect(
    effectKey: string,
    status: string,
    result?: Prisma.InputJsonValue,
    errorMessage?: string | null,
  ) {
    return this.db.automationActionEffect.update({
      where: { effectKey },
      data: {
        status,
        result,
        errorMessage: errorMessage ? errorMessage.slice(0, 2000) : null,
      },
    })
  }

  async findEffectsByStatus(status: string, take: number) {
    return this.db.automationActionEffect.findMany({
      where: { status },
      orderBy: { updatedAt: 'asc' },
      take,
    })
  }

  async markAmbiguousPushEffects(cutoff: Date) {
    return this.db.automationActionEffect.updateMany({
      where: { status: 'SENDING', updatedAt: { lt: cutoff } },
      data: {
        status: 'AMBIGUOUS',
        errorMessage: 'Envio push iniciado há tempo demais; resultado desconhecido — não reenviado.',
      },
    })
  }

  async deleteExpired(cutoff: Date, take: number) {
    // Somente histórico terminal expira. PENDING (inclusive retry agendado) e
    // RUNNING ainda precisam de processamento, independentemente da idade.
    const terminalStatuses = ['SUCCESS', 'FAILED', 'SKIPPED', 'CANCELLED']
    const executions = await this.db.automationExecution.findMany({
      where: { createdAt: { lt: cutoff }, status: { in: terminalStatuses } },
      select: { id: true },
      orderBy: { createdAt: 'asc' },
      take,
    })
    if (executions.length === 0) return 0

    const executionIds = executions.map((execution) => execution.id)
    const candidateActions = await this.db.automationExecutionAction.findMany({
      where: { executionId: { in: executionIds } },
      select: { effectKey: true },
    })
    const candidateEffectKeys = [...new Set(candidateActions.map((action) => action.effectKey))]

    // As ações do histórico expirado são removidas em cascata. O status é
    // revalidado no DELETE para não apagar uma linha que tenha mudado desde
    // a seleção.
    let removed = (await this.db.automationExecution.deleteMany({
      where: { id: { in: executionIds }, status: { in: terminalStatuses } },
    })).count

    if (candidateEffectKeys.length > 0) {
      // O efeito NÃO tem FK para a execução de propósito: sua chave atravessa
      // replays. Só pode expirar quando nenhuma execução restante (inclusive
      // um replay recente) ainda referencia essa chave; apagá-la antes disso
      // permitiria repetir uma ação que já foi aplicada.
      const referencedActions = await this.db.automationExecutionAction.findMany({
        where: { effectKey: { in: candidateEffectKeys } },
        select: { effectKey: true },
      })
      const referencedKeys = new Set(referencedActions.map((action) => action.effectKey))
      const removableKeys = candidateEffectKeys.filter((key) => !referencedKeys.has(key))
      if (removableKeys.length > 0) {
        removed += (await this.db.automationActionEffect.deleteMany({
          where: { effectKey: { in: removableKeys } },
        })).count
      }
    }
    return removed
  }
}
