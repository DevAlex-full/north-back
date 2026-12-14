import {
  EXPO_PUSH_URL,
  EXPO_RECEIPTS_URL,
  automationConfig,
  getExpoAccessToken,
} from '../../config/automation.config'

/**
 * Fase 7.1.8 — push via Expo usando `fetch` nativo (sem dependência nova).
 *
 * Semântica de status (fixada por teste):
 * - `SENT`      → a Expo ACEITOU o envio e devolveu ticket. NÃO é entrega.
 * - `DELIVERED` → só após receipt "ok" (ver `PushReceiptService`).
 * - `FAILED`    → a Expo respondeu com erro explícito (reenviável).
 * - `AMBIGUOUS` → a rede falhou no meio do caminho (resultado desconhecido;
 *                 o efeito NÃO é reenviado automaticamente).
 */

export interface PushMessage {
  title: string
  body: string
}

export type PushResult =
  | { status: 'SENT'; ticketId?: string }
  | { status: 'FAILED'; error: string }
  | { status: 'AMBIGUOUS' }
  | { status: 'NO_DEVICES' }
  | { status: 'DISABLED' }

export interface PushTokenRepositoryLike {
  findActiveForUser(userId: string): Promise<Array<{ token: string }>>
  deactivateInvalidTokens(tokens: string[]): Promise<unknown>
  areNotificationsEnabled(userId: string): Promise<boolean>
}

export interface ExpoPushSenderDeps {
  tokenRepository: PushTokenRepositoryLike
  fetchImpl: typeof fetch
  pushUrl: string
  getAccessToken: () => string | undefined
  /** Timeout da chamada HTTP (ms). Sem timeout, uma conexão travada segura o tick. */
  timeoutMs?: number
}

function buildHeaders(accessToken?: string): Record<string, string> {
  const headers: Record<string, string> = {
    'Content-Type': 'application/json',
    Accept: 'application/json',
  }
  if (accessToken) headers.Authorization = `Bearer ${accessToken}`
  return headers
}

export class ExpoPushSender {
  constructor(private readonly deps: ExpoPushSenderDeps) {}

  async send(userId: string, message: PushMessage): Promise<PushResult> {
    const enabled = await this.deps.tokenRepository.areNotificationsEnabled(userId)
    if (!enabled) return { status: 'DISABLED' }

    const devices = await this.deps.tokenRepository.findActiveForUser(userId)
    if (devices.length === 0) return { status: 'NO_DEVICES' }

    const payload = devices.map((device) => ({
      to: device.token,
      sound: 'default',
      title: message.title,
      body: message.body,
      data: { source: 'automation' },
    }))

    let response: Response
    try {
      response = await this.deps.fetchImpl(this.deps.pushUrl, {
        method: 'POST',
        headers: buildHeaders(this.deps.getAccessToken()),
        body: JSON.stringify(payload),
        signal: AbortSignal.timeout(this.deps.timeoutMs ?? automationConfig.pushTimeoutMs),
      })
    } catch {
      // Falha de rede ou timeout: não sabemos se a Expo enfileirou a mensagem.
      return { status: 'AMBIGUOUS' }
    }

    if (!response.ok) {
      // 5xx pode ter enfileirado antes de falhar → ambíguo. 4xx é recusa
      // explícita → falha.
      if (response.status >= 500) return { status: 'AMBIGUOUS' }
      return { status: 'FAILED', error: `Expo respondeu HTTP ${response.status}` }
    }

    const body: any = await response.json().catch(() => null)
    const results: any[] = Array.isArray(body?.data) ? body.data : []

    const invalidTokens: string[] = []
    let firstError: string | null = null
    let ticketId: string | undefined

    results.forEach((result, index) => {
      if (result?.status === 'ok') {
        if (!ticketId && result.id) ticketId = result.id
        return
      }
      const error = result?.details?.error ?? result?.message ?? 'erro desconhecido da Expo'
      if (!firstError) firstError = error
      if (error === 'DeviceNotRegistered' && devices[index]) {
        invalidTokens.push(devices[index].token)
      }
    })

    if (invalidTokens.length > 0) {
      await this.deps.tokenRepository.deactivateInvalidTokens(invalidTokens)
    }

    if (firstError) return { status: 'FAILED', error: firstError }
    if (ticketId) return { status: 'SENT', ticketId }
    return { status: 'FAILED', error: 'Resposta da Expo sem resultado interpretável' }
  }
}

export interface PushReceiptServiceDeps {
  executionRepository: {
    findEffectsByStatus(status: string, take: number): Promise<Array<{ effectKey: string; result?: any }>>
    completePushEffect(
      effectKey: string,
      status: string,
      result?: any,
      errorMessage?: string | null,
    ): Promise<unknown>
  }
  fetchImpl: typeof fetch
  receiptsUrl: string
  getAccessToken: () => string | undefined
  /** Timeout da chamada HTTP (ms). */
  timeoutMs?: number
}

/**
 * Confirma entrega dos pushes enviados (SENT → DELIVERED/FAILED).
 *
 * Roda periodicamente pelo ticker; apenas efeitos com ticket conhecido
 * são consultados. Um erro de rede aqui NÃO muda o estado do efeito — o
 * push continua SENT (não entregue, mas também não falhado).
 */
export class PushReceiptService {
  constructor(private readonly deps: PushReceiptServiceDeps) {}

  async syncReceipts(limit = 25): Promise<number> {
    const effects = await this.deps.executionRepository.findEffectsByStatus('SENT', limit)
    const pending = effects.filter((effect) => effect?.result?.ticketId)
    if (pending.length === 0) return 0

    const ids = pending.map((effect) => effect.result.ticketId as string)

    let body: any
    try {
      const response = await this.deps.fetchImpl(this.deps.receiptsUrl, {
        method: 'POST',
        headers: buildHeaders(this.deps.getAccessToken()),
        body: JSON.stringify({ ids }),
        signal: AbortSignal.timeout(this.deps.timeoutMs ?? automationConfig.pushTimeoutMs),
      })
      if (!response.ok) return 0
      body = await response.json()
    } catch {
      return 0
    }

    let synced = 0
    for (const effect of pending) {
      const receipt = body?.data?.[effect.result.ticketId]
      if (!receipt) continue
      if (receipt.status === 'ok') {
        await this.deps.executionRepository.completePushEffect(effect.effectKey, 'DELIVERED', {
          ticketId: effect.result.ticketId,
        })
        synced += 1
      } else {
        await this.deps.executionRepository.completePushEffect(
          effect.effectKey,
          'FAILED',
          { ticketId: effect.result.ticketId },
          receipt.message ?? 'Receipt da Expo com status diferente de ok',
        )
        synced += 1
      }
    }
    return synced
  }
}

/** Dependências padrão (produção). */
export function createExpoPushSender(tokenRepository: PushTokenRepositoryLike): ExpoPushSender {
  return new ExpoPushSender({
    tokenRepository,
    fetchImpl: fetch,
    pushUrl: EXPO_PUSH_URL,
    getAccessToken: getExpoAccessToken,
    timeoutMs: automationConfig.pushTimeoutMs,
  })
}

export function createPushReceiptService(
  executionRepository: PushReceiptServiceDeps['executionRepository'],
): PushReceiptService {
  return new PushReceiptService({
    executionRepository,
    fetchImpl: fetch,
    receiptsUrl: EXPO_RECEIPTS_URL,
    getAccessToken: getExpoAccessToken,
    timeoutMs: automationConfig.pushTimeoutMs,
  })
}
