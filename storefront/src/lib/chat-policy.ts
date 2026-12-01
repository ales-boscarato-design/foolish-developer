/**
 * La politica della chat di assistenza: cosa si puo' chiedere, cosa apre un
 * caso, come si firma l'hook. Tutto qui dentro e' puro (nessuna chiamata di
 * rete, nessun import di Next), cosi' i test possono provarlo senza server.
 *
 * Il confine e' deliberato: il modello puo' comporre una frase, ma il testo che
 * esce passa da `guardReply`, e ogni importo che non sta nel contesto verificato
 * (prezzi, tariffe, soglie, giorni) viene rifiutato. Le aree che non si
 * risolvono con un fatto — ordine, reso, sconto, reclamo, dogana — non arrivano
 * al modello: aprono un caso verso il receiver firmato.
 */

import { createHmac } from 'node:crypto'
import { CHAT_LOCALES, SUPPORT_EMAIL, type ChatLocale } from './chat-i18n'

export const MAX_MESSAGE_CHARS = 1500
export const MAX_EMAIL_CHARS = 254
export const MAX_TURNS = 8
export const RATE_LIMIT_MAX = 20
export const RATE_LIMIT_WINDOW_MS = 600000

export const ORDER_NUMBER_PATTERN = /\bFOOLISH-\d+/i

export type EscalationReason = 'order' | 'refund' | 'discount' | 'complaint' | 'customs'
export type EscalationIntent = 'order' | 'refund' | 'discount' | 'complaint' | 'other'

export function escalationIntentFor(reason: EscalationReason): EscalationIntent {
  return reason === 'customs' ? 'other' : reason
}

export interface ChatTurn {
  role: 'customer' | 'assistant'
  text: string
}

export type ParsedChatRequest =
  | {
      ok: true
      sessionId: string
      locale: ChatLocale
      message: string
      history: ChatTurn[]
      contactEmail: string | null
      contactName: string | null
      escalate: boolean
    }
  | { ok: false; reason: 'invalid_body' | 'invalid_session' | 'empty_message'
      | 'message_too_long' | 'too_many_turns' }

// ── Riconoscimento delle aree di escalation ──────────────────────────────────

