import { test } from 'node:test'
import assert from 'node:assert/strict'

import { AutomationRepository } from '../../repositories/automation.repository'
import { AutomationExecutionRepository } from '../../repositories/automation-execution.repository'
import { ExecutionManager } from '../automation/execution-manager'
import { AutomationEventPoller } from '../automation/event-poller'
import { executionHistoryQuerySchema } from '../../validators/automation.validator'

/**
 * Fase 7.1 — revisão final: correção dos seis achados MENORES apontados
 * na revisão independente do diff.
 *
 * Todo teste aqui descreve um comportamento observável e falha antes da
 * correção correspondente (RED → GREEN). Nenhum acesso real ao banco: os
 * repositories recebem um client falso por injeção.
 */

/* -------------------------------------------------------------------------- */
/* 1. Vínculo schedule → trigger determinístico                                */
/* -------------------------------------------------------------------------- */

test('schedule aponta para o gatilho da MESMA posição do payload, mesmo sem ordem no include', async () => {
  const created: any[] = []
  const schedules: any[] = []

  const tx: any = {
    $executeRaw: async () => 0,
    automation: {
      count: async () => 0,
      // O include de `triggers` NÃO tem ordem garantida — o fake devolve
      // invertida de propósito. A posição do payload é a única referência
      // confiável.
      create: async () => ({
        id: 'a1',
        triggers: [
          { id: 'trig-schedule', type: 'SCHEDULE' },
          { id: 'trig-event', type: 'EVENT' },
        ],
      }),
      findUniqueOrThrow: async () => ({ id: 'a1' }),
    },
    automationTrigger: {
      create: async (args: any) => {
        const row = { ...args.data, id: `trig-${created.length + 1}` }
        created.push(row)
        return row
      },
    },
    automationSchedule: {
      create: async (args: any) => {
        schedules.push(args.data)
        return { id: 'sched-1' }
      },
    },
  }

  const db: any = {
    $transaction: async (fn: any) => fn(tx),
    $executeRaw: async () => 0,
  }

  const repo = new AutomationRepository(db)
  await repo.createWithDefinition(
    'user-1',
    {
      name: 'Rotina',
      triggers: [
        { type: 'EVENT', config: { event: 'TASK_COMPLETED' } },
        { type: 'SCHEDULE', config: { kind: 'DAILY', time: '08:00' } },
      ],
      conditions: [],
      actions: [{ type: 'SEND_PUSH', config: { title: 'North', body: 'oi' } }],
    },
    [
      {
        triggerIndex: 1,
        kind: 'DAILY',
        config: { kind: 'DAILY', time: '08:00' },
        timezone: 'America/Sao_Paulo',
        nextRunAt: new Date('2026-12-14T11:00:00Z'),
      },
    ],
    50,
  )

  assert.equal(schedules.length, 1)
  // O gatilho do payload na posição 1 é o SCHEDULE — e é o SEGUNDO criado.
  assert.equal(created.length, 2)
  assert.equal(created[1].type, 'SCHEDULE')
  assert.equal(schedules[0].triggerId, created[1].id)
})

/* -------------------------------------------------------------------------- */
/* 2. Condição padrão do editor não pode nascer "preenchida"                    */
/* -------------------------------------------------------------------------- */

test('editor de automações não nasce com condição de campo pré-preenchida', () => {
  const fs = require('node:fs')
  const path = require('node:path')
  const editorPath = path.resolve(
    __dirname,
    '../../../../north/app/automacao-editor.tsx',
  )
  if (!fs.existsSync(editorPath)) {
    // O app não está presente neste checkout: nada a verificar.
    return
  }
  const source = fs.readFileSync(editorPath, 'utf8')
  const match = source.match(/function defaultCondition\(\)[\s\S]*?\n}/)
  assert.ok(match, 'defaultCondition não encontrado no editor')
  // Comentários explicam o motivo e podem citar o valor antigo; só o CÓDIGO
  // importa aqui.
  const code = match[0]
    .replace(/\/\*[\s\S]*?\*\//g, '')
    .replace(/\/\/[^\n]*/g, '')
  assert.ok(
    !code.includes('event.type'),
    'a condição padrão não pode vir com path "event.type" preenchido (SKIPPED silencioso)',
  )
  assert.ok(/path:\s*''/.test(code), 'o campo da condição padrão deve começar vazio')
})

