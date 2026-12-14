import { AutomationExecutionRepository } from '../repositories/automation-execution.repository'
import { ExecutionManager } from './automation/execution-manager'

const repo = new AutomationExecutionRepository()
const manager = new ExecutionManager()

const NOT_FOUND = { statusCode: 404, message: 'Execução não encontrada' }

/**
 * Fase 7.1.10 — histórico, detalhe e replay.
 *
 * Toda operação recebe o `userId` autenticado e o repassa ao repository:
 * não existe caminho em que uma execução seja lida ou reexecutada sem o
 * dono. Objeto de outro usuário é indistinguível de inexistente (404).
 */
export class AutomationExecutionService {
  async list(
    userId: string,
    query: { automationId?: string; status?: string; page: number; limit: number },
  ) {
    const { page, limit, automationId, status } = query
    const items = await repo.findManyForUser(userId, {
      automationId,
      status,
      skip: (page - 1) * limit,
      take: limit,
    })
    const total = await repo.countForUser(userId, { automationId, status })
    return { items, total, page, limit }
  }

  async getById(userId: string, id: string) {
    const execution = await repo.findByIdForUser(id, userId)
    if (!execution) throw NOT_FOUND
    return execution
  }

  /**
   * Replay seguro: o manager cria uma NOVA execução com o snapshot
   * original e a MESMA `rootOccurrenceKey`, então as ações cujo efeito
   * já foi aplicado não são repetidas.
   */
  async replay(userId: string, id: string) {
    return manager.replay(id, userId)
  }
}
