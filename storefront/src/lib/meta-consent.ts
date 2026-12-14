/**
 * Consenso cookie di FOOLISH.
 *
 * Prima di questo modulo il sito non chiedeva nulla e la pagina privacy
 * dichiarava di non usare cookie di profilazione: era vero finche' non esisteva
 * un pixel. Con il pixel Meta quella frase diventa falsa, quindi il consenso
 * diventa la condizione di esistenza degli eventi: nessun evento parte senza
 * `marketing: true` scritto dal visitatore.
 *
 * Il cookie e' leggibile sia dal browser (per decidere se caricare il pixel) sia
 * dal server (il checkout lo allega alla sessione Stripe, cosi' il webhook sa se
 * puo' mandare la Conversions API). Il formato e' JSON codificato: senza
 * `encodeURIComponent` la virgola dentro il JSON romperebbe il cookie.
 */

export const CONSENT_COOKIE_NAME = 'foolish_consent'

/** Alza questo numero per invalidare i consensi raccolti con un testo diverso. */
export const CONSENT_VERSION = 1

/** Sei mesi: il consenso non e' eterno, e alla scadenza si richiede. */
export const CONSENT_COOKIE_MAX_AGE_SECONDS = 60 * 60 * 24 * 180

/** Evento DOM emesso quando il visitatore cambia il consenso. */
export const CONSENT_CHANGED_EVENT = 'foolish:consent-changed'

/** Evento DOM per riaprire il pannello delle preferenze da un link. */
export const CONSENT_OPEN_EVENT = 'foolish:open-consent'

export interface ConsentState {
  version: number
  /** Cookie tecnici e misurazione aggregata senza profilazione. */
  analytics: boolean
  /** Pixel Meta e Conversions API: solo se il visitatore lo accetta. */
  marketing: boolean
  /** ISO date della decisione, per poterla mostrare e per l'audit. */
  decidedAt: string
}

/** Lettura tollerante: qualunque cosa non riconosciuta vale "nessun consenso". */
export function parseConsentCookie(raw: string | null | undefined): ConsentState | null {
  if (!raw) return null

  let decoded = raw
  try {
    decoded = decodeURIComponent(raw)
  } catch {
    // Cookie scritto a mano o troncato: si tratta come assente.
    return null
  }

  let parsed: unknown
  try {
    parsed = JSON.parse(decoded)
  } catch {
    return null
  }
  if (!parsed || typeof parsed !== 'object') return null

  const record = parsed as Record<string, unknown>
  if (record.version !== CONSENT_VERSION) return null
  if (typeof record.marketing !== 'boolean' || typeof record.analytics !== 'boolean') return null

  return {
    version: CONSENT_VERSION,
    analytics: record.analytics,
    marketing: record.marketing,
    decidedAt: typeof record.decidedAt === 'string' ? record.decidedAt : '',
  }
}

/** Valore da scrivere nel cookie (`document.cookie` o `Set-Cookie`). */
export function serializeConsentCookie(
  choice: { analytics: boolean; marketing: boolean },
  now: Date = new Date(),
): string {
  const state: ConsentState = {
    version: CONSENT_VERSION,
    analytics: choice.analytics,
    marketing: choice.marketing,
    decidedAt: now.toISOString(),
  }
  return encodeURIComponent(JSON.stringify(state))
}

/** `true` solo con un consenso marketing esplicito e della versione corrente. */
export function hasMarketingConsent(raw: string | null | undefined): boolean {
  return parseConsentCookie(raw)?.marketing === true
}

/**
 * Come il consenso viaggia dentro i metadata della sessione Stripe.
 *
 * Il webhook non vede i cookie del visitatore: il consenso gli arriva dal
 * checkout come stringa. `'granted'`/`'denied'` sono i due soli valori ammessi,
 * e qualunque altra cosa (campo assente, sessione nata prima del deploy, valore
 * manomesso) vale come NEGATO.
 */
export const SESSION_CONSENT_GRANTED = 'granted'
export const SESSION_CONSENT_DENIED = 'denied'

export function sessionConsentValue(marketing: boolean): typeof SESSION_CONSENT_GRANTED | typeof SESSION_CONSENT_DENIED {
  return marketing ? SESSION_CONSENT_GRANTED : SESSION_CONSENT_DENIED
}

export function hasSessionMarketingConsent(value: string | null | undefined): boolean {
  return value === SESSION_CONSENT_GRANTED
}

/**
 * Estrae un cookie da una stringa `document.cookie` o da un header `Cookie`.
 * I cookie HttpOnly arrivano con il prefisso `#HttpOnly_` nel cookie jar di
 * curl: qui non serve, ma la ricerca per nome esatto evita di confondere
 * `foolish_consent` con un futuro `foolish_consent_v2`.
 */
export function readCookieValue(cookieHeader: string | null | undefined, name: string): string | null {
  if (!cookieHeader) return null
  for (const part of cookieHeader.split(';')) {
    const separator = part.indexOf('=')
    if (separator === -1) continue
    if (part.slice(0, separator).trim() !== name) continue
    return part.slice(separator + 1).trim()
  }
  return null
}

/** Scorciatoia per il browser: legge il consenso da `document.cookie`. */
export function readMarketingConsentFromCookieString(cookieHeader: string | null | undefined): boolean {
  return hasMarketingConsent(readCookieValue(cookieHeader, CONSENT_COOKIE_NAME))
}