/* -------------------------------------------------------------------------- */
/* 3. Filtro de status do histórico é catálogo fechado                          */
/* -------------------------------------------------------------------------- */

test('filtro de status do histórico aceita apenas status do catálogo', () => {
  assert.equal(executionHistoryQuerySchema.parse({ status: 'SUCCESS' }).status, 'SUCCESS')
  assert.equal(executionHistoryQuerySchema.parse({}).status, undefined)
  assert.throws(() => executionHistoryQuerySchema.parse({ status: 'QUALQUER' }))
})

/* -------------------------------------------------------------------------- */
/* 4. occurrenceKey de replay nunca colide + poller observável                  */
/* -------------------------------------------------------------------------- */

function replayDeps(created: any[]) {
  const now = new Date('2026-12-14T12:00:00Z')
  return {
    now: () => now,
    maxPerDay: 200,
    batchSize: 25,
    retryBaseDelayMs: 1000,
    orphanTimeoutMs: 60_000,
    automationRepository: { findDueSchedules: async () => [] },
    executionRepository: {
      findDue: async () => [],
      claim: async () => true,
      complete: async () => ({}),
      scheduleRetry: async () => ({}),
      createForSchedule: async () => null,
      createWithQuota: async (data: any) => {
        created.push(data)
        return { id: `exec-${created.length}`, ...data }
      },
      findByIdForUser: async () => ({
        id: 'exec-original',
        automationId: 'auto-1',
        userId: 'user-1',
        triggerId: 'trig-1',
        rootOccurrenceKey: 'sched:2026-12-14',
        definitionSnapshot: { actions: [] },
        context: {},
      }),
      recoverOrphans: async () => 0,
    },
    executor: {
      execute: async () => ({ status: 'SUCCESS', results: [] }),
    },
  }
}

test('dois replays no mesmo instante não colidem de occurrenceKey', async () => {
  const created: any[] = []
  const manager = new ExecutionManager(replayDeps(created) as any)
  await manager.replay('exec-original', 'user-1')
  await manager.replay('exec-original', 'user-1')

  assert.equal(created.length, 2)
  assert.notEqual(created[0].occurrenceKey, created[1].occurrenceKey)
  // A raiz continua a mesma — é ela que garante a idempotência dos efeitos.
  assert.equal(created[0].rootOccurrenceKey, created[1].rootOccurrenceKey)
  assert.equal(created[0].rootOccurrenceKey, 'sched:2026-12-14')
})

test('poller de eventos reporta o erro e o resumo do tick expõe os erros dos eventos', async () => {
  const poller = new AutomationEventPoller({
    now: () => new Date('2026-12-14T12:00:00Z'),
    batchSize: 25,
    maxPerDay: 200,
    eventRepository: {
      findUndispatched: async () => [
        {
          id: 'evt-1',
          userId: 'user-1',
          operation: 'TASK_COMPLETED',
          createdAt: new Date('2026-12-14T12:00:00Z'),
          metadata: {},
        },
      ],
      markDispatched: async () => ({ id: 'evt-1' }),
    },
    automationRepository: {
      findActiveEventAutomations: async () => [
        {
          id: 'auto-1',
          userId: 'user-1',
          name: 'Rotina',
          timezone: 'America/Sao_Paulo',
          triggers: [{ id: 'trig-1', type: 'EVENT', config: { event: 'TASK_COMPLETED' } }],
          conditions: [],
          actions: [],
        },
      ],
    },
    executionRepository: {
      createWithQuota: async () => {
        throw new Error('banco indisponível')
      },
    },
  } as any)

  const summary = await poller.poll(new Date('2026-12-14T12:00:00Z'))
  assert.equal(summary.errors, 1)
  assert.ok(
    String(summary.lastError || '').includes('banco indisponível'),
    'o erro do poller precisa ser observável, não engolido em silêncio',
  )

  const manager = new ExecutionManager({
    now: () => new Date('2026-12-14T12:00:00Z'),
    maxPerDay: 200,
    batchSize: 25,
    retryBaseDelayMs: 1000,
    orphanTimeoutMs: 60_000,
    eventPoller: {
      poll: async () => ({
        dispatched: 1,
        created: 0,
        duplicates: 2,
        errors: 3,
        lastError: 'detalhe do erro',
      }),
    },
    automationRepository: { findDueSchedules: async () => [] },
    executionRepository: {
      recoverOrphans: async () => 0,
      findDue: async () => [],
      claim: async () => false,
      complete: async () => ({}),
      scheduleRetry: async () => ({}),
      createForSchedule: async () => null,
      createWithQuota: async () => null,
      findByIdForUser: async () => null,
    },
    executor: { execute: async () => ({ status: 'SUCCESS', results: [] }) },
  } as any)

  const tick = await manager.tick(new Date('2026-12-14T12:00:00Z'))
  assert.equal(tick.eventsErrors, 3)
  assert.equal(tick.eventsDuplicates, 2)
  assert.equal(tick.eventsLastError, 'detalhe do erro')
})

