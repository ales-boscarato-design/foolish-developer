/**
 * Secondo passaggio della quota extra-UE — regole PURE, senza rete e senza React.
 *
 * Perche' esiste: la quota live di una destinazione extra-UE costa ~5 s a freddo
 * (misurato il 02/12/2026 contro il servizio: 4,53-5,08 s a freddo, 0,25 s a
 * cache calda), mentre il primo totale del checkout non deve aspettare piu' di
 * 1,5 s (decisione di Alessandro, 21/09/2026). Con un timeout di 1,5 s la quota
 * a freddo non arriva MAI: la rotta risponde con la tabella in casa
 * (`source:'price_table'`, `modes:null`) e il carrello mostra una sola opzione,
 * quindi la scelta DAP/DDP non compare.
 *
 * La soluzione non e' alzare il timeout: e' chiedere la quota UNA seconda volta
 * dopo che il primo totale e' a schermo, e mostrare la scelta solo quando la
 * quota arriva davvero. Questo modulo tiene le due decisioni che sbagliano
 * facilmente, separate dal JSX e verificabili offline:
 *
 *  1. `readQuoteResponse` — cosa si puo' MOSTRARE di una risposta della rotta:
 *     importi in centesimi interi, gettoni, e le due modalita' solo se il
 *     contratto le dichiara per intero (`parseQuoteModes`, fail-closed). Una
 *     modalita' senza `price_cents` intero non esiste, quindi non si mostra.
 *  2. `planQuoteFollowUp` — se e quando vale la pena chiedere di nuovo: una
 *     sola volta per indirizzo, solo se la prima risposta non portava le due
 *     modalita', mai su una destinazione che il negozio non vende ne' su un
 *     rate limit, e solo se resta tempo dentro il tetto.
 *
 * Nessuna promessa senza quota: se la seconda risposta non porta `modes`, il
 * carrello resta sulla tabella e la scelta non compare.
 */

import {
  IMPORT_MODES,
  parseQuoteModes,
  type ImportMode,
  type ImportModeQuote,
} from './import-mode'

/** Attesa prima del secondo passaggio, dopo la prima risposta. */
export const QUOTE_FOLLOWUP_DELAY_MS = 2_500

/**
 * Tetto complessivo del ciclo di quota, dal momento in cui la prima richiesta
 * parte: oltre, il carrello resta sulla tabella e la scelta non compare.
 *
 * La card indicava «es. 8 s» sulla base di una quota a freddo di ~5 s. Le
 * misure del 02/12/2026 sul servizio vero danno 7-10 s (tre servizi quotati in
 * parallelo, la latenza di Packlink varia): con un tetto di 8 s la scelta non
 * comparirebbe quasi mai, e il ciclo resterebbe in piedi per un risultato che
 * si scarta. Il conto del ciclo peggiore: prima richiesta a 0,6 s, prima
 * risposta entro 1,5 s (t=2,1 s), secondo passaggio a +2,5 s (t=4,6 s), che la
 * rotta tiene fino a 8 s (t=12,6 s). Il tetto a 14 s lascia ~1,4 s perche' la
 * risposta arrivi al browser invece di essere calcolata e poi buttata via. Il
 * primo totale non cambia: resta 1,5 s.
 */
export const QUOTE_FOLLOWUP_CAP_MS = 14_000

/**
 * Tempo minimo che deve restare dopo il ritardo: una richiesta che partisse a
 * 100 ms dal tetto non avrebbe spazio per una risposta e sposterebbe solo la
 * speranza, non il risultato.
 */
export const QUOTE_FOLLOWUP_MIN_WINDOW_MS = 1_000

/** Quello che la rotta ha risposto al primo passaggio (classificato). */
export type QuoteAttempt =
  /** Una quota e' arrivata: `modes` dice se portava le due modalita'. */
  | { status: 'quote'; modes: boolean }
  /** Destinazione che il negozio non vende (409 con un codice di blocco). */
  | { status: 'blocked'; code: string }
  /** Troppe richieste: un secondo passaggio sarebbe limitato comunque. */
  | { status: 'rate_limited' }
  /** Richiesta rifiutata per forma (400): ripeterla non cambia l'esito. */
  | { status: 'rejected' }
  /** Errore del negozio o di rete: vale un secondo tentativo. */
  | { status: 'unavailable' }

