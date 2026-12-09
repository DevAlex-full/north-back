import { z } from 'zod'

export const financialTypeEnum = z.enum(['INCOME', 'EXPENSE'])

export const createCategorySchema = z.object({
  name: z.string().min(1, 'Nome é obrigatório').max(100),
  type: financialTypeEnum,
  color: z.string().max(20).optional(),
  icon: z.string().max(50).optional(),
})

export const updateCategorySchema = z.object({
  name: z.string().min(1).max(100).optional(),
  type: financialTypeEnum.optional(),
  color: z.string().max(20).optional(),
  icon: z.string().max(50).optional(),
})

export const createTransactionSchema = z.object({
  type: financialTypeEnum,
  categoryId: z.string().min(1, 'Categoria é obrigatória'),
  projectId: z.string().min(1).optional(),
  amount: z.number().positive('Valor deve ser maior que zero'),
  description: z.string().max(500).optional(),
  date: z.string().optional(),
  paymentMethod: z.string().max(50).optional(),
  source: z.string().max(50).optional(),
  /** Correção Meta Indrive — vínculo estrutural explícito, só relevante para EXPENSE (ver financial.service.ts). */
  affectsIndriveGoal: z.boolean().optional(),
})

export const updateTransactionSchema = z.object({
  type: financialTypeEnum.optional(),
  categoryId: z.string().min(1).optional(),
  projectId: z.string().min(1).nullable().optional(),
  amount: z.number().positive().optional(),
  description: z.string().max(500).optional(),
  date: z.string().optional(),
  paymentMethod: z.string().max(50).optional(),
  source: z.string().max(50).optional(),
  affectsIndriveGoal: z.boolean().optional(),
})

export const transactionsQuerySchema = z.object({
  startDate: z.string().optional(),
  endDate: z.string().optional(),
  type: financialTypeEnum.optional(),
  projectId: z.string().min(1).optional(),
})

/**
 * Data civil "YYYY-MM-DD" válida (sem componente de hora) — o backend
 * converte para os instantes de America/Sao_Paulo via `utils/date-sp.ts`.
 */
const civilDateString = z
  .string()
  .regex(/^\d{4}-\d{2}-\d{2}$/, 'Data deve estar no formato YYYY-MM-DD')
  .refine((value) => {
    const [y, m, d] = value.split('-').map(Number)
    const anchor = new Date(Date.UTC(y, m - 1, d, 12))
    return (
      anchor.getUTCFullYear() === y &&
      anchor.getUTCMonth() === m - 1 &&
      anchor.getUTCDate() === d
    )
  }, 'Data civil inválida')

/**
 * Filtros históricos de Finanças — além do `period` ancorado em "hoje"
 * (contrato preservado), aceita um intervalo civil explícito
 * `startDate`/`endDate` (início inclusivo; o fim exclusivo é calculado pelo
 * service). Os dois campos devem vir juntos e na ordem correta.
 */
export const summaryQuerySchema = z
  .object({
    period: z.enum(['day', 'week', 'month']).optional().default('day'),
    startDate: civilDateString.optional(),
    endDate: civilDateString.optional(),
  })
  .refine((query) => Boolean(query.startDate) === Boolean(query.endDate), {
    message: 'Informe startDate e endDate juntos',
  })
  .refine((query) => !query.startDate || !query.endDate || query.startDate <= query.endDate, {
    message: 'startDate deve ser anterior ou igual a endDate',
  })

export const suggestionQuerySchema = z.object({
  amount: z.coerce.number().positive('Valor deve ser maior que zero'),
})

export const dailyGoalQuerySchema = z.object({
  date: z.string().optional(),
})

export const updateDailyGoalSchema = z.object({
  targetAmount: z.number().positive().optional(),
})

export const dailyGoalHistoryQuerySchema = z.object({
  startDate: z.string().optional(),
  endDate: z.string().optional(),
})