/* -------------------------------------------------------------------------- */
/* 5. Recuperação de órfãos com fencing                                       */
/* -------------------------------------------------------------------------- */

test('complete só grava quando a execução ainda está RUNNING na tentativa esperada', async () => {
  const updates: any[] = []
  const db: any = {
    automationExecution: {
      updateMany: async (args: any) => {
        updates.push(args)
        return { count: args.where.status === 'RUNNING' ? 1 : 0 }
      },
    },
  }
  const repo = new AutomationExecutionRepository(db)

  await repo.complete('exec-1', 'SUCCESS', { finishedAt: new Date() }, 2)
  await repo.scheduleRetry('exec-1', new Date(), 'ERR', 'falhou', 2)

  assert.equal(updates.length, 2)
  for (const update of updates) {
    assert.equal(update.where.status, 'RUNNING')
    assert.equal(update.where.attempt, 2)
  }
})

test('o manager entrega o token de fencing (tentativa) ao concluir ou reagendar', async () => {
  const completed: any[] = []
  const retried: any[] = []
  const now = new Date('2026-12-14T12:00:00Z')
  const manager = new ExecutionManager({
    now: () => now,
    maxPerDay: 200,
    batchSize: 25,
    retryBaseDelayMs: 1000,
    orphanTimeoutMs: 60_000,
    automationRepository: { findDueSchedules: async () => [] },
    executionRepository: {
      findDue: async () => [],
      claim: async () => true,
      complete: async (id: string, status: string, data: any = {}, expectedAttempt?: number) => {
        completed.push({ id, status, expectedAttempt })
        return { id, status }
      },
      scheduleRetry: async (
        id: string,
        nextAttemptAt: Date,
        errorCode: string,
        errorMessage: string,
        expectedAttempt?: number,
      ) => {
        retried.push({ id, expectedAttempt })
        return { id }
      },
      createForSchedule: async () => null,
      createWithQuota: async () => null,
      findByIdForUser: async () => null,
      recoverOrphans: async () => 0,
    },
    executor: { execute: async () => ({ status: 'SUCCESS', results: [] }) },
  } as any)

  await manager.runExecution(
    {
      id: 'exec-1',
      automationId: 'auto-1',
      userId: 'user-1',
      rootOccurrenceKey: 'sched:1',
      definitionSnapshot: { actions: [], conditions: [] },
      context: {},
      attempt: 1,
      maxAttempts: 3,
      scheduledFor: now,
    },
    now,
  )

  assert.equal(completed.length, 1)
  // O claim incrementa a tentativa: a tentativa esperada é a seguinte.
  assert.equal(completed[0].expectedAttempt, 2)
})

/* -------------------------------------------------------------------------- */
/* 6. Status visual do push na tela de detalhe                                 */
/* -------------------------------------------------------------------------- */

test('detalhe da execução expõe o status real do efeito push (SENT/DELIVERED)', async () => {
  const db: any = {
    automationExecution: {
      findFirst: async () => ({
        id: 'exec-1',
        status: 'SUCCESS',
        actions: [{ id: 'act-1', effectKey: 'k-1', type: 'SEND_PUSH', status: 'SUCCESS' }],
      }),
      findUnique: async () => ({ id: 'exec-1' }),
    },
    automationActionEffect: {
      findMany: async () => [{ effectKey: 'k-1', status: 'SENT' }],
    },
  }
  const repo = new AutomationExecutionRepository(db)
  const detail = await repo.findByIdForUser('exec-1', 'user-1')
  assert.ok(detail)

  // `pushStatus` é acrescentado pela junção com a tabela de efeitos.
  const action = detail.actions[0] as any
  assert.equal(action.pushStatus, 'SENT')
})