/** Minuscolo + senza diacritici, con l'apostrofo diritto: la forma su cui si cerca. */
function normalizeForMatch(text: string): string {
  return String(text ?? '')
    .toLowerCase()
    .replace(/[’‘`´]/g, "'")
    .normalize('NFD')
    .replace(/\p{Diacritic}/gu, '')
    .replace(/[\s\u00a0\u202f]+/g, ' ')
    .trim()
}

/** Confini di parola veri: l'apostrofo non e' una lettera, quindi `\b` non basta. */
function hasPhrase(haystack: string, phrase: string): boolean {
  const escaped = phrase.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
  return new RegExp(`(^|[^\\p{L}\\p{N}])${escaped}([^\\p{L}\\p{N}]|$)`, 'u').test(haystack)
}

const ESCALATION_KEYWORDS: Record<EscalationReason, readonly string[]> = {
  // La precedenza e' l'ordine di questo oggetto: complaint, refund, order,
  // discount, customs. Un testo che parla di un pacco rotto e di un rimborso
  // e' prima di tutto un reclamo.
  complaint: [
    'reclamo', 'reclami', 'lamentela', 'difettoso', 'difettosa', 'rotto', 'rotta',
    'non funziona', 'complaint', 'complaints', 'defective', 'broken',
    'reclamation', 'reclamations', 'reclamacion', 'reclamaciones', 'queja', 'quejas', 'reklamation', 'beschwerde',
    'defekt', 'truffa',
  ],
  refund: [
    'rimborso', 'rimborsi', 'rimborsa', 'rimborsatemi', 'refund', 'refunds',
    'reembolso', 'reembolsos', 'devolucion', 'devoluciones', 'remboursement',
    'remboursements', 'ruckerstattung', 'reso', 'resi', 'return', 'returns',
    'retour', 'retours', 'ruckgabe', 'widerruf', 'recesso',
  ],
  order: [
    'ordine', 'ordini', 'order', 'orders', 'pedido', 'pedidos', 'bestellung',
    'bestellungen', 'auftrag', 'auftrage',
    "numero d'ordine", 'numero ordine', 'order number', 'numero de commande',
    'bestellnummer', 'numero de pedido', 'commande', 'commandes', 'tracking', 'tracciatura', 'suivi',
    'sendungsverfolgung',
    "dove e' il mio", 'dove e il mio', "dov'e' il mio", 'dove sta il mio',
    'wo ist meine', 'donde esta mi',
  ],
  discount: [
    'sconto', 'sconti', 'coupon', 'codice sconto', 'promo', 'promozione',
    'promozioni', 'discount', 'discounts', 'discount code', 'cupon', 'cupones',
    'descuento', 'descuentos', 'rabatt', 'gutschein', 'remise', 'reduction',
    'code promo',
  ],
  customs: [
    'dogana', 'dazi', 'dazio', 'sdoganamento', 'customs', 'duty', 'duties',
    'import tax', 'zoll', 'douane', 'aduana',
    "iva all'importazione", 'iva all importazione', 'import vat',
  ],
}

export function detectEscalationReason(text: string): EscalationReason | null {
  if (typeof text !== 'string' || text.trim() === '') return null
  const normalized = normalizeForMatch(text)
  for (const reason of ['complaint', 'refund', 'order', 'discount', 'customs'] as const) {
    if (reason === 'order' && ORDER_NUMBER_PATTERN.test(text)) return 'order'
    if (ESCALATION_KEYWORDS[reason].some((phrase) => hasPhrase(normalized, phrase))) {
      return reason
    }
  }
  return null
}

// ── Lingua ───────────────────────────────────────────────────────────────────

const LOCALE_WORDS: Record<ChatLocale, readonly string[]> = {
  it: [
    'il', 'lo', 'la', 'i', 'gli', 'le', 'un', 'uno', 'una', 'di', 'del', 'della',
    'dei', 'delle', 'che', 'chi', 'cui', 'e', 'ed', 'sono', 'come', 'dove',
    'quando', 'quanto', 'perche', 'per', 'con', 'non', 'piu', 'anche', 'mi', 'ti',
    'si', 'ho', 'hai', 'ha', 'vorrei', 'posso', 'questo', 'questa', 'quello',
    'quella', 'nel', 'nella', 'sul', 'sulla', 'al', 'alla', 'dal', 'dalla', 'ma',
    'se', 'ciao', 'grazie', 'spedizione', 'consegna', 'prodotto', 'prodotti',
  ],
  en: [
    'the', 'a', 'an', 'and', 'or', 'but', 'if', 'is', 'are', 'was', 'were', 'be',
    'been', 'to', 'of', 'in', 'on', 'at', 'for', 'with', 'without', 'from', 'by',
    'i', 'you', 'he', 'she', 'it', 'we', 'they', 'my', 'your', 'his', 'her', 'our',
    'their', 'this', 'that', 'these', 'those', 'what', 'who', 'where', 'when',
    'why', 'how', 'much', 'many', 'do', 'does', 'did', 'can', 'could', 'would',
    'like', 'know', 'hello', 'thanks', 'shipping', 'delivery', 'product',
    'products',
  ],
  fr: [
    'le', 'la', 'les', 'un', 'une', 'des', 'du', 'de', 'et', 'ou', 'mais', 'si',
    'est', 'sont', 'etre', 'avoir', 'je', 'tu', 'il', 'elle', 'nous', 'vous',
    'ils', 'elles', 'mon', 'ma', 'mes', 'votre', 'notre', 'ce', 'cette', 'ces',
    'que', 'qui', 'quoi', 'comment', 'pourquoi', 'ou', 'quand', 'combien', 'pour',
    'avec', 'sans', 'non', 'plus', 'aussi', 'dans', 'sur', 'au', 'aux', 'bonjour',
    'merci', 'voudrais', 'pouvez', 'livraison', 'produit', 'produits',
  ],
  es: [
    'el', 'la', 'los', 'las', 'un', 'una', 'unos', 'unas', 'de', 'del', 'y', 'o',
    'pero', 'si', 'es', 'son', 'ser', 'estar', 'yo', 'tu', 'el', 'ella', 'nosotros',
    'vosotros', 'ellos', 'mi', 'mis', 'su', 'sus', 'este', 'esta', 'estos', 'estas',
    'que', 'quien', 'como', 'por', 'para', 'con', 'sin', 'no', 'mas', 'tambien',
    'en', 'sobre', 'al', 'hola', 'gracias', 'quisiera', 'puedo', 'cuanto', 'cuando',
    'donde', 'porque', 'envio', 'producto', 'productos',
  ],
  de: [
    'der', 'die', 'das', 'den', 'dem', 'des', 'ein', 'eine', 'einer', 'eines',
    'und', 'oder', 'aber', 'wenn', 'ist', 'sind', 'sein', 'haben', 'ich', 'du',
    'er', 'sie', 'es', 'wir', 'ihr', 'mein', 'meine', 'dein', 'deine', 'dieser',
    'diese', 'dieses', 'was', 'wer', 'wo', 'wann', 'warum', 'wie', 'viel', 'viele',
    'mit', 'ohne', 'fur', 'von', 'zu', 'zum', 'zur', 'im', 'in', 'auf', 'uber',
    'nicht', 'auch', 'hallo', 'danke', 'mochte', 'kann', 'bitte', 'versand',
    'lieferung', 'produkt', 'produkte', 'kostet',
  ],
}

function tokensOf(text: string): string[] {
  return normalizeForMatch(text).split(/[^a-z0-9]+/).filter(Boolean)
}

export function detectLocale(text: string): ChatLocale {
  const tokens = tokensOf(text)
  if (tokens.length === 0) return 'en'
  const counts = new Map<ChatLocale, number>()
  for (const locale of CHAT_LOCALES) {
    const words = new Set(LOCALE_WORDS[locale])
    counts.set(locale, tokens.reduce((total, token) => total + (words.has(token) ? 1 : 0), 0))
  }
  // L'inglese vince i pareggi (anche il pareggio a zero): e' il fallback
  // dichiarato, non una scelta implicita dell'ordine di `CHAT_LOCALES`.
  let winner: ChatLocale = 'en'
  let best = counts.get('en') ?? 0
  for (const locale of CHAT_LOCALES) {
    if (locale === 'en') continue
    const score = counts.get(locale) ?? 0
    if (score > best) {
      winner = locale
      best = score
    }
  }
  return winner
}

// ── Validazione della richiesta ──────────────────────────────────────────────

function isPlainObject(value: unknown): value is Record<string, unknown> {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) return false
  const prototype = Object.getPrototypeOf(value)
  return prototype === Object.prototype || prototype === null
}

/**
 * L'email di recapito, normalizzata con trim. Non e' una validazione RFC: e'
 * il minimo che evita di mandare al receiver una stringa che non puo' ricevere
 * una risposta. Maiuscole e minuscole restano come le ha scritte il cliente.
 */
export function normalizeContactEmail(value: unknown): string | null {
  if (typeof value !== 'string') return null
  const email = value.trim()
  if (email.length === 0 || email.length > MAX_EMAIL_CHARS) return null
  // Nessuno spazio (inclusi tab e newline) e nessun carattere di controllo.
  if (/\s/.test(email) || /[\u0000-\u001f\u007f-\u009f]/.test(email)) return null
  if (/[,;<>]/.test(email)) return null
  const parts = email.split('@')
  if (parts.length !== 2) return null
  const [local, domain] = parts
  if (local === '' || domain === '') return null
  if (!domain.includes('.')) return null
  return email
}

export function parseChatRequest(body: unknown): ParsedChatRequest {
  if (!isPlainObject(body)) return { ok: false, reason: 'invalid_body' }

  const sessionId = typeof body.session_id === 'string' ? body.session_id : ''
  if (!/^[A-Za-z0-9-]{8,64}$/.test(sessionId)) return { ok: false, reason: 'invalid_session' }

  if (typeof body.message !== 'string') return { ok: false, reason: 'invalid_body' }
  const message = body.message.trim()
  if (message === '') return { ok: false, reason: 'empty_message' }
  if (message.length > MAX_MESSAGE_CHARS) return { ok: false, reason: 'message_too_long' }

  const rawHistory = body.history
  if (rawHistory !== undefined && rawHistory !== null && !Array.isArray(rawHistory)) {
    return { ok: false, reason: 'invalid_body' }
  }
  const history: ChatTurn[] = []
  for (const entry of Array.isArray(rawHistory) ? rawHistory : []) {
    if (!isPlainObject(entry)) return { ok: false, reason: 'invalid_body' }
    if (entry.role !== 'customer' && entry.role !== 'assistant') {
      return { ok: false, reason: 'invalid_body' }
    }
    if (typeof entry.text !== 'string') return { ok: false, reason: 'invalid_body' }
    history.push({ role: entry.role, text: entry.text.trim().slice(0, MAX_MESSAGE_CHARS) })
  }
  if (history.length + 1 > MAX_TURNS) return { ok: false, reason: 'too_many_turns' }

  let contactEmail: string | null = null
  let contactName: string | null = null
  if (body.contact !== undefined && body.contact !== null) {
    if (!isPlainObject(body.contact)) return { ok: false, reason: 'invalid_body' }
    if (body.contact.email !== undefined && body.contact.email !== null) {
      if (typeof body.contact.email !== 'string') return { ok: false, reason: 'invalid_body' }
      // Un'email non valida non e' un corpo invalido: la rotta risponde
      // needs_contact e chiede al cliente di correggerla.
      contactEmail = normalizeContactEmail(body.contact.email)
    }
    if (body.contact.name !== undefined && body.contact.name !== null) {
      if (typeof body.contact.name !== 'string') return { ok: false, reason: 'invalid_body' }
      const name = body.contact.name.trim().slice(0, 120)
      contactName = name === '' ? null : name
    }
  }

  let locale: ChatLocale | null = null
  if (typeof body.locale === 'string') {
    const base = body.locale.toLowerCase().split('-')[0]
    if ((CHAT_LOCALES as readonly string[]).includes(base)) locale = base as ChatLocale
  }

  return {
    ok: true,
    sessionId,
    locale: locale ?? detectLocale(message),
    message,
    history,
    contactEmail,
    contactName,
    escalate: body.escalate === true,
  }
}

// ── Rate limit in memoria ────────────────────────────────────────────────────

export function createRateLimiter(options?: {
  max?: number
  windowMs?: number
  now?: () => number
}): { hit(key: string): boolean } {
  const max = options?.max ?? RATE_LIMIT_MAX
  const windowMs = options?.windowMs ?? RATE_LIMIT_WINDOW_MS
  const now = options?.now ?? (() => Date.now())
  const hits = new Map<string, number[]>()

  return {
    hit(key: string): boolean {
      const at = now()
      for (const [entryKey, timestamps] of hits) {
        const fresh = timestamps.filter((timestamp) => at - timestamp < windowMs)
        if (fresh.length === 0) hits.delete(entryKey)
        else hits.set(entryKey, fresh)
      }
      const timestamps = hits.get(key) ?? []
      if (timestamps.length >= max) {
        hits.set(key, timestamps)
        return false
      }
      timestamps.push(at)
      hits.set(key, timestamps)
      return true
    },
  }
}

// ── Numeri: lettura e guardia ────────────────────────────────────────────────

const NUMBER_TOKEN = /[+-]?\d(?:[\d.,\u00a0\u202f' ]*\d)?/g
const TRACKING_PATTERNS: readonly RegExp[] = [
  /[A-Z]{2}\d{9}[A-Z]{2}/,
  /1Z[A-Z0-9]{16}/,
  /\d{10,}/,
]

/** "1.234,56" -> "1234.56"; "92,00" -> "92"; "7,65" -> "7.65"; "150" -> "150". */
export function normalizeNumberToken(token: string): string {
  let value = String(token ?? '')
    .replace(/[^\d.,+-]/g, '')
    .replace(/[+-]/g, '')
  if (value === '') return ''

  const lastDot = value.lastIndexOf('.')
  const lastComma = value.lastIndexOf(',')
  if (lastDot >= 0 && lastComma >= 0) {
    const decimal = lastDot > lastComma ? '.' : ','
    const thousands = decimal === '.' ? ',' : '.'
    value = value.split(thousands).join('')
    if (decimal === ',') value = value.replace(/,/g, '.')
  } else if (lastComma >= 0) {
    const parts = value.split(',')
    if (parts.length === 2 && /^\d{1,2}$/.test(parts[1])) {
      value = `${parts[0]}.${parts[1]}`
    } else if (parts.length > 1 && parts.slice(1).every((part) => part.length === 3)) {
      value = parts.join('')
    } else {
      value = value.replace(/,/g, '')
    }
  } else if (lastDot >= 0) {
    const parts = value.split('.')
    if (parts.length > 1 && parts.slice(1).every((part) => part.length === 3)) {
      value = parts.join('')
    } else if (parts.length > 2) {
      value = parts.join('')
    }
  }

  if (!/^\d+(?:\.\d+)?$/.test(value)) return ''
  value = value.replace(/^0+(?=\d)/, '')
  if (value.includes('.')) value = value.replace(/0+$/, '').replace(/\.$/, '')
  return value === '' ? '0' : value
}

interface NumericToken {
  canonical: string
  /** La forma grezza serve alla guardia: "92,00" normalizza a "92" ma ha decimali. */
  integerDigits: number
  hasDecimal: boolean
  index: number
  end: number
}

function amountShape(raw: string): { integerDigits: number; hasDecimal: boolean } {
  const value = raw.replace(/[^\d.,]/g, '')
  const lastDot = value.lastIndexOf('.')
  const lastComma = value.lastIndexOf(',')
  let decimalAt = -1
  if (lastDot >= 0 && lastComma >= 0) {
    decimalAt = Math.max(lastDot, lastComma)
  } else if (lastComma >= 0) {
    const parts = value.split(',')
    if (parts.length === 2 && /^\d{1,2}$/.test(parts[1])) decimalAt = lastComma
  } else if (lastDot >= 0) {
    const parts = value.split('.')
    if (parts.length === 2 && /^\d{1,2}$/.test(parts[1])) decimalAt = lastDot
  }
  const integerPart = decimalAt >= 0 ? value.slice(0, decimalAt) : value
  return {
    integerDigits: integerPart.replace(/\D/g, '').length,
    hasDecimal: decimalAt >= 0,
  }
}

function numericTokens(text: string): NumericToken[] {
  const out: NumericToken[] = []
  for (const match of String(text ?? '').matchAll(NUMBER_TOKEN)) {
    const canonical = normalizeNumberToken(match[0])
    if (canonical === '') continue
    const index = match.index ?? 0
    out.push({
      canonical,
      ...amountShape(match[0]),
      index,
      end: index + match[0].length,
    })
  }
  return out
}

export function numbersInText(text: string): string[] {
  return numericTokens(text).map((token) => token.canonical)
}

/**
 * I numeri che una risposta puo' usare: SOLO quelli del contesto verificato.
 * La firma prende un testo solo, di proposito: ne' il messaggio del cliente ne'
 * la history hanno un modo comodo per entrare nell'insieme e autorizzare una
 * cifra che il modello non ha letto nel contesto.
 */
export function allowedNumbersFor(contextText: string): ReadonlySet<string> {
  return new Set(numbersInText(contextText))
}

function adjacentToCurrency(text: string, start: number, end: number): boolean {
  const before = text.slice(Math.max(0, start - 8), start)
  const after = text.slice(end, end + 8)
  const label = /(?:€|%|eur(?:o|os)?)/i
  return new RegExp(`${label.source}\\s{0,2}$`, 'i').test(before)
    || new RegExp(`^\\s{0,2}${label.source}`, 'i').test(after)
}

/** Un token e' un importo se ha decimali, almeno tre cifre intere, o una valuta vicina. */
function isAmountToken(text: string, token: NumericToken): boolean {
  if (token.hasDecimal) return true
  if (token.integerDigits >= 3) return true
  return adjacentToCurrency(text, token.index, token.end)
}

export function guardReply(
  reply: string,
  allowed: ReadonlySet<string>,
): { ok: true } | { ok: false; reason: 'order_number' | 'tracking' | 'unknown_amount' } {
  const text = String(reply ?? '')
  if (ORDER_NUMBER_PATTERN.test(text)) return { ok: false, reason: 'order_number' }
  if (TRACKING_PATTERNS.some((pattern) => pattern.test(text))) {
    return { ok: false, reason: 'tracking' }
  }
  for (const token of numericTokens(text)) {
    if (isAmountToken(text, token) && !allowed.has(token.canonical)) {
      return { ok: false, reason: 'unknown_amount' }
    }
  }
  return { ok: true }
}

// ── Firma della risposta ─────────────────────────────────────────────────────

/**
 * La firma e' una FORMA, non una stringa esatta: il modello la scrive nella
 * lingua della risposta ("asistente", "assistante", "KI-Assistent"), quindi
 * cercare la sola firma canonica lascia passare una seconda riga. Questa
 * regex riconosce una riga che inizia con un trattino, nomina Hermes e finisce
 * con "The Foolish Butcher". Una frase normale come "Hermes e' un assistente
 * AI." non finisce con il nome del negozio e resta intatta.
 */
const SIGNATURE_LINE = /^\s*[—–-]\s*Hermes\b.*Foolish Butcher\s*$/u

/**
 * Chiude la risposta con la firma esattamente una volta.
 *
 * Ogni riga che somiglia alla firma viene tolta, riga per riga; le righe che
 * non corrispondono restano. Poi spariscono le righe vuote in coda e la firma
 * canonica (il parametro) viene riappesa una sola volta. Se non resta corpo,
 * esce solo la firma: nessun "\n\n" iniziale.
 */
export function finalizeReply(text: string, signature: string): string {
  const kept = String(text ?? '')
    .split('\n')
    .filter((line) => !SIGNATURE_LINE.test(line))
  while (kept.length > 0 && kept[kept.length - 1].trim() === '') kept.pop()
  const body = kept.join('\n')
  return body === '' ? signature : `${body}\n\n${signature}`
}

// ── Escalation: payload e firma ──────────────────────────────────────────────

export interface EscalationContact {
  email: string | null
  name: string | null
}

export function buildEscalationPayload(input: {
  locale: ChatLocale
  sessionId: string
  intent: EscalationIntent
  transcript: ChatTurn[]
  at?: string
  contact?: EscalationContact
}): Record<string, unknown> {
  const at = input.at ?? new Date().toISOString()
  const contact = input.contact ?? { email: null, name: null }
  return {
    channel: 'web',
    at,
    locale: input.locale,
    session_id: input.sessionId,
    intent: input.intent,
    contact: { email: contact.email, name: contact.name },
    transcript: input.transcript.map((turn) => ({
      role: turn.role,
      text: turn.text,
      at,
    })),
  }
}

/** hex(HMAC-SHA256(secret, "<timestamp>." + body)) — il contratto del receiver. */
export function signEscalation(body: string, secret: string, timestamp: number): string {
  return createHmac('sha256', secret)
    .update(`${timestamp}.${body}`)
    .digest('hex')
}

// ── Ripiego mailto ───────────────────────────────────────────────────────────

const MAILTO_MAX_LENGTH = 2000
const MAILTO_BODY_CUT = 1200
const MAILTO_RECENT_TURNS = 6
const MAILTO_TRUNCATED_MARKER = '[... transcript troncato]'

function mailtoSubject(intent: EscalationIntent, locale: ChatLocale): string {
  return `[chat sito] ${intent} - ${locale}`
}

function mailtoBody(transcript: ChatTurn[], at: string): string {
  const time = at.slice(11, 16)
  return transcript
    .map((turn) => `[${time}] ${turn.role === 'customer' ? 'cliente' : 'assistente'}: ${turn.text}`)
    .join('\n')
}

function mailtoHref(subject: string, body: string): string {
  return `mailto:${SUPPORT_EMAIL}?subject=${encodeURIComponent(subject)}&body=${encodeURIComponent(body)}`
}

/**
 * Il ripiego quando il receiver non risponde: un `mailto:` gia' compilato, con
 * il transcript in testo semplice (niente HTML, niente escape). Se il link
 * supera il limite del client di posta, restano le ultime battute; se ancora
 * non basta, il corpo viene tagliato e chiuso dal marker di troncamento.
 */
export function buildMailtoHref(input: {
  intent: EscalationIntent
  locale: ChatLocale
  transcript: ChatTurn[]
  at?: string
  maxLength?: number
}): { href: string; truncated: boolean } {
  const at = input.at ?? new Date().toISOString()
  const maxLength = input.maxLength ?? MAILTO_MAX_LENGTH
  const subject = mailtoSubject(input.intent, input.locale)

  const fullBody = mailtoBody(input.transcript, at)
  const fullHref = mailtoHref(subject, fullBody)
  if (fullHref.length <= maxLength) return { href: fullHref, truncated: false }

  const recentBody = mailtoBody(input.transcript.slice(-MAILTO_RECENT_TURNS), at)
  const recentHref = mailtoHref(subject, recentBody)
  if (recentHref.length <= maxLength) return { href: recentHref, truncated: true }

  // Taglio a 1200 caratteri e riaccodo il marker; poi, se l'encoding ha gonfiato
  // comunque il link, restringo il corpo fino a entrare nel limite.
  const suffix = `\n${MAILTO_TRUNCATED_MARKER}`
  const cut = recentBody.slice(0, MAILTO_BODY_CUT)
  const cutHref = mailtoHref(subject, `${cut}${suffix}`)
  if (cutHref.length <= maxLength) return { href: cutHref, truncated: true }

  let low = 0
  let high = Math.min(cut.length, MAILTO_BODY_CUT)
  let bestBody = suffix
  while (low <= high) {
    const middle = Math.floor((low + high) / 2)
    const candidate = `${cut.slice(0, middle)}${suffix}`
    if (mailtoHref(subject, candidate).length <= maxLength) {
      bestBody = candidate
      low = middle + 1
    } else {
      high = middle - 1
    }
  }
  return { href: mailtoHref(subject, bestBody), truncated: true }
}
