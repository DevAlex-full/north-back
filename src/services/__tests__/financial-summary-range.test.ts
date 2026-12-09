import { test } from 'node:test'
import assert from 'node:assert/strict'
import { FinancialService } from '../financial.service'
import { FinancialRepository } from '../../repositories/financial.repository'
import { summaryQuerySchema } from '../../validators/financial.validator'
import { getTodayDateStringSP, addDaysToDateStringSP } from '../../utils/date-sp'

/**
 * Melhoria pontual Finanças — filtros de período histórico (dia/semana/mês).
 *
 * O endpoint `/financial/summary` passa a aceitar um intervalo de datas
 * CIVIS ("YYYY-MM-DD", calendário de São Paulo) com início inclusivo e fim
 * exclusivo calculado pelo backend (`getDayRangeSP`), reutilizando o mesmo
 * `FinancialRepository.getSummary` de sempre — nenhum cálculo novo.
 *
 * Os testes interceptam o repository (mock nativo do `node:test`): nenhum
 * acesso a banco, nenhum dado de produção tocado.
 */

function mockGetSummary(t: any) {
  const calls: Array<{ userId: string; start: Date; end: Date }> = []
  t.mock.method(
    FinancialRepository.prototype,
    'getSummary',
    async (userId: string, start: Date, end: Date) => {
      calls.push({ userId, start, end })
      return { income: 100, expense: 40, profit: 60 }
    }
  )
  return calls
}

test('intervalo de um único dia usa [00:00 do dia, 00:00 do dia seguinte) em SP', async (t) => {
  const calls = mockGetSummary(t)
  const service = new FinancialService()

  const result = await service.getSummaryByRange('user-1', '2026-12-08', '2026-12-08')

  assert.equal(calls.length, 1)
  assert.equal(calls[0].userId, 'user-1')
  assert.equal(calls[0].start.toISOString(), '2026-12-08T03:00:00.000Z')
  assert.equal(calls[0].end.toISOString(), '2026-12-09T03:00:00.000Z')
  assert.deepEqual(result, { income: 100, expense: 40, profit: 60 })
})

test('intervalo de mês anterior cobre o mês inteiro, sem limitar ao mês atual', async (t) => {
  const calls = mockGetSummary(t)
  const service = new FinancialService()

  await service.getSummaryByRange('user-1', '2026-11-01', '2026-11-30')

  assert.equal(calls[0].start.toISOString(), '2026-11-01T03:00:00.000Z')
  assert.equal(calls[0].end.toISOString(), '2026-12-01T03:00:00.000Z')
})

test('intervalo de semana que atravessa a virada de mês preserva os dois limites', async (t) => {
  const calls = mockGetSummary(t)
  const service = new FinancialService()

  await service.getSummaryByRange('user-1', '2026-11-29', '2026-12-05')

  assert.equal(calls[0].start.toISOString(), '2026-11-29T03:00:00.000Z')
  assert.equal(calls[0].end.toISOString(), '2026-12-06T03:00:00.000Z')
})

test('intervalo que atravessa a virada de ano termina no dia seguinte ao último dia', async (t) => {
  const calls = mockGetSummary(t)
  const service = new FinancialService()

  await service.getSummaryByRange('user-1', '2025-12-01', '2025-12-31')

  assert.equal(calls[0].start.toISOString(), '2025-12-01T03:00:00.000Z')
  assert.equal(calls[0].end.toISOString(), '2026-01-01T03:00:00.000Z')
})

test('modo period=day continua funcionando (compatibilidade com o app atual)', async (t) => {
  const calls = mockGetSummary(t)
  const service = new FinancialService()

  await service.getSummary('user-1', 'day')

  const today = getTodayDateStringSP()
  const tomorrow = addDaysToDateStringSP(today, 1)
  assert.equal(calls.length, 1)
  assert.equal(calls[0].start.toISOString(), `${today}T03:00:00.000Z`)
  assert.equal(calls[0].end.toISOString(), `${tomorrow}T03:00:00.000Z`)
})

test('modo period=month continua cobrindo o mês civil atual inteiro', async (t) => {
  const calls = mockGetSummary(t)
  const service = new FinancialService()

  await service.getSummary('user-1', 'month')

  const today = getTodayDateStringSP()
  const [y, m] = today.split('-').map(Number)
  const first = `${y}-${String(m).padStart(2, '0')}-01`
  const lastDay = new Date(Date.UTC(y, m, 0)).getUTCDate()
  const last = `${y}-${String(m).padStart(2, '0')}-${String(lastDay).padStart(2, '0')}`
  assert.equal(calls[0].start.toISOString(), `${first}T03:00:00.000Z`)
  assert.equal(calls[0].end.toISOString(), `${addDaysToDateStringSP(last, 1)}T03:00:00.000Z`)
})

test('query aceita somente period (contrato antigo preservado)', () => {
  const parsed = summaryQuerySchema.parse({ period: 'week' })
  assert.equal(parsed.period, 'week')
  assert.equal(parsed.startDate, undefined)
  assert.equal(parsed.endDate, undefined)
})

test('query aceita intervalo explícito sem period', () => {
  const parsed = summaryQuerySchema.parse({ startDate: '2026-10-01', endDate: '2026-10-31' })
  assert.equal(parsed.startDate, '2026-10-01')
  assert.equal(parsed.endDate, '2026-10-31')
})

test('query rejeita intervalo incompleto (só startDate ou só endDate)', () => {
  assert.throws(() => summaryQuerySchema.parse({ startDate: '2026-10-01' }))
  assert.throws(() => summaryQuerySchema.parse({ endDate: '2026-10-31' }))
})

test('query rejeita datas civis inválidas ou fora de formato', () => {
  assert.throws(() => summaryQuerySchema.parse({ startDate: '2026-02-30', endDate: '2026-03-02' }))
  assert.throws(() => summaryQuerySchema.parse({ startDate: '08/12/2026', endDate: '2026-12-09' }))
  assert.throws(() => summaryQuerySchema.parse({ startDate: '2026-12-08T00:00:00Z', endDate: '2026-12-09' }))
})

test('query rejeita intervalo invertido (startDate depois de endDate)', () => {
  assert.throws(() => summaryQuerySchema.parse({ startDate: '2026-12-09', endDate: '2026-12-08' }))
})