test('a listagem do histórico resolve o status do push de toda a página em UMA consulta', async () => {
  let effectQueries = 0
  const db: any = {
    automationExecution: {
      findMany: async () => [
        {
          id: 'exec-1',
          actions: [{ id: 'act-1', effectKey: 'k-1', type: 'SEND_PUSH', status: 'SUCCESS' }],
        },
        {
          id: 'exec-2',
          actions: [{ id: 'act-2', effectKey: 'k-2', type: 'SEND_PUSH', status: 'SUCCESS' }],
        },
      ],
    },
    automationActionEffect: {
      findMany: async () => {
        effectQueries += 1
        return [
          { effectKey: 'k-1', status: 'SENT' },
          { effectKey: 'k-2', status: 'DELIVERED' },
        ]
      },
    },
  }
  const repo = new AutomationExecutionRepository(db)
  const list = await repo.findManyForUser('user-1', { skip: 0, take: 20 })

  assert.equal(effectQueries, 1, 'a página inteira deve ser resolvida com uma única consulta')
  assert.equal((list[0].actions[0] as any).pushStatus, 'SENT')
  assert.equal((list[1].actions[0] as any).pushStatus, 'DELIVERED')
})

/* -------------------------------------------------------------------------- */
/* 7. Retenção não pode apagar trabalho pendente nem idempotência viva          */
/* -------------------------------------------------------------------------- */

test('retenção expira apenas execuções terminais, preservando PENDING, RUNNING e retries', async () => {
  const queries: any[] = []
  const db: any = {
    automationExecution: {
      findMany: async (args: any) => {
        queries.push(args)
        return []
      },
    },
    automationActionEffect: {
      findMany: async () => [],
    },
  }

  await new AutomationExecutionRepository(db).deleteExpired(new Date('2026-09-14T12:00:00Z'), 25)

  assert.equal(queries.length, 1)
  assert.deepEqual(queries[0].where.status, { in: ['SUCCESS', 'FAILED', 'SKIPPED', 'CANCELLED'] })
  assert.deepEqual(queries[0].where.createdAt, { lt: new Date('2026-09-14T12:00:00Z') })
})

test('retenção preserva efeito antigo ainda referenciado por um replay recente', async () => {
  const effectDeletes: any[] = []
  const db: any = {
    automationExecution: {
      findMany: async () => [{ id: 'exec-expirada' }],
      deleteMany: async () => ({ count: 1 }),
    },
    automationExecutionAction: {
      findMany: async (args: any) => {
        // A primeira consulta descobre os efeitos candidatos; a segunda,
        // depois da remoção do histórico expirado, encontra o replay recente.
        if (args.where.executionId) return [{ effectKey: 'auto:root:acao' }]
        return [{ effectKey: 'auto:root:acao' }]
      },
    },
    automationActionEffect: {
      findMany: async () => [{ id: 'effect-antigo', effectKey: 'auto:root:acao' }],
      deleteMany: async (args: any) => {
        effectDeletes.push(args)
        return { count: 1 }
      },
    },
  }

  await new AutomationExecutionRepository(db).deleteExpired(new Date('2026-09-14T12:00:00Z'), 25)

  assert.equal(
    effectDeletes.length,
    0,
    'apagar esse efeito permitiria que um replay repetisse uma ação já aplicada',
  )
})

