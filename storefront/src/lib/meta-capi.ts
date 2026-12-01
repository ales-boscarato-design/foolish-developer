/**
 * Meta Conversions API (server-side) per FOOLISH.
 *
 * Il pixel browser da solo perde gli acquisti che il browser non completa (ad
 * blocker, Safari ITP, ritorno dal redirect Stripe in un'altra scheda). La CAPI
 * manda lo stesso evento dal server, dove il pagamento e' gia' avvenuto, e Meta
 * deduplica browser e server grazie allo `event_id` condiviso.
 *
 * Tre regole non negoziabili, in quest'ordine:
 *
 *   1. **Senza consenso marketing non parte niente.** Il gate e' la prima cosa
 *      che `sendPurchaseEvent` valuta: nessuna richiesta di rete, nessun
 *      hashing, nessun log con dati del cliente.
 *   2. **Senza credenziali si salta, non si inventa.** `META_PIXEL_ID` e
 *      `META_CAPI_ACCESS_TOKEN` vivono nelle variabili d'ambiente del servizio
 *      su Railway. Assenti = evento non inviato, e lo si dice nel risultato.
 *   3. **Un guasto della CAPI non e' un guasto dell'ordine.** Il chiamante
 *      (webhook Stripe) tratta l'invio come best-effort: un timeout di Meta non
 *      deve far ritentare un pagamento gia' incassato.
 *
 * Dati personali: email, telefono, nome, citta', CAP e paese viaggiano SOLO
 * hashati in SHA-256 (e' il formato che Meta pretende per l'advanced matching).
 * IP e user agent sono gli unici campi in chiaro, e sono gli stessi che il
 * browser manda al pixel; esistono per la qualita' del match e si inviano solo
 * con consenso.
 */

import { createHash } from 'node:crypto'

import { centsToCurrencyValue, META_PURCHASE_EVENT_NAME, purchaseEventId } from './meta-events'

export const META_GRAPH_VERSION = 'v21.0'
export const META_GRAPH_ENDPOINT = `https://graph.facebook.com/${META_GRAPH_VERSION}`

/**
 * Il pixel id del browser (`NEXT_PUBLIC_META_PIXEL_ID`) e quello della CAPI
 * devono essere lo stesso dataset: due id diversi significano due pixel, e la
 * deduplica non avviene mai. I nomi restano distinti perche' il primo finisce
 * nel bundle del browser e il secondo no.
 */
export const META_PIXEL_ID_ENV = 'META_PIXEL_ID'
export const META_CAPI_TOKEN_ENV = 'META_CAPI_ACCESS_TOKEN'
export const META_TEST_EVENT_CODE_ENV = 'META_CAPI_TEST_EVENT_CODE'
export const META_BROWSER_PIXEL_ENV = 'NEXT_PUBLIC_META_PIXEL_ID'

export const META_DEFAULT_TIMEOUT_MS = 3000

export interface MetaCapiConfig {
  pixelId: string | null
  accessToken: string | null
  /** Da impostare SOLO per provare con "Test Events": non sporca le statistiche. */
  testEventCode: string | null
}

type EnvLike = Record<string, string | undefined>

function cleanEnv(value: string | undefined): string | null {
  if (typeof value !== 'string') return null
  const trimmed = value.trim()
  return trimmed === '' ? null : trimmed
}

export function readMetaCapiConfig(env: EnvLike = process.env): MetaCapiConfig {
  return {
    pixelId: cleanEnv(env[META_PIXEL_ID_ENV]),
    accessToken: cleanEnv(env[META_CAPI_TOKEN_ENV]),
    testEventCode: cleanEnv(env[META_TEST_EVENT_CODE_ENV]),
  }
}

export function metaCapiConfigured(config: MetaCapiConfig): boolean {
  return Boolean(config.pixelId && config.accessToken)
}

/* -------------------------------------------------------------------------- */
/* Normalizzazione e hashing dei dati per l'advanced matching                  */
/* -------------------------------------------------------------------------- */

export function normalizeEmail(raw: string | null | undefined): string | null {
  if (typeof raw !== 'string') return null
  const value = raw.trim().toLowerCase()
  return value === '' ? null : value
}

/** Solo cifre, con prefisso internazionale: cosi' vuole Meta. */
export function normalizePhone(raw: string | null | undefined): string | null {
  if (typeof raw !== 'string') return null
  const digits = raw.replace(/\D/g, '')
  return digits === '' ? null : digits
}

/** Nome e cognome: minuscole, senza spazi iniziali/finali. */
export function normalizeName(raw: string | null | undefined): string | null {
  if (typeof raw !== 'string') return null
  const value = raw.trim().toLowerCase()
  return value === '' ? null : value
}