export type QuoteFollowUpPlan =
  | { action: 'retry'; delayMs: number }
  | {
      action: 'stop'
      reason:
        | 'modes_present'
        | 'destination_blocked'
        | 'rate_limited'
        | 'rejected'
        | 'already_retried'
        | 'budget_exhausted'
    }

/**
 * Decide il secondo passaggio. `elapsedMs` e' il tempo passato da quando la
 * prima richiesta e' partita (non dalla risposta): il tetto vale per il ciclo
 * intero, cosi' un primo tentativo lento non sposta la promessa.
 */
export function planQuoteFollowUp(input: {
  attempt: QuoteAttempt
  /** true se il secondo passaggio e' gia' stato inviato per questo indirizzo. */
  alreadyRetried: boolean
  elapsedMs: number
  delayMs?: number
  capMs?: number
  minWindowMs?: number
}): QuoteFollowUpPlan {
  const delayMs = Number.isFinite(input.delayMs)
    ? Math.max(0, Math.round(input.delayMs as number))
    : QUOTE_FOLLOWUP_DELAY_MS
  const capMs = Number.isFinite(input.capMs)
    ? Math.max(0, Math.round(input.capMs as number))
    : QUOTE_FOLLOWUP_CAP_MS
  const minWindowMs = Number.isFinite(input.minWindowMs)
    ? Math.max(0, Math.round(input.minWindowMs as number))
    : QUOTE_FOLLOWUP_MIN_WINDOW_MS

  const attempt = input.attempt
  if (attempt.status === 'quote') {
    return attempt.modes ? { action: 'stop', reason: 'modes_present' } : budgetVerdict()
  }
  if (attempt.status === 'blocked') return { action: 'stop', reason: 'destination_blocked' }
  if (attempt.status === 'rate_limited') return { action: 'stop', reason: 'rate_limited' }
  if (attempt.status === 'rejected') return { action: 'stop', reason: 'rejected' }
  return budgetVerdict()

  function budgetVerdict(): QuoteFollowUpPlan {
    // Una sola richiesta di secondo passaggio per indirizzo: mai un polling.
    if (input.alreadyRetried) return { action: 'stop', reason: 'already_retried' }
    const elapsed = Number.isFinite(input.elapsedMs) ? Math.max(0, input.elapsedMs) : capMs
    if (elapsed + delayMs + minWindowMs > capMs) {
      return { action: 'stop', reason: 'budget_exhausted' }
    }
    return { action: 'retry', delayMs }
  }
}

/** Quello che la pagina puo' mostrare di una risposta della rotta. */
export interface QuoteResponseView {
  /** Prezzo della prima modalita' acquistabile, in centesimi interi. */
  costCents: number
  verified: boolean
  token: string | null
  tokens: Partial<Record<ImportMode, string | null>>
  /** Le due modalita' dichiarate dal servizio, o `null` (una sola opzione). */
  modes: ImportModeQuote[] | null
}

/**
 * Legge la risposta della rotta con la stessa severita' del server: senza un
 * `costCents` intero e positivo non c'e' niente da mostrare, e le modalita' si
 * leggono con il parser fail-closed del contratto. Un `modes` malformato
 * diventa `null` — cioe' nessuna scelta — invece di una scelta con un prezzo
 * inventato.
 */
export function readQuoteResponse(data: unknown): QuoteResponseView | null {
  if (!data || typeof data !== 'object') return null
  const body = data as Record<string, unknown>
  const costCents = body.costCents
  if (typeof costCents !== 'number' || !Number.isSafeInteger(costCents) || costCents <= 0) return null

  const tokens: Partial<Record<ImportMode, string | null>> = {}
  const rawTokens = body.quoteTokens
  if (rawTokens && typeof rawTokens === 'object') {
    for (const mode of IMPORT_MODES) {
      const value = (rawTokens as Record<string, unknown>)[mode]
      if (typeof value === 'string') tokens[mode] = value
    }
  }

  return {
    costCents,
    verified: body.verified === true,
    token: typeof body.quoteToken === 'string' ? body.quoteToken : null,
    tokens,
    modes: parseQuoteModes(body),
  }
}
