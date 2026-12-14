import { z } from 'zod'
import {
  AUTOMATION_TRIGGER_TYPES,
  AUTOMATION_CONDITION_TYPES,
  AUTOMATION_ACTION_TYPES,
  AUTOMATION_EVENTS,
  AUTOMATION_ACTIVITY_TYPES,
  AUTOMATION_EXECUTION_STATUSES,
} from '../types/automation.types'

/**
 * Fase 7.1 — fronteira de validação do motor.
 *
 * Cada tipo tem um schema de `config` fechado: tipos desconhecidos são
 * rejeitados (não há fallback para "config livre"), e nenhum campo aceita
 * expressão cron, código ou SQL.
 */

const timeSchema = z
  .string()
  .regex(/^([01]\d|2[0-3]):[0-5]\d$/, 'Horário deve estar no formato HH:mm (00:00–23:59)')

const weekdaysSchema = z
  .array(z.number().int().min(0).max(6))
  .min(1)
  .max(7)
  .refine((days) => new Set(days).size === days.length, 'Dias da semana não podem se repetir')

/**
 * Caminho dentro do contexto montado pelo servidor (ex.: `event.type`,
 * `task.priority`). No máximo 3 segmentos, sem `__proto__`, `prototype` ou
 * `constructor` — nada de navegação arbitrária por protótipos.
 */
export const conditionPathSchema = z
  .string()
  .regex(/^[a-zA-Z][a-zA-Z0-9]*(\.[a-zA-Z][a-zA-Z0-9]*){0,2}$/, 'Caminho de campo inválido')
  .refine(
    (path) => !path.split('.').some((part) => ['__proto__', 'prototype', 'constructor'].includes(part)),
    'Caminho de campo não permitido',
  )

export const triggerConfigSchemas = {
  SCHEDULE: z.discriminatedUnion('kind', [
    z.object({ kind: z.literal('DAILY'), time: timeSchema }),
    z.object({ kind: z.literal('WEEKLY'), time: timeSchema, weekdays: weekdaysSchema }),
    z.object({ kind: z.literal('MONTHLY'), time: timeSchema, day: z.number().int().min(1).max(31) }),
  ]),
  INTERVAL: z.object({
    every: z.number().int().min(1).max(10080),
    unit: z.enum(['MINUTES', 'HOURS', 'DAYS']),
  }),
  EVENT: z.object({ event: z.enum(AUTOMATION_EVENTS) }),
} satisfies Record<(typeof AUTOMATION_TRIGGER_TYPES)[number], z.ZodTypeAny>

export const conditionConfigSchemas = {
  FIELD_EQUALS: z.object({
    path: conditionPathSchema,
    value: z.union([z.string().max(500), z.number(), z.boolean(), z.null()]),
  }),
  FIELD_NOT_EQUALS: z.object({
    path: conditionPathSchema,
    value: z.union([z.string().max(500), z.number(), z.boolean(), z.null()]),
  }),
  FIELD_CONTAINS: z.object({ path: conditionPathSchema, value: z.string().min(1).max(500) }),
  FIELD_GREATER_THAN: z.object({ path: conditionPathSchema, value: z.number() }),
  FIELD_LESS_THAN: z.object({ path: conditionPathSchema, value: z.number() }),
  IS_WEEKDAY: z.object({ weekdays: weekdaysSchema }),
  TIME_WINDOW: z.object({ start: timeSchema, end: timeSchema }),
} satisfies Record<(typeof AUTOMATION_CONDITION_TYPES)[number], z.ZodTypeAny>

export const actionConfigSchemas = {
  CREATE_TASK: z.object({
    title: z.string().min(1).max(200),
    description: z.string().max(2000).optional(),
    priority: z.number().int().min(1).max(3).default(2),
    dueOffsetDays: z.number().int().min(0).max(365).optional(),
  }),
  ADD_ACTIVITY_LOG: z.object({
    title: z.string().min(1).max(200),
    description: z.string().max(2000).optional(),
    type: z.enum(AUTOMATION_ACTIVITY_TYPES).default('NOTE'),
  }),
  SEND_PUSH: z.object({
    title: z.string().min(1).max(100),
    body: z.string().min(1).max(500),
  }),
} satisfies Record<(typeof AUTOMATION_ACTION_TYPES)[number], z.ZodTypeAny>

