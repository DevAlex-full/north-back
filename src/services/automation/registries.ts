import { z, ZodError } from 'zod'
import {
  AUTOMATION_TRIGGER_TYPES,
  AUTOMATION_CONDITION_TYPES,
  AUTOMATION_ACTION_TYPES,
  type AutomationTriggerType,
  type AutomationConditionType,
  type AutomationActionType,
} from '../../types/automation.types'
import {
  triggerConfigSchemas,
  conditionConfigSchemas,
  actionConfigSchemas,
} from '../../validators/automation.validator'

/**
 * Fase 7.1.3 — registries fechados.
 *
 * Um registry é a ÚNICA fonte de verdade sobre "quais tipos existem" e
 * "qual config cada um aceita". Ele não executa nada sozinho (evaluator e
 * executor vivem em módulos próprios), o que mantém a validação livre de
 * dependências de banco/rede.
 */
interface RegistryEntry<S extends z.ZodTypeAny> {
  type: string
  description: string
  configSchema: S
}

function buildRegistry<T extends string>(
  types: readonly T[],
  schemas: Record<T, z.ZodTypeAny>,
  descriptions: Record<T, string>,
): Record<T, RegistryEntry<z.ZodTypeAny>> {
  const registry = {} as Record<T, RegistryEntry<z.ZodTypeAny>>
  for (const type of types) {
    registry[type] = { type, description: descriptions[type], configSchema: schemas[type] }
  }
  return registry
}

export const TRIGGER_REGISTRY = buildRegistry(AUTOMATION_TRIGGER_TYPES, triggerConfigSchemas, {
  SCHEDULE: 'Agendamento civil (diário, semanal ou mensal) em America/Sao_Paulo',
  INTERVAL: 'Repetição a cada N minutos/horas/dias',
  EVENT: 'Evento de domínio (tarefa concluída, lead criado)',
})

export const CONDITION_REGISTRY = buildRegistry(AUTOMATION_CONDITION_TYPES, conditionConfigSchemas, {
  FIELD_EQUALS: 'Campo do contexto igual ao valor configurado',
  FIELD_NOT_EQUALS: 'Campo do contexto diferente do valor configurado',
  FIELD_CONTAINS: 'Campo textual do contexto contém o valor configurado',
  FIELD_GREATER_THAN: 'Campo numérico do contexto maior que o valor configurado',
  FIELD_LESS_THAN: 'Campo numérico do contexto menor que o valor configurado',
  IS_WEEKDAY: 'Dia civil atual está entre os dias da semana configurados',
  TIME_WINDOW: 'Horário civil atual dentro da janela configurada',
})

export const ACTION_REGISTRY = buildRegistry(AUTOMATION_ACTION_TYPES, actionConfigSchemas, {
  CREATE_TASK: 'Cria uma tarefa do usuário',
  ADD_ACTIVITY_LOG: 'Registra uma atividade (fonte AUTO) do usuário',
  SEND_PUSH: 'Envia notificação push via Expo para os dispositivos do usuário',
})

function parseConfig<T extends string>(
  registry: Record<T, RegistryEntry<z.ZodTypeAny>>,
  kind: string,
  type: string,
  config: unknown,
): any {
  const entry = (registry as Record<string, RegistryEntry<z.ZodTypeAny> | undefined>)[type]
  if (!entry) {
    throw { statusCode: 400, message: `Tipo de ${kind} desconhecido: ${type}` }
  }
  try {
    return entry.configSchema.parse(config ?? {})
  } catch (error) {
    if (error instanceof ZodError) {
      throw { statusCode: 400, message: `Configuração inválida para ${kind} ${type}` }
    }
    throw error
  }
}

export function parseTriggerConfig(type: AutomationTriggerType | string, config: unknown) {
  return parseConfig(TRIGGER_REGISTRY, 'gatilho', type, config)
}

export function parseConditionConfig(type: AutomationConditionType | string, config: unknown) {
  return parseConfig(CONDITION_REGISTRY, 'condição', type, config)
}

export function parseActionConfig(type: AutomationActionType | string, config: unknown) {
  return parseConfig(ACTION_REGISTRY, 'ação', type, config)
}
