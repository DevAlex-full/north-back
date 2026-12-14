import { TaskRepository } from '../repositories/task.repository'
import { ScheduleRepository } from '../repositories/schedule.repository'
import { CreateTaskInput, UpdateTaskInput } from '../validators/task.validator'
import { getDayOfWeekSP, parseDateOnlySP } from '../utils/date-sp'
import { DomainEventService } from './automation/domain-events'

const repo = new TaskRepository()
const scheduleRepo = new ScheduleRepository()
const domainEvents = new DomainEventService()

export class TaskService {
  /**
   * Garante que as tarefas do dia existam, gerando-as a partir dos
   * ScheduleBlocks (rotina semanal) cadastrados para o dia da semana
   * correspondente à data informada. Não duplica: cada bloco só gera
   * uma tarefa por data (controlado via scheduleBlockId).
   *
   * Correção funcional — `dateStr` é sempre uma data civil "YYYY-MM-DD"
   * em America/Sao_Paulo (nunca um `Date` já resolvido no fuso do
   * servidor); tanto o dia da semana quanto a busca por tarefas já
   * existentes usam a mesma data civil, para nunca duplicar nem "pular"
   * o dia por causa de fuso horário.
   */
  async ensureTasksForDate(userId: string, dateStr: string) {
    const dayOfWeek = getDayOfWeekSP(dateStr)

    const blocks = await scheduleRepo.findBlocks(userId, dayOfWeek)
    // `undefined` = as tarefas do dia NÃO foram lidas aqui (não há blocos
    // de rotina para este dia da semana), então quem precisar da lista
    // ainda deve buscá-la. Não se pode devolver `[]`: podem existir
    // tarefas manuais do dia, sem scheduleBlockId.
    if (blocks.length === 0) return undefined

    const existing = await repo.findMany(userId, { date: dateStr })
    const existingBlockIds = new Set(
      existing.filter((t) => t.scheduleBlockId).map((t) => t.scheduleBlockId as string)
    )

    const toCreate = blocks.filter((b) => !existingBlockIds.has(b.id))
    // Otimização de desempenho — devolve as tarefas já lidas acima para o
    // chamador não repetir exatamente a mesma query (o Dashboard fazia
    // `findMany(userId, {date})` duas vezes por requisição). Nenhuma query
    // a mais: quem ignorava o retorno continua com o mesmo custo de antes.
    if (toCreate.length === 0) return existing

    const day = parseDateOnlySP(dateStr)
    // Um único insert em lote: o laço anterior fazia uma query por bloco,
    // mantendo a única conexão do pool ocupada por N round trips.
    await repo.createMany(
      toCreate.map((block) => ({
        userId,
        scheduleBlockId: block.id,
        title: block.title,
        description: block.description || undefined,
        date: day,
        status: 'PENDING',
        priority: 2,
        isRecurring: true,
      }))
    )

    // Só no dia em que a rotina gera tarefas novas (uma vez por dia civil):
    // relê para devolver a lista completa, incluindo os registros criados.
    return repo.findMany(userId, { date: dateStr })
  }

  async getTasks(userId: string, date?: string, status?: string) {
    if (date) {
      await this.ensureTasksForDate(userId, date)
    }
    const filters: { date?: string; status?: string } = {}
    if (date) filters.date = date
    if (status) filters.status = status
    return repo.findMany(userId, filters)
  }

  async getTask(userId: string, id: string) {
    const task = await repo.findById(id, userId)
    if (!task) throw { statusCode: 404, message: 'Tarefa não encontrada' }
    return task
  }

  async createTask(userId: string, data: CreateTaskInput) {
    return repo.create({ ...data, userId, date: parseDateOnlySP(data.date) })
  }

  /**
   * Correção funcional — sincroniza `completedAt` com o `status`
   * explicitamente enviado: DONE preenche (preservando o timestamp já
   * existente, se houver — idempotência), qualquer outro status
   * (PENDING/IN_PROGRESS/SKIPPED) zera `completedAt`. Sem `status` no
   * payload, `completedAt` não é tocado a menos que venha explícito.
   */
  async updateTask(userId: string, id: string, data: UpdateTaskInput) {
    const existing = await this.getTask(userId, id)
    const payload: Record<string, unknown> = { ...data }
    if (data.date) payload.date = parseDateOnlySP(data.date)

    if (data.status !== undefined) {
      if (data.status === 'DONE') {
        payload.completedAt = data.completedAt ? new Date(data.completedAt) : existing.completedAt ?? new Date()
      } else {
        payload.completedAt = null
      }
    } else if (data.completedAt) {
      payload.completedAt = new Date(data.completedAt)
    }

    const updated = await repo.update(id, userId, payload)

    // Fase 7.1.9 — evento de domínio: só na TRANSIÇÃO para DONE (re-salvar
    // uma tarefa já concluída não emite de novo). Best-effort: uma falha
    // na emissão nunca impede a conclusão da tarefa.
    if (data.status === 'DONE' && existing.status !== 'DONE') {
      try {
        await domainEvents.emit({
          userId,
          event: 'TASK_COMPLETED',
          payload: {
            taskId: updated?.id ?? id,
            title: updated?.title ?? existing.title ?? null,
            completedAt: updated?.completedAt ?? payload.completedAt ?? null,
          },
        })
      } catch {
        // best-effort
      }
    }

    return updated
  }

  async deleteTask(userId: string, id: string) {
    await this.getTask(userId, id)
    return repo.delete(id, userId)
  }

  async getDayProgress(userId: string, date: string) {
    await this.ensureTasksForDate(userId, date)
    return repo.countByDate(userId, date)
  }
}