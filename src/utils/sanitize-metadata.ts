/**
 * Fase 7.1 — sanitizador COMPARTILHADO de metadata.
 *
 * Extraído de `integration-event.service.ts` (que mantinha uma cópia
 * privada) para que o motor de automações e o histórico de eventos usem
 * exatamente a mesma barreira: nenhuma chave que pareça segredo é
 * persistida, em nenhuma profundidade.
 *
 * Comportamento idêntico ao original (o teste existente de
 * `integration-event.service` continua sendo o contrato).
 */

export type JsonPrimitive = string | number | boolean | null
export type JsonValue = JsonPrimitive | JsonValue[] | { [key: string]: JsonValue }

/**
 * Chaves cujo VALOR nunca deve ser persistido, em nenhuma profundidade de
 * `metadata` — casa por nome de chave (case-insensitive), não por
 * conteúdo, então é barata e previsível de auditar.
 */
const SENSITIVE_KEY_PATTERN = /password|senha|token|secret|api[_-]?key|authorization|cookie/i

/** Profundidade máxima de recursão em `metadata` — proteção simples contra objeto absurdamente aninhado, não um limite de negócio. */
const METADATA_MAX_DEPTH = 6

/**
 * Remove recursivamente qualquer chave que pareça segredo (por nome, não
 * por conteúdo) de um objeto de metadata antes de qualquer escrita.
 * Funções, `undefined` e símbolos são descartados silenciosamente (não são
 * serializáveis em JSON de qualquer forma).
 */
export function sanitizeMetadata(value: unknown, depth = 0): JsonValue | undefined {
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
