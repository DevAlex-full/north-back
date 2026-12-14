import {
  addDaysToDateStringSP,
  formatDateStringSP,
  getDayOfWeekSP,
  parseTimeSP,
} from '../../utils/date-sp'
import type { IntervalTriggerConfig, ScheduleTriggerConfig } from '../../types/automation.types'

/**
 * Fase 7.1.5 — cálculo da próxima ocorrência do agendamento PERSISTENTE.
 *
 * O agendamento é sempre calculado em tempo civil de America/Sao_Paulo
 * (é o "hoje"/"amanhã" do usuário) e persistido como instante UTC em
 * `AutomationSchedule.nextRunAt`. Não existe biblioteca cron: as formas são
 * fechadas (DAILY/WEEKLY/MONTHLY/INTERVAL) e cada uma tem um cálculo
 * determinístico e testável.
 */

export const AUTOMATION_TIMEZONE = 'America/Sao_Paulo'

export type AutomationScheduleConfig =
  | ScheduleTriggerConfig
  | (IntervalTriggerConfig & { kind: 'INTERVAL' })

export interface ComputedSchedule {
  /** Índice do gatilho na definição — usado para vincular o agendamento ao gatilho. */
  triggerIndex: number
  kind: string
  config: unknown
  timezone: string
  nextRunAt: Date | null
}

function daysInMonth(year: number, month: number): number {
  // `Date.UTC(year, month, 0)` devolve o último dia do mês `month` (1-based).
  return new Date(Date.UTC(year, month, 0)).getUTCDate()
}

/**
 * Próxima ocorrência estritamente posterior a `from`.
 *
 * DAILY  — o horário de hoje, se ainda não passou; senão o de amanhã.
 * WEEKLY — o primeiro dia da semana configurado (0=Dom..6=Sáb) com horário
 *          ainda por vir, hoje ou nos próximos 7 dias.
 * MONTHLY — o dia configurado no próximo mês que TIVER esse dia (fevereiro
 *           sem dia 30/31 é pulado; ano bissexto é respeitado).
 * INTERVAL — `from` + N unidades (independente de fuso: é um intervalo).
 */
export function computeNextRunAt(
  config: ScheduleTriggerConfig | (IntervalTriggerConfig & { kind?: 'INTERVAL' }),
  from: Date,
  timezone: string = AUTOMATION_TIMEZONE,
): Date | null {
  if ('every' in config && config.every !== undefined) {
    const ms =
      config.unit === 'MINUTES'
        ? config.every * 60_000
        : config.unit === 'HOURS'
          ? config.every * 3_600_000
          : config.every * 86_400_000
    return new Date(from.getTime() + ms)
  }

  const civilToday = formatDateStringSP(from)

  if (config.kind === 'DAILY') {
    const today = parseTimeSP(civilToday, config.time)
    if (today.getTime() > from.getTime()) return today
    return parseTimeSP(addDaysToDateStringSP(civilToday, 1), config.time)
  }

  if (config.kind === 'WEEKLY') {
    for (let offset = 0; offset <= 7; offset++) {
      const dateStr = addDaysToDateStringSP(civilToday, offset)
      if (!config.weekdays.includes(getDayOfWeekSP(dateStr))) continue
      const candidate = parseTimeSP(dateStr, config.time)
      if (candidate.getTime() > from.getTime()) return candidate
    }
    return null
  }

  if (config.kind === 'MONTHLY') {
    const [year, month] = civilToday.split('-').map(Number)
    for (let i = 0; i <= 12; i++) {
      const total = year * 12 + (month - 1) + i
      const targetYear = Math.floor(total / 12)
      const targetMonth = (total % 12) + 1
      if (daysInMonth(targetYear, targetMonth) < config.day) continue
      const dateStr = `${targetYear}-${String(targetMonth).padStart(2, '0')}-${String(config.day).padStart(2, '0')}`
      const candidate = parseTimeSP(dateStr, config.time)
      if (candidate.getTime() > from.getTime()) return candidate
    }
    return null
  }

  return null
}

/**
 * Converte os gatilhos de uma definição em agendamentos persistentes.
 * Gatilhos EVENT não geram agendamento (disparam por evento de domínio).
 */
export function computeSchedules(
  triggers: Array<{ type: string; config: any; isActive?: boolean }>,
  from: Date,
  timezone: string = AUTOMATION_TIMEZONE,
): ComputedSchedule[] {
  const schedules: ComputedSchedule[] = []
  triggers.forEach((trigger, triggerIndex) => {
    if (trigger.isActive === false) return
    if (trigger.type === 'SCHEDULE') {
      schedules.push({
        triggerIndex,
        kind: trigger.config.kind,
        config: trigger.config,
        timezone,
        nextRunAt: computeNextRunAt(trigger.config, from, timezone),
      })
    } else if (trigger.type === 'INTERVAL') {
      schedules.push({
        triggerIndex,
        kind: 'INTERVAL',
        config: trigger.config,
        timezone,
        nextRunAt: computeNextRunAt({ ...trigger.config, kind: 'INTERVAL' }, from, timezone),
      })
    }
  })
  return schedules
}
