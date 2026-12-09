import { test } from 'node:test'
import assert from 'node:assert/strict'
import { prisma } from '../../lib/prisma'
import { DashboardService } from '../dashboard.service'
import { ProjectService } from '../project.service'
import { TaskService } from '../task.service'
import { TaskRepository } from '../../repositories/task.repository'
import { ScheduleRepository } from '../../repositories/schedule.repository'
import { FinancialRepository } from '../../repositories/financial.repository'
import { ProjectRepository } from '../../repositories/project.repository'
import { FinancialService } from '../financial.service'

/**
 * Correção P2024 — com `connection_limit=1` (configuração preservada), o
 * backend NÃO pode disparar operações Prisma concorrentes dentro de uma
 * mesma requisição: elas disputam a única conexão, ocupam o pool por mais
 * tempo e estouram o `pool_timeout` (10s) nas requisições seguintes.
 *
 * Estes testes não acessam banco: interceptam os repositories com o mock
 * nativo do `node:test` e medem a concorrência real das chamadas, além de
 * garantir que o contrato das respostas permanece idêntico.
 */

type AsyncFn<T> = () => Promise<T>

/** Envolve uma operação simulando latência de rede e registra o pico de concorrência. */
function createConcurrencyTracker() {
  const state = { active: 0, max: 0 }
  return {
    state,
    track<T>(fn: AsyncFn<T>): AsyncFn<T> {
      return async () => {
        state.active++
        state.max = Math.max(state.max, state.active)
        await new Promise((resolve) => setTimeout(resolve, 10))
        try {
          return await fn()
        } finally {
          state.active--
        }
      }
    },
  }
}

/**
 * Os delegates do Prisma expõem os métodos via getters, então
 * `t.mock.method` não consegue interceptá-los ("must be a method"). O stub
 * abaixo sombreia a propriedade e restaura o descriptor original ao final.
 */
function stubDelegateMethod(t: any, target: any, method: string, fn: any) {
  const own = Object.getOwnPropertyDescriptor(target, method)
  Object.defineProperty(target, method, { value: fn, configurable: true, writable: true })
  t.after(() => {
    if (own) Object.defineProperty(target, method, own)
    else delete target[method]
  })
}

const TODAY_TASKS = [
  { id: 't1', status: 'DONE', title: 'A' },
  { id: 't2', status: 'PENDING', title: 'B' },
  { id: 't3', status: 'PENDING', title: 'C' },
  { id: 't4', status: 'SKIPPED', title: 'D' },
]

/**
 * Transações do dia usadas pelos mocks: a soma delas (500/120/380) é
 * exatamente o resumo que os testes de contrato sempre esperaram — prova
 * de que derivar o resumo das linhas já carregadas não muda o resultado.
 */
const TODAY_TRANSACTIONS = [
  { id: 'x1', type: 'INCOME', amount: 300 },
  { id: 'x2', type: 'INCOME', amount: 200 },
  { id: 'x3', type: 'EXPENSE', amount: 120 },
]

function mockDashboardDependencies(
  t: any,
  tracker = createConcurrencyTracker(),
  options: { ensuredTasks?: any[] } = {}
) {
  const countCalls: any[] = []
  const taskFindManyCalls: any[] = []
  const transactionRangeCalls: any[] = []
  const summaryCalls: any[] = []
  const reconcileCalls: any[] = []

  t.mock.method(
    TaskService.prototype,
    'ensureTasksForDate',
    tracker.track(async () => options.ensuredTasks)
  )
  t.mock.method(TaskRepository.prototype, 'findMany', async (...args: any[]) => {
    taskFindManyCalls.push(args)
    return tracker.track(async () => TODAY_TASKS)()
  })
  // O resumo do dia deve sair das MESMAS linhas usadas pela reconciliação,
  // então qualquer chamada a estes dois métodos é registrada:
  // `getSummary` não pode ser chamado e `findTransactionsInRange` só uma vez.
  t.mock.method(FinancialRepository.prototype, 'getSummary', async (...args: any[]) => {
    summaryCalls.push(args)
    return { income: 9999, expense: 9999, profit: 0 }
  })
  t.mock.method(FinancialRepository.prototype, 'findTransactionsInRange', async (...args: any[]) => {
    transactionRangeCalls.push(args)
    return tracker.track(async () => TODAY_TRANSACTIONS)()
  })
  t.mock.method(
    FinancialService.prototype,
    'reconcileDailyGoalFromTransactions',
    async (...args: any[]) => {
      reconcileCalls.push(args)
      return tracker.track(async () => ({
        targetAmount: 200,
        earnedAmount: 300,
        expenseAmount: 50,
        status: 'REACHED',
      }))()
    }
  )
  stubDelegateMethod(
    t,
    prisma.user,
    'findUnique',
    tracker.track(async () => ({ name: 'Alex' }))
  )
  // Retorna valores propositalmente diferentes dos derivados de TODAY_TASKS:
  // se o service continuar consultando o banco para o progresso, o teste falha.
  t.mock.method(TaskRepository.prototype, 'countByDate', async (...args: any[]) => {
    countCalls.push(args)
    return { total: 99, done: 99 }
  })

  return { tracker, countCalls, taskFindManyCalls, transactionRangeCalls, summaryCalls, reconcileCalls }
}

