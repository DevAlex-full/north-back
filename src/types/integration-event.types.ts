/**
 * Fase 6.2.2 — Catálogos da fundação de eventos de integração.
 *
 * O banco usa `String` livre (sem enum nativo do Prisma), conforme a
 * convenção já adotada em todo o schema. Estes catálogos existem para dar
 * autocomplete e checagem de tipo no TypeScript — e para permitir, em uma
 * fase futura, rejeitar valores desconhecidos na fronteira de API.
 */

/** Sistemas de origem/destino conhecidos. */
export const INTEGRATION_NAMES = [
  'NORTH_SDR',
  'NORTH_RADAR',
  'NORTH_MESSENGER',
  'N8N',
  'EXTERNAL_API',
  /** Fase 7.1.9 — eventos de domínio emitidos pelo próprio North. */
  'NORTH_APP',
] as const

export type IntegrationName = (typeof INTEGRATION_NAMES)[number]

export function isIntegrationName(value: string): value is IntegrationName {
  return (INTEGRATION_NAMES as readonly string[]).includes(value)
}

/** Operações de negócio known para o North. */
export const INTEGRATION_OPERATIONS = [
  'INGEST_LEAD',
  /** Fase 7.1.9 — eventos de domínio que podem disparar automações. */
  'TASK_COMPLETED',
  'LEAD_CREATED',
  /** Recibo interno: o poller de automações já despachou este evento. */
  'AUTOMATION_DISPATCHED',
] as const

/** Integração usada pelos eventos de domínio do próprio app. */
export const DOMAIN_EVENT_INTEGRATION = 'NORTH_APP' as const

/** Operação do recibo de despacho — o que impede o poller de reler o mesmo evento. */
export const DOMAIN_EVENT_DISPATCHED_OPERATION = 'AUTOMATION_DISPATCHED' as const

export type IntegrationOperation = (typeof INTEGRATION_OPERATIONS)[number]

export function isIntegrationOperation(value: string): value is IntegrationOperation {
  return (INTEGRATION_OPERATIONS as readonly string[]).includes(value)
}

/**
 * Status de um evento de integração.
 *
 * `SUCCESS`/`FAILURE` apenas: o modelo é append-only e cada linha registra
 * uma tentativa JÁ CONCLUÍDA — não existem estados `PENDING`/`PROCESSING`
 * nesta fundação.
 */
export const INTEGRATION_EVENT_STATUSES = ['SUCCESS', 'FAILURE'] as const

export type IntegrationEventStatus = (typeof INTEGRATION_EVENT_STATUSES)[number]

export function isIntegrationEventStatus(value: string): value is IntegrationEventStatus {
  return (INTEGRATION_EVENT_STATUSES as readonly string[]).includes(value)
}
