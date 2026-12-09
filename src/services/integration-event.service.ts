import { randomUUID } from 'node:crypto'
import type { Prisma } from '@prisma/client'
import { IntegrationEventRepository } from '../repositories/integration-event.repository'
import type { IntegrationName, IntegrationOperation, IntegrationEventStatus } from '../types/integration-event.types'

const repo = new IntegrationEventRepository()

/** Limite de `errorMessage` — nunca armazenar erro bruto/stack trace completo (Bloco 24 da arquitetura). */
const ERROR_MESSAGE_MAX_LENGTH = 2000

/**
 * Chaves cujo VALOR nunca deve ser persistido, em nenhuma profundidade de
 * `metadata` — casa por nome de chave (case-insensitive), não por
 * conteúdo, então é barata e previsível de auditar. Cobre os segredos
 * óbvios listados no Bloco 23 da arquitetura.
 */
const SENSITIVE_KEY_PATTERN = /password|senha|token|secret|api[_-]?key|authorization|cookie/i

/** Profundidade máxima de recursão em `metadata` — proteção simples contra objeto absurdamente aninhado, não um limite de negócio. */
const METADATA_MAX_DEPTH = 6

type JsonPrimitive = string | number | boolean | null
type JsonValue = JsonPrimitive | JsonValue[] | { [key: string]: JsonValue }

/**
 * Remove recursivamente qualquer chave que pareça segredo (por nome, não
 * por conteúdo — ver `SENSITIVE_KEY_PATTERN`) de um objeto de metadata
 * antes de qualquer escrita. Funções, `undefined` e símbolos são
 * descartados silenciosamente (não são serializáveis em JSON de
 * qualquer forma). Não é um sistema de DLP — é uma barreira simples e
 * previsível, testável por chave conhecida (ver
 * integration-event.service.test.ts).
 */
function sanitizeMetadata(value: unknown, depth = 0): JsonValue | undefined {
  if (depth > METADATA_MAX_DEPTH) return undefined
  if (value === null) return null
  if (Array.isArray(value)) {
    const sanitizedArray = value
      .map((item) => sanitizeMetadata(item, depth + 1))
      .filter((item): item is JsonValue => item !== undefined)
    return sanitizedArray
  }
  if (typeof value === 'object') {
    const out: { [key: string]: JsonValue } = {}
    for (const [key, v] of Object.entries(value as Record<string, unknown>)) {
      if (SENSITIVE_KEY_PATTERN.test(key)) continue
      const sanitized = sanitizeMetadata(v, depth + 1)
      if (sanitized !== undefined) out[key] = sanitized
    }
    return out
  }
  if (typeof value === 'string' || typeof value === 'number' || typeof value === 'boolean') return value
  return undefined
}

function truncateErrorMessage(message?: string | null): string | null {
  if (!message) return null
  return message.length > ERROR_MESSAGE_MAX_LENGTH ? message.slice(0, ERROR_MESSAGE_MAX_LENGTH) : message
}

/**
 * Correção final — limite de um `Int` de 32 bits do Postgres/Prisma
 * (`attemptNumber`/`durationMs` são ambos `Int`, não `BigInt`). Validar
 * só `< 1`/`< 0` não bastava: um `Int` do Postgres estoura acima disso,
 * e nada impedia `1.5`, `NaN` ou `Infinity` de chegar ao `repo.create`
 * antes desta correção.
 */
const INT32_MAX = 2147483647

function isValidInt32InRange(value: number, min: number): boolean {
  return Number.isInteger(value) && value >= min && value <= INT32_MAX
}

/**
 * Correção pós-auditoria — resolve o `correlationId` sem NUNCA alterar um
 * valor fornecido pelo chamador. `trim()` é usado só para decidir se há
 * conteúdo (uma string vazia ou só de espaços é tratada como "não
 * fornecida" e gera um novo UUID) — o valor efetivamente persistido é
 * sempre `input.correlationId` cru, nunca o resultado do `trim()`.
 */
function resolveCorrelationId(provided?: string): string {
  if (provided !== undefined && provided.trim().length > 0) return provided
  return randomUUID()
}

