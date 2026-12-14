/**
 * Fase 7.1 — snapshot imutável da definição de uma automação.
 *
 * Vive em módulo próprio (e não no execution-manager) porque tanto o
 * agendador quanto o poller de eventos precisam dele: importá-lo do
 * manager criaria um ciclo execution-manager ↔ event-poller.
 */
export function buildDefinitionSnapshot(automation: any) {
  return {
    timezone: automation?.timezone ?? 'America/Sao_Paulo',
    name: automation?.name ?? '',
    triggers: (automation?.triggers ?? []).map((trigger: any) => ({
      id: trigger.id,
      type: trigger.type,
      config: trigger.config,
      isActive: trigger.isActive,
    })),
    conditions: (automation?.conditions ?? []).map((condition: any) => ({
      id: condition.id,
      order: condition.order,
      type: condition.type,
      config: condition.config,
      negate: condition.negate,
    })),
    actions: (automation?.actions ?? []).map((action: any) => ({
      id: action.id,
      order: action.order,
      type: action.type,
      config: action.config,
      isActive: action.isActive,
    })),
  }
}
