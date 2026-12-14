import { getDayOfWeekSP } from '../../utils/date-sp'

/**
 * Fase 7.1.4 — evaluator determinístico de condições.
 *
 * O contexto é montado pelo SERVIDOR (evento, task, lead, agora). O usuário
 * escolhe apenas o caminho de um campo dentro desse contexto — caminho já
 * validado no validator (sem `__proto__`/`constructor`, no máximo 3
 * segmentos). Nenhuma condição consulta o banco: a consulta é feita por
 * quem monta o contexto, antes da avaliação.
 */

const SP_TIME_FORMATTER = new Intl.DateTimeFormat('en-GB', {
  timeZone: 'America/Sao_Paulo',
  hour: '2-digit',
  minute: '2-digit',
  hour12: false,
})

export interface AutomationContext {
  [key: string]: unknown
}

export interface AutomationConditionInput {
  type: string
  config: any
  negate?: boolean
}

/**
 * Resolve um caminho no contexto usando APENAS propriedades próprias —
 * `constructor`, `prototype` e `__proto__` não são alcançáveis.
 */
export function resolveContextPath(context: AutomationContext, path: string): unknown {
  let current: unknown = context
  for (const part of path.split('.')) {
    if (current === null || typeof current !== 'object') return undefined
    if (!Object.prototype.hasOwnProperty.call(current, part)) return undefined
    current = (current as Record<string, unknown>)[part]
  }
  return current
}

function minutesOfDay(now: Date): number {
  const formatted = SP_TIME_FORMATTER.format(now)
  const [hour, minute] = formatted.split(':').map(Number)
  return hour * 60 + minute
}

function minutesOf(time: string): number {
  const [hour, minute] = time.split(':').map(Number)
  return hour * 60 + minute
}

function inTimeWindow(start: string, end: string, now: Date): boolean {
  const current = minutesOfDay(now)
  const from = minutesOf(start)
  const to = minutesOf(end)
  if (from === to) return false
  if (from < to) return current >= from && current < to
  // Janela que atravessa a meia-noite (ex.: 22:00 → 06:00).
  return current >= from || current < to
}

function evaluateCondition(
  condition: AutomationConditionInput,
  context: AutomationContext,
  now: Date,
): boolean {
  const negate = condition.negate === true
  const config = condition.config ?? {}

  if (condition.type === 'IS_WEEKDAY') {
    const weekdays: number[] = Array.isArray(config.weekdays) ? config.weekdays : []
    return weekdays.includes(getDayOfWeekSP(now)) !== negate
  }

  if (condition.type === 'TIME_WINDOW') {
    return inTimeWindow(config.start, config.end, now) !== negate
  }

  const value = resolveContextPath(context, config.path)
  // Campo ausente: a condição NÃO é confirmada — e `negate` também não a
  // transforma em verdadeira (não há fato para negar).
  if (value === undefined) return false

  let result: boolean
  switch (condition.type) {
    case 'FIELD_EQUALS':
      result = value === config.value
      break
    case 'FIELD_NOT_EQUALS':
      result = value !== config.value
      break
    case 'FIELD_CONTAINS':
      result = typeof value === 'string' && value.includes(String(config.value))
      break
    case 'FIELD_GREATER_THAN':
      result = typeof value === 'number' && typeof config.value === 'number' && value > config.value
      break
    case 'FIELD_LESS_THAN':
      result = typeof value === 'number' && typeof config.value === 'number' && value < config.value
      break
    default:
      // Tipo desconhecido (não deveria passar pelo validator): condição falsa.
      return false
  }
  return result !== negate
}

/**
 * Todas as condições precisam passar (AND). Lista vazia = condição
 * verdadeira (a automação executa suas ações).
 */
export function evaluateConditions(
  conditions: AutomationConditionInput[],
  context: AutomationContext,
  now: Date = new Date(),
): boolean {
  return conditions.every((condition) => evaluateCondition(condition, context, now))
}
