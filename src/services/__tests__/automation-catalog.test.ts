import { test } from 'node:test'
import assert from 'node:assert/strict'
import {
  AUTOMATION_TRIGGER_TYPES,
  AUTOMATION_CONDITION_TYPES,
  AUTOMATION_ACTION_TYPES,
  AUTOMATION_EVENTS,
  isAutomationTriggerType,
  isAutomationConditionType,
  isAutomationActionType,
} from '../../types/automation.types'
import {
  createAutomationSchema,
  updateAutomationSchema,
  automationQuerySchema,
} from '../../validators/automation.validator'
import {
  TRIGGER_REGISTRY,
  CONDITION_REGISTRY,
  ACTION_REGISTRY,
  parseTriggerConfig,
  parseConditionConfig,
  parseActionConfig,
} from '../automation/registries'

const validDefinition = {
  name: 'Rotina da manhã',
  description: 'Cria tarefa e avisa no celular',
  triggers: [
    { type: 'SCHEDULE', config: { kind: 'DAILY', time: '08:00' } },
  ],
  conditions: [
    { type: 'IS_WEEKDAY', config: { weekdays: [1, 2, 3, 4, 5] } },
    { type: 'FIELD_EQUALS', config: { path: 'event.type', value: 'TASK_COMPLETED' }, negate: true },
  ],
  actions: [
    { type: 'CREATE_TASK', config: { title: 'Revisar leads', priority: 1, dueOffsetDays: 0 } },
    { type: 'ADD_ACTIVITY_LOG', config: { title: 'Automação executada', description: 'log' } },
    { type: 'SEND_PUSH', config: { title: 'North', body: 'Bom dia' } },
  ],
}

test('catálogos são fechados e os guards rejeitam tipos desconhecidos', () => {
  assert.deepEqual([...AUTOMATION_TRIGGER_TYPES], ['SCHEDULE', 'INTERVAL', 'EVENT'])
  assert.deepEqual([...AUTOMATION_ACTION_TYPES], ['CREATE_TASK', 'ADD_ACTIVITY_LOG', 'SEND_PUSH'])
  assert.ok(AUTOMATION_CONDITION_TYPES.includes('FIELD_EQUALS'))
  assert.deepEqual([...AUTOMATION_EVENTS], ['TASK_COMPLETED', 'LEAD_CREATED'])
  assert.equal(isAutomationTriggerType('SCHEDULE'), true)
  assert.equal(isAutomationTriggerType('CRON'), false)
  assert.equal(isAutomationConditionType('RAW_SQL'), false)
  assert.equal(isAutomationActionType('CREATE_TRANSACTION'), false)
  assert.equal(isAutomationActionType('EVAL'), false)
})

test('validator aceita uma definição completa e aplica defaults', () => {
  const parsed = createAutomationSchema.parse(validDefinition)
  assert.equal(parsed.isActive, true)
  assert.equal(parsed.conditions[0].negate, false)
  assert.equal(parsed.conditions[1].negate, true)
  assert.equal(parsed.actions.length, 3)
  assert.equal(parsed.triggers[0].isActive, true)
})

test('validator preserva a ordem explícita enviada pelo app em condições e ações', () => {
  // O editor do app manda `order` para manter a sequência visual/executável.
  // Se o Zod descartar a chave, o repository grava tudo com order 0 e a ordem
  // das ações deixa de ser determinística.
  const parsed = createAutomationSchema.parse({
    ...validDefinition,
    conditions: [
      { type: 'IS_WEEKDAY', config: { weekdays: [1] }, order: 1 },
      { type: 'FIELD_EQUALS', config: { path: 'event.type', value: 'TASK_COMPLETED' }, order: 0 },
    ],
    actions: [
      { type: 'SEND_PUSH', config: { title: 'North', body: 'Bom dia' }, order: 2 },
      { type: 'CREATE_TASK', config: { title: 'Revisar leads' }, order: 0 },
      { type: 'ADD_ACTIVITY_LOG', config: { title: 'Log' }, order: 1 },
    ],
  })

  assert.deepEqual(parsed.conditions.map((condition) => condition.order), [1, 0])
  assert.deepEqual(parsed.actions.map((action) => action.order), [2, 0, 1])
})

test('validator rejeita tipos desconhecidos de gatilho, condição e ação', () => {
  for (const [key, value] of [
    ['triggers', [{ type: 'CRON', config: { expression: '* * * * *' } }]],
    ['conditions', [{ type: 'RAW_SQL', config: { query: 'select 1' } }]],
    ['actions', [{ type: 'CREATE_TRANSACTION', config: { amount: 10 } }]],
    ['actions', [{ type: 'RUN_CODE', config: { code: 'process.exit()' } }]],
  ] as const) {
    const result = createAutomationSchema.safeParse({ ...validDefinition, [key]: value })
    assert.equal(result.success, false, `${key} deveria rejeitar tipo desconhecido`)
  }
})

test('validator exige ao menos um gatilho e uma ação', () => {
  assert.equal(createAutomationSchema.safeParse({ ...validDefinition, triggers: [] }).success, false)
  assert.equal(createAutomationSchema.safeParse({ ...validDefinition, actions: [] }).success, false)
  assert.equal(createAutomationSchema.safeParse({ ...validDefinition, name: '' }).success, false)
})