/** Citta': minuscole, senza spazi, apostrofi o punteggiatura. */
export function normalizeCity(raw: string | null | undefined): string | null {
  if (typeof raw !== 'string') return null
  const value = raw.toLowerCase().replace(/[^a-z\u00c0-\u024f]/g, '')
  return value === '' ? null : value
}

/** CAP: minuscole, senza spazi (per i paesi con lettere nel codice postale). */
export function normalizePostalCode(raw: string | null | undefined): string | null {
  if (typeof raw !== 'string') return null
  const value = raw.toLowerCase().replace(/\s+/g, '')
  return value === '' ? null : value
}

/** Paese in ISO 3166-1 alpha-2 minuscolo. */
export function normalizeCountryCode(raw: string | null | undefined): string | null {
  if (typeof raw !== 'string') return null
  const value = raw.trim().toLowerCase()
  return /^[a-z]{2}$/.test(value) ? value : null
}

export function sha256Hex(value: string): string {
  return createHash('sha256').update(value, 'utf8').digest('hex')
}

export interface MetaUserDataInput {
  email?: string | null
  phone?: string | null
  firstName?: string | null
  lastName?: string | null
  city?: string | null
  postalCode?: string | null
  countryCode?: string | null
  /** `_fbp` / `_fbc`: identificatori del pixel, viaggiano in chiaro per specifica. */
  fbp?: string | null
  fbc?: string | null
  /** IP e user agent del browser: in chiaro per specifica Meta. */
  clientIp?: string | null
  userAgent?: string | null
}

/**
 * Costruisce `user_data` con i campi normalizzati e hashati. I campi assenti
 * vengono OMESSI: un hash della stringa vuota sarebbe un identificatore
 * costante condiviso da tutti i clienti senza email, cioe' rumore che peggiora
 * il match invece di migliorarlo.
 */
export function buildMetaUserData(input: MetaUserDataInput): Record<string, string> {
  const hashed: Array<[string, string | null]> = [
    ['em', normalizeEmail(input.email)],
    ['ph', normalizePhone(input.phone)],
    ['fn', normalizeName(input.firstName)],
    ['ln', normalizeName(input.lastName)],
    ['ct', normalizeCity(input.city)],
    ['zp', normalizePostalCode(input.postalCode)],
    ['country', normalizeCountryCode(input.countryCode)],
  ]

  const userData: Record<string, string> = {}
  for (const [key, value] of hashed) {
    if (value === null) continue
    userData[key] = sha256Hex(value)
  }

  // Questi tre non si hashtano: Meta li vuole cosi'.
  const fbp = input.fbp?.trim()
  if (fbp) userData.fbp = fbp
  const fbc = input.fbc?.trim()
  if (fbc) userData.fbc = fbc
  const ip = input.clientIp?.trim()
  if (ip) userData.client_ip_address = ip
  const userAgent = input.userAgent?.trim()
  if (userAgent) userData.client_user_agent = userAgent

  return userData
}

/* -------------------------------------------------------------------------- */
/* Payload                                                                     */
/* -------------------------------------------------------------------------- */

export interface MetaEventPayload {
  event_name: string
  /** Secondi epoch (Meta rifiuta i millisecondi). */
  event_time: number
  event_id: string
  action_source: 'website'
  event_source_url?: string
  user_data: Record<string, string>
  custom_data?: Record<string, unknown>
}

export interface PurchaseLine {
  sku: string
  quantity: number
  /** Prezzo unitario in valuta (euro), come lo scrive il checkout. */
  unitPriceEuros: number
}

export interface BuildPurchaseEventInput {
  orderRef: string
  valueCents: number
  currency: string
  lines: PurchaseLine[]
  sourceUrl: string
  userData: Record<string, string>
  eventTime?: number
}

export function buildPurchaseEvent(input: BuildPurchaseEventInput): MetaEventPayload {
  const value = centsToCurrencyValue(input.valueCents)
  const lines = input.lines.filter((line) => line.sku !== '')

  return {
    event_name: META_PURCHASE_EVENT_NAME,
    event_time: input.eventTime ?? Math.floor(Date.now() / 1000),
    // Lo stesso id che manda il browser: e' l'unica cosa che permette a Meta
    // di contare l'acquisto una volta sola.
    event_id: purchaseEventId(input.orderRef),
    action_source: 'website',
    event_source_url: input.sourceUrl,
    user_data: input.userData,
    custom_data: {
      currency: input.currency.toUpperCase(),
      value,
      order_id: input.orderRef,
      content_type: 'product',
      content_ids: lines.map((line) => line.sku),
      contents: lines.map((line) => ({
        id: line.sku,
        quantity: line.quantity,
        item_price: line.unitPriceEuros,
      })),
      num_items: lines.reduce((total, line) => total + line.quantity, 0),
    },
  }
}