export interface RecordIntegrationEventInput {
  /** Dono humano do evento, quando já se souber a quem pertence. Ausente = evento de sistema. */
  userId?: string | null
  /**
   * Correção pós-auditoria — tipado estritamente pelo catálogo
   * conhecido (`IntegrationName`/`IntegrationOperation`), não mais
   * `IntegrationName | string` (que equivalia semanticamente a
   * `string`, eliminando a segurança do catálogo nos chamadores
   * TypeScript). O banco (`IntegrationEvent.integration`/`operation`)
   * continua `String` livre — só a assinatura deste método ficou mais
   * estrita; uma integração nova entra no catálogo TypeScript
   * (`src/types/integration-event.types.ts`) quando existir de verdade,
   * sem exigir migration.
   */
  integration: IntegrationName
  operation: IntegrationOperation
  status: IntegrationEventStatus
  /** Se ausente/vazio/só espaços, um novo `crypto.randomUUID()` é gerado. Se fornecido com conteúdo, é preservado EXATAMENTE (sem trim). */
  correlationId?: string
  idempotencyKey?: string | null
  /** Deve ser um inteiro finito entre 1 e 2147483647 (padrão 1) — qual tentativa da operação (mesma correlationId) esta chamada representa. */
  attemptNumber?: number
  /** Quando informado, deve ser um inteiro finito entre 0 e 2147483647. */
  durationMs?: number | null
  errorCode?: string | null
  errorMessage?: string | null
  metadata?: Record<string, unknown> | null
}

export class IntegrationEventService {
  /**
   * Registra uma tentativa de integração JÁ CONCLUÍDA — uma única
   * escrita, nunca seguida de update. `IntegrationEvent` é append-only
   * por desenho: o modelo não tem `PENDING`/`PROCESSING` (ver
   * `types/integration-event.types.ts`), então não existe um "abrir
   * evento" separado de "fechar evento" — o chamador só registra depois
   * de já saber o resultado (SUCCESS ou FAILURE). Isso simplifica o
   * contrato desta fase (sem necessidade de guardar/repassar um eventId
   * para uma segunda chamada) e evita o risco de eventos "presos" em
   * PENDING para sempre — um risco real que só voltaria a existir se uma
   * fase futura reintroduzir um estado intermediário persistido, o que
   * deve ser uma decisão consciente de modelo, não um acidente de uso.
   *
   * Best-effort (Bloco 4.4 da arquitetura): esta fase não instrumenta
   * nenhum fluxo real ainda, então a política de "nunca derrubar o hot
   * path" será exercitada de fato só na 6.2.9 (piloto SDR) — aqui só
   * preparamos o método para ser chamado dentro de um `try/catch` que o
   * futuro chamador decide não deixar propagar.
   *
   * Lança `{ statusCode: 400, message }` (mesmo formato de erro já usado
   * em todo o projeto, reconhecido pelo `errorHandler.ts` existente)
   * quando `attemptNumber`/`durationMs` não forem inteiros finitos
   * dentro da faixa de um `Int` de 32 bits (`attemptNumber >= 1`,
   * `durationMs >= 0`, ambos `<= 2147483647`) — validação previsível na
   * borda do domínio, antes de qualquer chamada ao repository. `1.5`,
   * `NaN` e `Infinity` são rejeitados pelo mesmo motivo que `0`/valores
   * negativos: nenhum deles é um `Int` do Postgres válido.
   */
  async record(input: RecordIntegrationEventInput) {
    const attemptNumber = input.attemptNumber ?? 1
    if (!isValidInt32InRange(attemptNumber, 1)) {
      throw { statusCode: 400, message: 'attemptNumber deve ser um número inteiro entre 1 e 2147483647' }
    }
    if (input.durationMs !== undefined && input.durationMs !== null && !isValidInt32InRange(input.durationMs, 0)) {
      throw { statusCode: 400, message: 'durationMs deve ser um número inteiro entre 0 e 2147483647' }
    }

    const correlationId = resolveCorrelationId(input.correlationId)
    const sanitizedMetadata = input.metadata ? sanitizeMetadata(input.metadata) : undefined

    return repo.create({
      userId: input.userId ?? null,
      integration: input.integration,
      operation: input.operation,
      status: input.status,
      correlationId,
      idempotencyKey: input.idempotencyKey ?? null,
      attemptNumber,
      durationMs: input.durationMs ?? null,
      errorCode: input.errorCode ?? null,
      errorMessage: truncateErrorMessage(input.errorMessage),
      // Correção pós-auditoria — nunca forçar `null` dentro de
      // `Prisma.InputJsonValue` (esse tipo não inclui `null`). Quando não
      // há metadata sanitizada, o campo é OMITIDO (`undefined`), não
      // forçado a `null` via cast.
      metadata:
        sanitizedMetadata === undefined || sanitizedMetadata === null
          ? undefined
          : (sanitizedMetadata as Prisma.InputJsonValue),
    })
  }

  async findById(id: string) {
    return repo.findById(id)
  }
}
