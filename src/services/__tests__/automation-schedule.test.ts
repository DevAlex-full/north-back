import { test } from 'node:test'
import assert from 'node:assert/strict'
import {
  computeNextRunAt,
  computeSchedules,
} from '../automation/schedule'

/**
 * Fase 7.1.5 — agendamento persistente em tempo civil de America/Sao_Paulo.
 *
 * O instante esperado é sempre UTC (o banco guarda DateTime em UTC); as
 * civil dates são as de São Paulo. Exemplos: 08:00 em SP = 11:00Z
 * (UTC-3, sem horário de verão desde 2019).
 */

test('DAILY agenda o próximo horário do dia e, se já passou, do dia seguinte', () => {
  const config = { kind: 'DAILY' as const, time: '08:00' }
  assert.equal(
    computeNextRunAt(config, new Date('2026-12-11T12:00:00Z'))?.toISOString(),
    '2026-12-12T11:00:00.000Z',
  )
  assert.equal(
    computeNextRunAt(config, new Date('2026-12-11T05:00:00Z'))?.toISOString(),
    '2026-12-11T11:00:00.000Z',
  )
  // Exatamente no horário agendado → próxima ocorrência é no dia seguinte.
  assert.equal(
    computeNextRunAt(config, new Date('2026-12-11T11:00:00Z'))?.toISOString(),
    '2026-12-12T11:00:00.000Z',
  )
})

test('DAILY vira o ano civil corretamente', () => {
  const config = { kind: 'DAILY' as const, time: '09:00' }
  assert.equal(
    computeNextRunAt(config, new Date('2026-12-31T20:00:00Z'))?.toISOString(),
    '2027-01-01T12:00:00.000Z',
  )
})

test('WEEKLY escolhe o próximo dia da semana configurado', () => {
  const config = { kind: 'WEEKLY' as const, time: '09:30', weekdays: [1, 4] }
  // 2026-12-11 é sexta-feira → próxima é segunda 2026-12-14.
  assert.equal(
    computeNextRunAt(config, new Date('2026-12-11T12:00:00Z'))?.toISOString(),
    '2026-12-14T12:30:00.000Z',
  )
  // Segunda antes do horário → o próprio dia.
  assert.equal(
    computeNextRunAt(config, new Date('2026-12-14T08:00:00Z'))?.toISOString(),
    '2026-12-14T12:30:00.000Z',
  )
})

test('MONTHLY respeita o dia do mês e pula meses sem aquele dia', () => {
  const day31 = { kind: 'MONTHLY' as const, time: '07:00', day: 31 }
  assert.equal(
    computeNextRunAt(day31, new Date('2026-12-11T12:00:00Z'))?.toISOString(),
    '2026-12-31T10:00:00.000Z',
  )
  assert.equal(
    computeNextRunAt(day31, new Date('2026-12-31T20:00:00Z'))?.toISOString(),
    '2027-01-31T10:00:00.000Z',
  )

  const day30 = { kind: 'MONTHLY' as const, time: '07:00', day: 30 }
  // Fevereiro de 2026 tem 28 dias → o dia 30 só existe em março.
  assert.equal(
    computeNextRunAt(day30, new Date('2026-02-10T12:00:00Z'))?.toISOString(),
    '2026-03-30T10:00:00.000Z',
  )
})

test('MONTHLY trata ano bissexto', () => {
  const day29 = { kind: 'MONTHLY' as const, time: '07:00', day: 29 }
  // 2026 não é bissexto → fevereiro é pulado.
  assert.equal(
    computeNextRunAt(day29, new Date('2026-02-01T12:00:00Z'))?.toISOString(),
    '2026-03-29T10:00:00.000Z',
  )
  // 2028 é bissexto → dia 29 existe.
  assert.equal(
    computeNextRunAt(day29, new Date('2028-02-01T12:00:00Z'))?.toISOString(),
    '2028-02-29T10:00:00.000Z',
  )
})

test('INTERVAL soma a unidade ao instante atual', () => {
  assert.equal(
    computeNextRunAt({ kind: 'INTERVAL', every: 30, unit: 'MINUTES' }, new Date('2026-12-11T12:00:00Z'))?.toISOString(),
    '2026-12-11T12:30:00.000Z',
  )
  assert.equal(
    computeNextRunAt({ kind: 'INTERVAL', every: 2, unit: 'HOURS' }, new Date('2026-12-11T12:00:00Z'))?.toISOString(),
    '2026-12-11T14:00:00.000Z',
  )
  assert.equal(
    computeNextRunAt({ kind: 'INTERVAL', every: 1, unit: 'DAYS' }, new Date('2026-12-11T12:00:00Z'))?.toISOString(),
    '2026-12-12T12:00:00.000Z',
  )
})

test('computeSchedules cria agendamento para SCHEDULE/INTERVAL e ignora EVENT', () => {
  const from = new Date('2026-12-11T12:00:00Z')
  const schedules = computeSchedules(
    [
      { type: 'SCHEDULE', config: { kind: 'DAILY', time: '08:00' } },
      { type: 'INTERVAL', config: { every: 30, unit: 'MINUTES' } },
      { type: 'EVENT', config: { event: 'TASK_COMPLETED' } },
    ] as any,
    from,
  )
  assert.equal(schedules.length, 2)
  assert.equal(schedules[0].kind, 'DAILY')
  assert.equal(schedules[0].nextRunAt?.toISOString(), '2026-12-12T11:00:00.000Z')
  assert.equal(schedules[1].kind, 'INTERVAL')
  assert.equal(schedules[1].nextRunAt?.toISOString(), '2026-12-11T12:30:00.000Z')
  assert.equal(schedules[0].timezone, 'America/Sao_Paulo')
})