test('getDashboard não executa operações Prisma concorrentes com pool de 1 conexão', async (t) => {
  const { tracker } = mockDashboardDependencies(t)
  const service = new DashboardService()

  await service.getDashboard('user-1')

  assert.equal(tracker.state.max, 1, `pico de concorrência foi ${tracker.state.max}`)
})

test('getDashboard deriva o progresso das tarefas já carregadas, sem countByDate', async (t) => {
  const { countCalls } = mockDashboardDependencies(t)
  const service = new DashboardService()

  const result = await service.getDashboard('user-1')

  assert.equal(result.progress, 25)
  assert.equal(countCalls.length, 0, 'countByDate não deveria ser chamado')
})

test('getDashboard preserva o contrato da resposta', async (t) => {
  mockDashboardDependencies(t)
  const service = new DashboardService()

  const result = await service.getDashboard('user-1')

  assert.match(result.greeting, /, Alex$/)
  assert.match(result.date, /^\d{4}-\d{2}-\d{2}$/)
  assert.deepEqual(result.tasks, TODAY_TASKS)
  assert.equal(result.financial.earned, 300)
  assert.equal(result.financial.expenses, 50)
  assert.equal(result.financial.gas, 50)
  assert.equal(result.financial.netProfit, 250)
  assert.equal(result.financial.target, 200)
  assert.equal(result.financial.remaining, 0)
  assert.equal(result.financial.income, 500)
  assert.equal(result.financial.expense, 120)
  assert.equal(result.financial.profit, 380)
  assert.equal(result.financial.status, 'REACHED')
})

test('getDashboard lê as transações do dia uma única vez para resumo e Meta Indrive', async (t) => {
  const { transactionRangeCalls, summaryCalls, reconcileCalls } = mockDashboardDependencies(t)
  const service = new DashboardService()

  const result = await service.getDashboard('user-1')

  assert.equal(transactionRangeCalls.length, 1, 'transações do dia devem ser lidas uma única vez')
  assert.equal(summaryCalls.length, 0, 'getSummary não deve repetir a leitura das mesmas linhas')
  assert.equal(reconcileCalls.length, 1)
  // A reconciliação recebe as linhas já carregadas (4º argumento), em vez
  // de buscar o mesmo intervalo de novo no repositório.
  assert.equal(reconcileCalls[0][3], TODAY_TRANSACTIONS)
  // Escopo por usuário preservado na consulta que alimenta os dois cálculos.
  assert.equal(transactionRangeCalls[0][0], 'user-1')
  assert.equal(result.financial.income, 500)
  assert.equal(result.financial.expense, 120)
  assert.equal(result.financial.profit, 380)
})

test('getDashboard reaproveita as tarefas já lidas pelo ensureTasksForDate', async (t) => {
  const { taskFindManyCalls } = mockDashboardDependencies(t, undefined, { ensuredTasks: TODAY_TASKS })
  const service = new DashboardService()

  const result = await service.getDashboard('user-1')

  assert.equal(taskFindManyCalls.length, 0, 'não deve repetir findMany para o mesmo dia')
  assert.deepEqual(result.tasks, TODAY_TASKS)
  assert.equal(result.progress, 25)
})

test('getDashboard busca as tarefas do dia quando não há blocos de rotina (ensure retorna undefined)', async (t) => {
  const { taskFindManyCalls } = mockDashboardDependencies(t)
  const service = new DashboardService()

  const result = await service.getDashboard('user-1')

  assert.equal(taskFindManyCalls.length, 1, 'tarefas manuais do dia continuam sendo carregadas')
  assert.deepEqual(result.tasks, TODAY_TASKS)
})

test('getProjectFinance soma receitas e despesas sequencialmente, preservando os valores', async (t) => {
  const tracker = createConcurrencyTracker()
  const service = new ProjectService()

  t.mock.method(ProjectRepository.prototype, 'findFinanceBase', async () => ({ id: 'project-1', agreedValue: 1000 }))
  t.mock.method(
    ProjectRepository.prototype,
    'sumTransactionsByProject',
    async (_id: string, type: string) =>
      tracker.track(async () => (type === 'INCOME' ? 600 : 200))()
  )

  const result = await service.getProjectFinance('user-1', 'project-1')

  assert.equal(tracker.state.max, 1, `pico de concorrência foi ${tracker.state.max}`)
  assert.deepEqual(result, {
    agreedValue: 1000,
    received: 600,
    pending: 400,
    spent: 200,
    profit: 400,
  })
})

