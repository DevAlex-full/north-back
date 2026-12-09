import { prisma } from '../lib/prisma'
import { TaskRepository } from '../repositories/task.repository'
import { FinancialRepository, summarizeTransactions } from '../repositories/financial.repository'
import { TaskService } from './task.service'
import { FinancialService } from './financial.service'
import { getTodayDateStringSP, getDayRangeSP, getCurrentHourSP } from '../utils/date-sp'

const taskRepo = new TaskRepository()
const finRepo = new FinancialRepository()
const taskService = new TaskService()
const financialService = new FinancialService()

export class DashboardService {
  /**
   * Correção funcional — "hoje" é sempre o dia civil em America/Sao_Paulo
   * (`getTodayDateStringSP`), nunca `new Date()` interpretado no fuso do
   * servidor (Render roda em UTC; à noite no Brasil o servidor já pode
   * estar no dia seguinte). Usa exatamente a mesma data civil que a
   * Agenda usa para "hoje" (`utils/date.ts:getTodayString()` no
   * frontend), garantindo os mesmos IDs e statuses nas duas telas.
   *
   * A Meta Indrive vem de `financialService.reconcileDailyGoalFromTransactions`
   * (fonte única de verdade: FinancialTransaction), nunca de um
   * `DailyGoal` lido cru — evita a divergência entre Dashboard e
   * Financeiro descrita no problema 1.
   */
  async getDashboard(userId: string) {
    const todayStr = getTodayDateStringSP()
    const { start: todayStart, end: todayEnd } = getDayRangeSP(todayStr)

    // Garante que as tarefas de hoje existam (geradas a partir da rotina
    // semanal). Otimização: quando o ensure já leu as tarefas do dia,
    // reaproveitamos essa lista em vez de repetir a mesma query; quando
    // não há blocos de rotina para hoje, ele devolve `undefined` e a
    // leitura continua sendo feita aqui (tarefas manuais incluídas).
    const ensuredTasks = await taskService.ensureTasksForDate(userId, todayStr)

    // Correção P2024 — o pool tem `connection_limit=1` (configuração
    // preservada), então `Promise.all` não paraleliza nada no banco: as
    // quatro operações apenas disputam a única conexão, dobram o tempo de
    // espera das demais requisições e estouram o `pool_timeout`. As
    // leituras são sequenciais, uma conexão ocupada por vez.
    const tasks = ensuredTasks ?? (await taskRepo.findMany(userId, { date: todayStr }))

    // Otimização — UMA única leitura das transações do dia alimenta tanto
    // o resumo financeiro (mesma fórmula de `FinancialRepository.getSummary`)
    // quanto a reconciliação da Meta Indrive, que antes carregava as
    // mesmas linhas uma segunda vez dentro de outra chamada.
    const todayTransactions = await finRepo.findTransactionsInRange(userId, todayStart, todayEnd)
    const todaySummary = summarizeTransactions(todayTransactions)
    const dailyGoal = await financialService.reconcileDailyGoalFromTransactions(
      userId,
      todayStr,
      undefined,
      todayTransactions
    )
    // Só o nome é usado na saudação: `include: { settings: true }`
    // carregava um registro inteiro de configurações que nunca era lido.
    const user = await prisma.user.findUnique({ where: { id: userId }, select: { name: true } })

    // O progresso sai das tarefas já carregadas acima: `countByDate`
    // repetiria duas consultas sobre exatamente o mesmo conjunto
    // (mesmo usuário, mesmo dia civil), ocupando a conexão à toa.
    const total = tasks.length
    const done = tasks.filter((task) => task.status === 'DONE').length
    const progress = total > 0 ? Math.round((done / total) * 100) : 0

    const targetAmount = dailyGoal.targetAmount
    const earned = dailyGoal.earnedAmount
    const expenses = dailyGoal.expenseAmount
    const netProfit = earned - expenses
    const remaining = Math.max(0, targetAmount - netProfit)

    // Saudação: hora atual em São Paulo, não a hora local do servidor.
    const hourSP = getCurrentHourSP()
    let greeting = 'Bom dia'
    if (hourSP >= 12 && hourSP < 18) greeting = 'Boa tarde'
    else if (hourSP >= 18) greeting = 'Boa noite'

    return {
      greeting: `${greeting}, ${user?.name ?? 'Alex'}`,
      date: todayStr,
      progress,
      tasks,
      financial: {
        earned,
        expenses,
        gas: expenses, // alias legado temporário — ver dashboard.tsx, remover quando o app publicado consumir `expenses`
        netProfit,
        target: targetAmount,
        remaining,
        ...todaySummary,
        status: dailyGoal.status,
      },
    }
  }
}