/* -------------------------------------------------------------------------- */
/* Invio                                                                       */
/* -------------------------------------------------------------------------- */

export type MetaSendSkipReason = 'consent_denied' | 'not_configured' | 'no_events'

export interface MetaSendResult {
  status: 'sent' | 'skipped' | 'failed'
  reason?: MetaSendSkipReason
  eventsReceived?: number
  /** Messaggio d'errore gia' privo di credenziali: e' destinato ai log. */
  error?: string
}

export interface MetaLogger {
  error(message: string, ...args: unknown[]): void
}

export interface SendMetaEventsOptions {
  events: MetaEventPayload[]
  config?: MetaCapiConfig
  fetchImpl?: typeof fetch
  timeoutMs?: number
  logger?: MetaLogger
}

function describeError(error: unknown): string {
  if (error instanceof Error) return error.name === 'AbortError' ? 'timeout' : error.message
  return String(error)
}

/**
 * POST verso `/{pixel_id}/events`. Non lancia mai: il risultato dice cosa e'
 * successo, e chi chiama decide se importa. Il token viaggia nel corpo (non
 * nella query string) cosi' non finisce dentro un messaggio d'errore o in un
 * log di accesso.
 */
export async function sendMetaEvents(options: SendMetaEventsOptions): Promise<MetaSendResult> {
  const config = options.config ?? readMetaCapiConfig()
  const logger = options.logger ?? console

  if (options.events.length === 0) return { status: 'skipped', reason: 'no_events' }
  if (!metaCapiConfigured(config)) return { status: 'skipped', reason: 'not_configured' }

  const fetchImpl = options.fetchImpl ?? fetch
  const timeoutMs = options.timeoutMs ?? META_DEFAULT_TIMEOUT_MS
  const controller = new AbortController()
  const timer = setTimeout(() => controller.abort(), timeoutMs)

  try {
    const response = await fetchImpl(`${META_GRAPH_ENDPOINT}/${config.pixelId}/events`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      signal: controller.signal,
      body: JSON.stringify({
        data: options.events,
        access_token: config.accessToken,
        ...(config.testEventCode ? { test_event_code: config.testEventCode } : {}),
      }),
    })

    const text = await response.text()
    if (!response.ok) {
      logger.error(`[meta-capi] send failed status=${response.status} body=${text.slice(0, 500)}`)
      return { status: 'failed', error: `http_${response.status}` }
    }

    let eventsReceived: number | undefined
    try {
      const parsed = JSON.parse(text) as { events_received?: unknown }
      if (typeof parsed.events_received === 'number') eventsReceived = parsed.events_received
    } catch {
      // Risposta non JSON: la richiesta e' andata a buon fine, il conteggio no.
    }
    return { status: 'sent', eventsReceived }
  } catch (error) {
    const message = describeError(error)
    logger.error(`[meta-capi] send failed: ${message}`)
    return { status: 'failed', error: message }
  } finally {
    clearTimeout(timer)
  }
}

export interface SendPurchaseEventInput {
  orderRef: string
  valueCents: number
  currency: string
  lines: PurchaseLine[]
  sourceUrl: string
  userData: MetaUserDataInput
  /**
   * Consenso marketing gia' risolto dal chiamante: il webhook lo legge dai
   * metadata della sessione (`hasSessionMarketingConsent`), il browser dal
   * cookie. Qualunque valore diverso da `true` blocca l'invio.
   */
  marketingConsent: boolean
  eventTime?: number
  config?: MetaCapiConfig
  fetchImpl?: typeof fetch
  timeoutMs?: number
  logger?: MetaLogger
}

/**
 * Evento `Purchase` server-side. Il consenso si valuta PRIMA di qualunque
 * altra cosa: ne' un hash, ne' una richiesta di rete devono esistere per un
 * visitatore che non ha accettato i cookie di marketing.
 */
export async function sendPurchaseEvent(input: SendPurchaseEventInput): Promise<MetaSendResult> {
  if (input.marketingConsent !== true) {
    return { status: 'skipped', reason: 'consent_denied' }
  }

  const event = buildPurchaseEvent({
    orderRef: input.orderRef,
    valueCents: input.valueCents,
    currency: input.currency,
    lines: input.lines,
    sourceUrl: input.sourceUrl,
    eventTime: input.eventTime,
    userData: buildMetaUserData(input.userData),
  })

  return sendMetaEvents({
    events: [event],
    config: input.config,
    fetchImpl: input.fetchImpl,
    timeoutMs: input.timeoutMs,
    logger: input.logger,
  })
}
