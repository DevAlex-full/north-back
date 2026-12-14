import { AutomationRepository } from '../repositories/automation.repository'
import { automationConfig } from '../config/automation.config'
import { computeSchedules } from './automation/schedule'

const repo = new AutomationRepository()

const NOT_FOUND = { statusCode: 404, message: 'Automação não encontrada' }

/**
 * Fase 7.1.2 — CRUD de automações.
 *
 * Toda operação recebe o `userId` autenticado e o repassa ao repository:
 * não existe caminho em que o id da automação seja consultado sem o dono.
 * Agendamentos são recalculados a cada escrita (a definição inteira é
 * substituída no PUT), sempre em tempo civil de America/Sao_Paulo.
 */
export class AutomationService {
  async list(userId: string, query: { page: number; limit: number }) {
    const { page, limit } = query
    const items = await repo.findMany(userId, { skip: (page - 1) * limit, take: limit })
    const total = await repo.count(userId)
    return { items, total, page, limit }
  }

  async getById(userId: string, id: string) {
    const automation = await repo.findById(id, userId)
    if (!automation) throw NOT_FOUND
    return automation
  }

  async create(userId: string, data: any) {
    const schedules = computeSchedules(data.triggers, new Date())
    return repo.createWithDefinition(userId, data, schedules, automationConfig.maxActiveAutomations)
  }

  async update(userId: string, id: string, data: any) {
    const schedules = computeSchedules(data.triggers, new Date())
    const updated = await repo.updateWithDefinition(id, userId, data, schedules, automationConfig.maxActiveAutomations)
    if (!updated) throw NOT_FOUND
    return updated
  }

  async toggle(userId: string, id: string, isActive: boolean) {
    const automation = await repo.setActive(id, userId, isActive, automationConfig.maxActiveAutomations)
    if (!automation) throw NOT_FOUND
    return automation
  }

  async remove(userId: string, id: string) {
    const removed = await repo.delete(id, userId)
    if (!removed) throw NOT_FOUND
  }
}
