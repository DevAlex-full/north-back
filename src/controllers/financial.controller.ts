import { FastifyRequest, FastifyReply } from 'fastify'
import { FinancialService } from '../services/financial.service'
import { idParamSchema } from '../validators/common.validator'
import {
  createCategorySchema,
  updateCategorySchema,
  createTransactionSchema,
  updateTransactionSchema,
  transactionsQuerySchema,
  summaryQuerySchema,
  suggestionQuerySchema,
  dailyGoalQuerySchema,
  updateDailyGoalSchema,
  dailyGoalHistoryQuerySchema,
} from '../validators/financial.validator'
import { getTodayDateStringSP, addDaysToDateStringSP } from '../utils/date-sp'

const service = new FinancialService()

export const financialController = {
  async getCategories(request: FastifyRequest, reply: FastifyReply) {
    return reply.send(await service.getCategories(request.userId))
  },

  async createCategory(request: FastifyRequest, reply: FastifyReply) {
    const data = createCategorySchema.parse(request.body)
    return reply.status(201).send(await service.createCategory(request.userId, data))
  },

  async updateCategory(request: FastifyRequest, reply: FastifyReply) {
    const { id } = idParamSchema.parse(request.params)
    const data = updateCategorySchema.parse(request.body)
    return reply.send(await service.updateCategory(request.userId, id, data))
  },

  async deleteCategory(request: FastifyRequest, reply: FastifyReply) {
    const { id } = idParamSchema.parse(request.params)
    await service.deleteCategory(request.userId, id)
    return reply.status(204).send()
  },

  async getTransactions(request: FastifyRequest, reply: FastifyReply) {
    const query = transactionsQuerySchema.parse(request.query)
    return reply.send(await service.getTransactions(request.userId, query))
  },

  async createTransaction(request: FastifyRequest, reply: FastifyReply) {
    const data = createTransactionSchema.parse(request.body)
    return reply.status(201).send(await service.createTransaction(request.userId, data))
  },

  async updateTransaction(request: FastifyRequest, reply: FastifyReply) {
    const { id } = idParamSchema.parse(request.params)
    const data = updateTransactionSchema.parse(request.body)
    return reply.send(await service.updateTransaction(request.userId, id, data))
  },

  async deleteTransaction(request: FastifyRequest, reply: FastifyReply) {
    const { id } = idParamSchema.parse(request.params)
    await service.deleteTransaction(request.userId, id)
    return reply.status(204).send()
  },

  async getSummary(request: FastifyRequest, reply: FastifyReply) {
    const query = summaryQuerySchema.parse(request.query)
    // Filtros históricos de Finanças: o intervalo civil explícito tem
    // precedência; sem ele, o comportamento antigo por `period` é mantido.
    if (query.startDate && query.endDate) {
      return reply.send(
        await service.getSummaryByRange(request.userId, query.startDate, query.endDate)
      )
    }
    return reply.send(await service.getSummary(request.userId, query.period))
  },

  async getDailyGoal(request: FastifyRequest, reply: FastifyReply) {
    const query = dailyGoalQuerySchema.parse(request.query)
    const d = query.date || getTodayDateStringSP()
    return reply.send(await service.getDailyGoal(request.userId, d))
  },

  async updateDailyGoal(request: FastifyRequest, reply: FastifyReply) {
    const query = dailyGoalQuerySchema.parse(request.query)
    const data = updateDailyGoalSchema.parse(request.body)
    const d = query.date || getTodayDateStringSP()
    return reply.send(await service.updateDailyGoal(request.userId, d, data))
  },

  async getDailyGoalHistory(request: FastifyRequest, reply: FastifyReply) {
    const query = dailyGoalHistoryQuerySchema.parse(request.query)
    const end = query.endDate || getTodayDateStringSP()
    // Correção (Bloqueio 2) — "30 dias atrás" em data civil SP, nunca
    // `new Date().toISOString()` (que reflete o dia em UTC do servidor).
    const start = query.startDate || addDaysToDateStringSP(getTodayDateStringSP(), -30)
    return reply.send(await service.getDailyGoalHistory(request.userId, start, end))
  },

  async getSuggestion(request: FastifyRequest, reply: FastifyReply) {
    const { amount } = suggestionQuerySchema.parse(request.query)
    return reply.send(service.getSuggestion(amount))
  },
}