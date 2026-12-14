/**
 * Fase 7.1 — configuração do motor de automações.
 *
 * Módulo próprio (e não `env.ts`) de propósito: NENHUMA variável aqui é
 * obrigatória. O processo continua subindo sem nenhuma delas — sem o
 * segredo interno, o endpoint do ticker responde 503, e sem o token da
 * Expo o envio de push é marcado como FAILED (sem derrubar as demais
 * ações). Isso também mantém os testes independentes de secrets.
 *
 * Valores NUNCA são logados.
 */
function intFromEnv(name: string, fallback: number): number {
  const raw = process.env[name]
  if (!raw) return fallback
  const parsed = Number(raw)
  return Number.isFinite(parsed) && parsed > 0 ? Math.floor(parsed) : fallback
}

export const automationConfig = {
  /** Máximo de automações ATIVAS por usuário (cota verificada sob lock por usuário). */
  get maxActiveAutomations(): number {
    return intFromEnv('AUTOMATION_MAX_ACTIVE_AUTOMATIONS', 50)
  },
  /** Máximo de execuções por usuário por dia civil (America/Sao_Paulo). */
  get maxExecutionsPerDay(): number {
    return intFromEnv('AUTOMATION_MAX_EXECUTIONS_PER_DAY', 200)
  },
  /** Retenção do histórico de execuções e efeitos (dias). */
  get retentionDays(): number {
    return intFromEnv('AUTOMATION_RETENTION_DAYS', 90)
  },
  /** Intervalo do ticker interno do processo (milissegundos). */
  get tickerIntervalMs(): number {
    return intFromEnv('AUTOMATION_TICKER_INTERVAL_MS', 60_000)
  },
  /** Tamanho do lote por passada do ticker — lotes pequenos por causa do pool de 1 conexão. */
  get tickerBatchSize(): number {
    return intFromEnv('AUTOMATION_TICKER_BATCH_SIZE', 25)
  },
  /** Execução RUNNING há mais tempo que isso é considerada órfã (processo morreu). */
  get orphanTimeoutMs(): number {
    return intFromEnv('AUTOMATION_ORPHAN_TIMEOUT_MS', 5 * 60_000)
  },
  /** Envio push em SENDING há mais tempo que isso vira AMBIGUOUS (não é reenviado). */
  get pushAmbiguousTimeoutMs(): number {
    return intFromEnv('AUTOMATION_PUSH_AMBIGUOUS_TIMEOUT_MS', 10 * 60_000)
  },
  /** Timeout das chamadas HTTP à Expo (envio e receipts) — evita tick pendurado. */
  get pushTimeoutMs(): number {
    return intFromEnv('AUTOMATION_PUSH_TIMEOUT_MS', 10_000)
  },
  /** Backoff exponencial base entre tentativas (milissegundos). */
  get retryBaseDelayMs(): number {
    return intFromEnv('AUTOMATION_RETRY_BASE_DELAY_MS', 60_000)
  },
  /** Tamanho do lote do poller de eventos de domínio. */
  get eventBatchSize(): number {
    return intFromEnv('AUTOMATION_EVENT_BATCH_SIZE', 25)
  },
}

/** Segredo do endpoint interno do ticker — lido sob demanda e nunca logado. */
export function getAutomationTickerSecret(): string | undefined {
  const secret = process.env.AUTOMATION_TICKER_SECRET
  return secret && secret.trim().length >= 16 ? secret : undefined
}

/** Token de acesso da Expo (opcional; sem ele o envio push falha de forma controlada). */
export function getExpoAccessToken(): string | undefined {
  const token = process.env.EXPO_ACCESS_TOKEN
  return token && token.trim().length > 0 ? token : undefined
}

export const EXPO_PUSH_URL = process.env.EXPO_PUSH_URL ?? 'https://exp.host/--/api/v2/push/send'
export const EXPO_RECEIPTS_URL = process.env.EXPO_RECEIPTS_URL ?? 'https://exp.host/--/api/v2/push/getReceipts'