test('config de agendamento valida hora, dias da semana e dia do mês', () => {
  const schedule = (config: unknown) => ({ ...validDefinition, triggers: [{ type: 'SCHEDULE', config }] })
  assert.equal(createAutomationSchema.safeParse(schedule({ kind: 'DAILY', time: '24:00' })).success, false)
  assert.equal(createAutomationSchema.safeParse(schedule({ kind: 'DAILY', time: '8h' })).success, false)
  assert.equal(createAutomationSchema.safeParse(schedule({ kind: 'WEEKLY', time: '09:30', weekdays: [] })).success, false)
  assert.equal(createAutomationSchema.safeParse(schedule({ kind: 'WEEKLY', time: '09:30', weekdays: [7] })).success, false)
  assert.equal(createAutomationSchema.safeParse(schedule({ kind: 'WEEKLY', time: '09:30', weekdays: [0, 6] })).success, true)
  assert.equal(createAutomationSchema.safeParse(schedule({ kind: 'MONTHLY', time: '07:00', day: 32 })).success, false)
  assert.equal(createAutomationSchema.safeParse(schedule({ kind: 'MONTHLY', time: '07:00', day: 31 })).success, true)
  assert.equal(createAutomationSchema.safeParse(schedule({ kind: 'CRON', time: '07:00' })).success, false)
})

test('config de intervalo e de evento são validados', () => {
  const trigger = (type: string, config: unknown) => ({ ...validDefinition, triggers: [{ type, config }] })
  assert.equal(createAutomationSchema.safeParse(trigger('INTERVAL', { every: 0, unit: 'MINUTES' })).success, false)
  assert.equal(createAutomationSchema.safeParse(trigger('INTERVAL', { every: 15, unit: 'MINUTES' })).success, true)
  assert.equal(createAutomationSchema.safeParse(trigger('INTERVAL', { every: 15, unit: 'SECONDS' })).success, false)
  assert.equal(createAutomationSchema.safeParse(trigger('EVENT', { event: 'USER_DELETED' })).success, false)
  assert.equal(createAutomationSchema.safeParse(trigger('EVENT', { event: 'LEAD_CREATED' })).success, true)
})

test('configs de ação validam campos obrigatórios e limites', () => {
  const action = (config: unknown) => ({ ...validDefinition, actions: [{ type: 'CREATE_TASK', config }] })
  assert.equal(createAutomationSchema.safeParse(action({ title: '' })).success, false)
  assert.equal(createAutomationSchema.safeParse(action({ title: 'ok', priority: 4 })).success, false)
  assert.equal(createAutomationSchema.safeParse(action({ title: 'ok', priority: 2 })).success, true)
  assert.equal(createAutomationSchema.safeParse(action({ title: 'ok', dueOffsetDays: -1 })).success, false)

  const push = (config: unknown) => ({ ...validDefinition, actions: [{ type: 'SEND_PUSH', config }] })
  assert.equal(createAutomationSchema.safeParse(push({ title: 'North' })).success, false)
  assert.equal(createAutomationSchema.safeParse(push({ title: 'North', body: 'oi' })).success, true)
})

test('path de condição não permite prototype pollution nem profundidade arbitrária', () => {
  const condition = (path: string) => ({
    ...validDefinition,
    conditions: [{ type: 'FIELD_EQUALS', config: { path, value: 1 } }],
  })
  assert.equal(createAutomationSchema.safeParse(condition('__proto__.polluted')).success, false)
  assert.equal(createAutomationSchema.safeParse(condition('constructor.prototype')).success, false)
  assert.equal(createAutomationSchema.safeParse(condition('a.b.c.d')).success, false)
  assert.equal(createAutomationSchema.safeParse(condition('event.type')).success, true)
})

test('registries cobrem todo o catálogo e validam config por tipo', () => {
  for (const type of AUTOMATION_TRIGGER_TYPES) assert.ok(TRIGGER_REGISTRY[type], `trigger ${type}`)
  for (const type of AUTOMATION_CONDITION_TYPES) assert.ok(CONDITION_REGISTRY[type], `condition ${type}`)
  for (const type of AUTOMATION_ACTION_TYPES) assert.ok(ACTION_REGISTRY[type], `action ${type}`)

  assert.deepEqual(parseTriggerConfig('SCHEDULE', { kind: 'DAILY', time: '08:00' }), { kind: 'DAILY', time: '08:00' })
  assert.throws(() => parseTriggerConfig('CRON', {}), (error: any) => error.statusCode === 400)
  assert.throws(() => parseConditionConfig('FIELD_EQUALS', { path: 'x' }), (error: any) => error.statusCode === 400)
  assert.throws(() => parseActionConfig('SEND_PUSH', { title: 'x' }), (error: any) => error.statusCode === 400)
  assert.equal(parseActionConfig('CREATE_TASK', { title: 'ok' }).priority, 2)
})

test('update usa a mesma validação estrita e query tem paginação limitada', () => {
  assert.equal(updateAutomationSchema.safeParse({ ...validDefinition, actions: [] }).success, false)
  assert.equal(updateAutomationSchema.safeParse(validDefinition).success, true)
  assert.deepEqual(automationQuerySchema.parse({}), { page: 1, limit: 20 })
  assert.equal(automationQuerySchema.safeParse({ limit: 101 }).success, false)
  assert.equal(automationQuerySchema.safeParse({ page: 0 }).success, false)
})
