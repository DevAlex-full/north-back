/**
 * Fase 7.1 — Catálogos do motor de automações.
 *
 * O banco usa `String` livre (mesma convenção do resto do schema), então a
 * segurança do catálogo mora aqui e no validator Zod: só os tipos listados
 * existem, e cada um tem um `config` com schema próprio. Nada de código
 * arbitrário, expressão cron livre ou consulta SQL vinda do usuário.
 */

/** Gatilhos suportados na 7.1. */
export const AUTOMATION_TRIGGER_TYPES = ['SCHEDULE', 'INTERVAL', 'EVENT'] as const
export type AutomationTriggerType = (typeof AUTOMATION_TRIGGER_TYPES)[number]

export function isAutomationTriggerType(value: string): value is AutomationTriggerType {
  return (AUTOMATION_TRIGGER_TYPES as readonly string[]).includes(value)
}

/** Formas de agendamento persistente (não é biblioteca cron: são formas fechadas). */
export const AUTOMATION_SCHEDULE_KINDS = ['DAILY', 'WEEKLY', 'MONTHLY', 'INTERVAL'] as const
export type AutomationScheduleKind = (typeof AUTOMATION_SCHEDULE_KINDS)[number]

export function isAutomationScheduleKind(value: string): value is AutomationScheduleKind {
  return (AUTOMATION_SCHEDULE_KINDS as readonly string[]).includes(value)
}

/** Unidades do gatilho INTERVAL. */
export const AUTOMATION_INTERVAL_UNITS = ['MINUTES', 'HOURS', 'DAYS'] as const
export type AutomationIntervalUnit = (typeof AUTOMATION_INTERVAL_UNITS)[number]

/** Eventos de domínio que podem disparar automações. */
export const AUTOMATION_EVENTS = ['TASK_COMPLETED', 'LEAD_CREATED'] as const
export type AutomationEvent = (typeof AUTOMATION_EVENTS)[number]

export function isAutomationEvent(value: string): value is AutomationEvent {
  return (AUTOMATION_EVENTS as readonly string[]).includes(value)
}

/**
 * Condições — todas determinísticas e avaliadas sobre um contexto montado
 * pelo servidor. Nenhuma consulta ao banco é expressável pelo usuário: o
 * `path` só aponta para campos de um contexto limitado e validado.
 */
export const AUTOMATION_CONDITION_TYPES = [
  'FIELD_EQUALS',
  'FIELD_NOT_EQUALS',
  'FIELD_CONTAINS',
  'FIELD_GREATER_THAN',
  'FIELD_LESS_THAN',
  'IS_WEEKDAY',
  'TIME_WINDOW',
] as const
export type AutomationConditionType = (typeof AUTOMATION_CONDITION_TYPES)[number]

export function isAutomationConditionType(value: string): value is AutomationConditionType {
  return (AUTOMATION_CONDITION_TYPES as readonly string[]).includes(value)
}

/**
 * Ações — nesta fase NENHUMA ação financeira existe (sem criação de
 * transação, sem mexer em saldo/histórico financeiro).
 */
export const AUTOMATION_ACTION_TYPES = ['CREATE_TASK', 'ADD_ACTIVITY_LOG', 'SEND_PUSH'] as const
export type AutomationActionType = (typeof AUTOMATION_ACTION_TYPES)[number]

export function isAutomationActionType(value: string): value is AutomationActionType {
  return (AUTOMATION_ACTION_TYPES as readonly string[]).includes(value)
}

/** Tipos de log de atividade aceitos pela ação ADD_ACTIVITY_LOG. */
export const AUTOMATION_ACTIVITY_TYPES = [
  'NOTE',
  'CONTACT_MADE',
  'REPLY_RECEIVED',
  'PROPOSAL_SENT',
  'NEGOTIATION_STARTED',
  'DEAL_CLOSED',
  'PROJECT_STARTED',
  'PAYMENT_RECEIVED',
  'DELIVERY_MADE',
  'SUPPORT_STARTED',
] as const
export type AutomationActivityType = (typeof AUTOMATION_ACTIVITY_TYPES)[number]

/** Status de execução do motor. */
export const AUTOMATION_EXECUTION_STATUSES = [
  'PENDING',
  'RUNNING',
  'SUCCESS',
  'FAILED',
  'SKIPPED',
  'CANCELLED',
] as const
export type AutomationExecutionStatus = (typeof AUTOMATION_EXECUTION_STATUSES)[number]

export function isAutomationExecutionStatus(value: string): value is AutomationExecutionStatus {
  return (AUTOMATION_EXECUTION_STATUSES as readonly string[]).includes(value)
}

/** Status de uma ação dentro da execução. */
export const AUTOMATION_ACTION_STATUSES = [
  'PENDING',
  'RUNNING',
  'SUCCESS',
  'FAILED',
  'SKIPPED',
  'AMBIGUOUS',
] as const
export type AutomationActionStatus = (typeof AUTOMATION_ACTION_STATUSES)[number]

/* -------------------------------------------------------------------------- */
/* Shapes de configuração                                                      */
/* -------------------------------------------------------------------------- */

export type ScheduleTriggerConfig =
  | { kind: 'DAILY'; time: string }
  | { kind: 'WEEKLY'; time: string; weekdays: number[] }
  | { kind: 'MONTHLY'; time: string; day: number }

export type IntervalTriggerConfig = { every: number; unit: AutomationIntervalUnit }

export type EventTriggerConfig = { event: AutomationEvent }

export type FieldValueConfig = { path: string; value: string | number | boolean | null }
export type FieldContainsConfig = { path: string; value: string }
export type FieldNumericConfig = { path: string; value: number }
export type IsWeekdayConfig = { weekdays: number[] }
export type TimeWindowConfig = { start: string; end: string }

export type CreateTaskActionConfig = {
  title: string
  description?: string
  priority: number
  dueOffsetDays?: number
}

export type AddActivityLogActionConfig = {
  title: string
  description?: string
  type: AutomationActivityType
}

export type SendPushActionConfig = { title: string; body: string }