export const triggerSchema = z.discriminatedUnion('type', [
  z.object({ type: z.literal('SCHEDULE'), config: triggerConfigSchemas.SCHEDULE, isActive: z.boolean().default(true) }),
  z.object({ type: z.literal('INTERVAL'), config: triggerConfigSchemas.INTERVAL, isActive: z.boolean().default(true) }),
  z.object({ type: z.literal('EVENT'), config: triggerConfigSchemas.EVENT, isActive: z.boolean().default(true) }),
])

/**
 * Ordem de execução dentro da automação. É enviada pelo app (o editor
 * mantém a ordem visual das ações) e também pode ser omitida — quando
 * omitida, o repository usa a posição no array.
 */
const orderSchema = z.number().int().min(0).max(100).optional()

export const conditionSchema = z.discriminatedUnion('type', [
  z.object({ type: z.literal('FIELD_EQUALS'), config: conditionConfigSchemas.FIELD_EQUALS, negate: z.boolean().default(false), order: orderSchema }),
  z.object({ type: z.literal('FIELD_NOT_EQUALS'), config: conditionConfigSchemas.FIELD_NOT_EQUALS, negate: z.boolean().default(false), order: orderSchema }),
  z.object({ type: z.literal('FIELD_CONTAINS'), config: conditionConfigSchemas.FIELD_CONTAINS, negate: z.boolean().default(false), order: orderSchema }),
  z.object({ type: z.literal('FIELD_GREATER_THAN'), config: conditionConfigSchemas.FIELD_GREATER_THAN, negate: z.boolean().default(false), order: orderSchema }),
  z.object({ type: z.literal('FIELD_LESS_THAN'), config: conditionConfigSchemas.FIELD_LESS_THAN, negate: z.boolean().default(false), order: orderSchema }),
  z.object({ type: z.literal('IS_WEEKDAY'), config: conditionConfigSchemas.IS_WEEKDAY, negate: z.boolean().default(false), order: orderSchema }),
  z.object({ type: z.literal('TIME_WINDOW'), config: conditionConfigSchemas.TIME_WINDOW, negate: z.boolean().default(false), order: orderSchema }),
])

export const actionSchema = z.discriminatedUnion('type', [
  z.object({ type: z.literal('CREATE_TASK'), config: actionConfigSchemas.CREATE_TASK, order: orderSchema }),
  z.object({ type: z.literal('ADD_ACTIVITY_LOG'), config: actionConfigSchemas.ADD_ACTIVITY_LOG, order: orderSchema }),
  z.object({ type: z.literal('SEND_PUSH'), config: actionConfigSchemas.SEND_PUSH, order: orderSchema }),
])

/** Definição completa (create e update — PUT substitui a definição inteira). */
export const createAutomationSchema = z.object({
  name: z.string().min(1).max(100),
  description: z.string().max(500).optional(),
  isActive: z.boolean().default(true),
  triggers: z.array(triggerSchema).min(1).max(5),
  conditions: z.array(conditionSchema).max(10).default([]),
  actions: z.array(actionSchema).min(1).max(10),
})

export const updateAutomationSchema = createAutomationSchema

export const toggleAutomationSchema = z.object({ isActive: z.boolean() })

export const automationQuerySchema = z.object({
  page: z.coerce.number().int().min(1).default(1),
  limit: z.coerce.number().int().min(1).max(100).default(20),
})

export const executionHistoryQuerySchema = z.object({
  automationId: z.string().min(1).optional(),
  // Catálogo fechado: um status desconhecido é erro de requisição (400), e
  // não uma lista vazia silenciosa.
  status: z.enum(AUTOMATION_EXECUTION_STATUSES).optional(),
  page: z.coerce.number().int().min(1).default(1),
  limit: z.coerce.number().int().min(1).max(100).default(20),
})

export const devicePushTokenSchema = z.object({
  token: z.string().min(10).max(255),
  platform: z.enum(['android', 'ios']).default('android'),
})

export type CreateAutomationInput = z.infer<typeof createAutomationSchema>