test('getProjectFinance mantém 404 e o escopo por usuário ao consultar apenas o necessário', async (t) => {
  const service = new ProjectService()
  const findArgs: any[] = []

  t.mock.method(ProjectRepository.prototype, 'findFinanceBase', async (...args: any[]) => {
    findArgs.push(args)
    return null
  })

  await assert.rejects(
    () => service.getProjectFinance('user-1', 'project-inexistente'),
    (err: any) => err.statusCode === 404 && err.message === 'Projeto não encontrado'
  )
  assert.deepEqual(findArgs[0], ['project-inexistente', 'user-1'])
})

test('ensureTasksForDate grava todas as tarefas ausentes em uma única operação em lote', async (t) => {
  const service = new TaskService()
  const singleCreates: any[] = []
  const batchCreates: any[][] = []
  const prototype = TaskRepository.prototype as any
  const originalCreateMany = prototype.createMany

  prototype.createMany = async (rows: any[]) => {
    batchCreates.push(rows)
    return { count: rows.length }
  }
  t.after(() => {
    if (originalCreateMany) prototype.createMany = originalCreateMany
    else delete prototype.createMany
  })

  t.mock.method(ScheduleRepository.prototype, 'findBlocks', async () => [
    { id: 'b1', title: 'Bloco 1', description: null },
    { id: 'b2', title: 'Bloco 2', description: 'Desc' },
    { id: 'b3', title: 'Bloco 3', description: null },
  ])
  t.mock.method(TaskRepository.prototype, 'findMany', async () => [])
  t.mock.method(TaskRepository.prototype, 'create', async (data: any) => {
    singleCreates.push(data)
    return data
  })

  await service.ensureTasksForDate('user-1', '2026-12-08')

  assert.equal(batchCreates.length, 1, 'deveria haver exatamente um insert em lote')
  assert.equal(batchCreates[0].length, 3)
  assert.equal(singleCreates.length, 0, 'não deveria haver inserts individuais em loop')
  assert.deepEqual(
    batchCreates[0].map((row) => row.scheduleBlockId),
    ['b1', 'b2', 'b3']
  )
  assert.ok(batchCreates[0].every((row) => row.userId === 'user-1' && row.status === 'PENDING'))
})

test('ensureTasksForDate devolve as tarefas já lidas quando não há nada a criar (sem segunda query)', async (t) => {
  const service = new TaskService()
  const findManyCalls: any[] = []

  t.mock.method(ScheduleRepository.prototype, 'findBlocks', async () => [
    { id: 'b1', title: 'Bloco 1', description: null },
  ])
  t.mock.method(TaskRepository.prototype, 'findMany', async (...args: any[]) => {
    findManyCalls.push(args)
    return [{ id: 't1', scheduleBlockId: 'b1', status: 'PENDING' }]
  })

  const tasks = await service.ensureTasksForDate('user-1', '2026-12-08')

  assert.equal(findManyCalls.length, 1)
  assert.equal(tasks?.length, 1)
  assert.equal(tasks?.[0].id, 't1')
})

test('ensureTasksForDate não lê tarefas quando não há blocos e sinaliza isso com undefined', async (t) => {
  const service = new TaskService()
  const findManyCalls: any[] = []

  t.mock.method(ScheduleRepository.prototype, 'findBlocks', async () => [])
  t.mock.method(TaskRepository.prototype, 'findMany', async (...args: any[]) => {
    findManyCalls.push(args)
    return []
  })

  const tasks = await service.ensureTasksForDate('user-1', '2026-12-08')

  assert.equal(tasks, undefined)
  assert.equal(findManyCalls.length, 0, 'comportamento anterior preservado: nenhuma query extra')
})

test('ensureTasksForDate relê as tarefas apenas no dia em que gera registros novos', async (t) => {
  const service = new TaskService()
  const findManyCalls: any[] = []
  const existing = [{ id: 't1', scheduleBlockId: 'b1', status: 'PENDING' }]

  t.mock.method(ScheduleRepository.prototype, 'findBlocks', async () => [
    { id: 'b1', title: 'Bloco 1', description: null },
    { id: 'b2', title: 'Bloco 2', description: null },
  ])
  t.mock.method(TaskRepository.prototype, 'findMany', async (...args: any[]) => {
    findManyCalls.push(args)
    return findManyCalls.length === 1
      ? existing
      : [...existing, { id: 't2', scheduleBlockId: 'b2', status: 'PENDING' }]
  })
  t.mock.method(TaskRepository.prototype, 'createMany', async () => ({ count: 1 }))

  const tasks = await service.ensureTasksForDate('user-1', '2026-12-08')

  assert.equal(findManyCalls.length, 2, 'releitura só acontece após o insert em lote')
  assert.equal(tasks?.length, 2, 'lista devolvida inclui a tarefa recém-criada')
})