test('retenção remove por effectKey apenas os efeitos sem referência restante, nunca por id', async () => {
  // Cenário da auditoria: uma limpeza que apagasse efeitos antigos diretamente
  // pelo `id` levaria junto o efeito de um replay recente. Aqui coexistem uma
  // chave viva (referenciada por um replay) e uma chave realmente órfã.
  const effectDeletes: any[] = []
  const db: any = {
    automationExecution: {
      findMany: async () => [{ id: 'exec-expirada' }],
      deleteMany: async () => ({ count: 1 }),
    },
    automationExecutionAction: {
      findMany: async (args: any) => {
        if (args.where.executionId) {
          return [{ effectKey: 'auto:root:replay' }, { effectKey: 'auto:root:orfa' }]
        }
        // Depois da remoção do histórico expirado, só o replay recente resta.
        return [{ effectKey: 'auto:root:replay' }]
      },
    },
    automationActionEffect: {
      // Efeitos antigos COM `id` expostos: qualquer limpeza por `createdAt`
      // encontraria os dois, inclusive o que ainda é referenciado.
      findMany: async () => [
        { id: 'effect-replay', effectKey: 'auto:root:replay' },
        { id: 'effect-orfa', effectKey: 'auto:root:orfa' },
      ],
      deleteMany: async (args: any) => {
        effectDeletes.push(args)
        return { count: 1 }
      },
    },
  }

  await new AutomationExecutionRepository(db).deleteExpired(new Date('2026-09-14T12:00:00Z'), 25)

  assert.equal(effectDeletes.length, 1, 'apenas a chave órfã pode ser removida')
  assert.deepEqual(effectDeletes[0].where, { effectKey: { in: ['auto:root:orfa'] } })
  assert.equal(effectDeletes[0].where.id, undefined, 'a exclusão não pode ser feita por id')
  assert.ok(
    !JSON.stringify(effectDeletes).includes('auto:root:replay'),
    'o efeito do replay recente precisa sobreviver à retenção',
  )
})

test('retenção não remove efeito quando o histórico expirado não foi apagado (corrida de status)', async () => {
  // Se o DELETE do histórico não remover nada (a linha mudou de status entre a
  // seleção e a remoção), as ações continuam existindo — logo nenhum efeito
  // pode ser considerado órfão neste ciclo.
  const effectDeletes: any[] = []
  const db: any = {
    automationExecution: {
      findMany: async () => [{ id: 'exec-expirada' }],
      deleteMany: async () => ({ count: 0 }),
    },
    automationExecutionAction: {
      findMany: async () => [{ effectKey: 'auto:root:acao' }],
    },
    automationActionEffect: {
      findMany: async () => [{ id: 'effect-antigo', effectKey: 'auto:root:acao' }],
      deleteMany: async (args: any) => {
        effectDeletes.push(args)
        return { count: 1 }
      },
    },
  }

  const removed = await new AutomationExecutionRepository(db).deleteExpired(
    new Date('2026-09-14T12:00:00Z'),
    25,
  )

  assert.equal(effectDeletes.length, 0, 'a ação ainda existe, então a idempotência precisa ficar')
  assert.equal(removed, 0)
})

test('índice de retenção é aditivo e acompanha status + createdAt da consulta', () => {
  const fs = require('node:fs')
  const path = require('node:path')
  const schema = fs.readFileSync(path.resolve(__dirname, '../../../prisma/schema.prisma'), 'utf8')
  const migration = fs.readFileSync(
    path.resolve(
      __dirname,
      '../../../prisma/migrations/20261213000000_add_automation_retention_index/migration.sql',
    ),
    'utf8',
  )

  assert.match(schema, /@@index\(\[status, createdAt\]\)/)
  assert.match(
    migration,
    /CREATE INDEX "automation_executions_status_createdAt_idx" ON "automation_executions"\("status", "createdAt"\);/,
  )
  assert.doesNotMatch(migration, /DROP\s|ALTER\s|TRUNCATE\s|DELETE\s|UPDATE\s/i)
})

/* -------------------------------------------------------------------------- */
/* 8. Falha do ticker externo precisa deixar o job vermelho                     */
/* -------------------------------------------------------------------------- */

test('workflow falha em erro HTTP ou de transporte sem expor o segredo', () => {
  const fs = require('node:fs')
  const path = require('node:path')
  const workflow = fs.readFileSync(
    path.resolve(__dirname, '../../../.github/workflows/automation-ticker.yml'),
    'utf8',
  )

  assert.match(workflow, /if ! status=\$\(curl[\s\S]*?\)/, 'curl precisa ter a falha de transporte verificada')
  const httpFailure = workflow.match(/if \[ "\$status" != "200" \]; then([\s\S]*?)\n\s*fi/)
  assert.ok(httpFailure, 'bloco de resposta HTTP não-200 não encontrado')
  assert.match(httpFailure[1], /::error::/)
  assert.match(httpFailure[1], /exit 1/)
  assert.doesNotMatch(httpFailure[1], /exit 0/)
  assert.match(workflow, /- cron: '\*\/5 \* \* \* \*'/)
  assert.doesNotMatch(workflow, /echo[^\n]*\$TICKER_SECRET|set -x/)
})
