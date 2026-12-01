/**
 * Promessa di produzione: dalla stima della coda alla riga che il cliente legge
 * e allo snapshot che si congela sull'ordine.
 *
 * PERCHE' ESISTE. La coda (`production-queue.ts` + `production-queue-service.ts`)
 * produce numeri; qui quei numeri diventano due cose diverse che devono restare
 * coerenti:
 *
 * 1. cio' che si mostra (scheda prodotto e carrello), con il ripiego esplicito
 *    quando la stima non e' disponibile;
 * 2. cio' che si congela sull'ordine al pagamento, che nessun ricalcolo
 *    successivo — nuovo carico, nuovi ordini, rimborsi — deve poter spostare.
 *
 * REGOLA D'ORO. `state: 'unavailable'` non e' "coda vuota": una data derivata da
 * zero pezzi sarebbe piu' ottimistica della realta'. Il ripiego mostra il tempo
 * base dichiarato dal prodotto e DICE che la stima puo' variare; non inventa una
 * data. Se anche il tempo base manca, non si congela nessun numero.
 *
 * Il modulo e' puro e importabile dal browser: niente accesso al CMS, all'env o
 * al database.
 */
import {
  addWorkingDays,
  PRODUCTION_BATCH_SIZE,
  type ProductionQueueUnavailable,
} from '@/lib/production-queue'
import type { ProductionEtaLine, ProductionQueueReadResult } from '@/lib/production-queue-service'

/** Versione del formato dello snapshot: cambia solo se cambia la struttura. */
export const PRODUCTION_ETA_SNAPSHOT_VERSION = 1

/**
 * Tetto di attesa per la lettura del CMS al pagamento. L'ordine e' gia' pagato:
 * la stima puo' aspettare due secondi e mezzo, non di piu'.
 */
export const PRODUCTION_ETA_FETCH_TIMEOUT_MS = 2_500

export interface ProductionEtaSnapshotLine {
  sku: string
  format: string | null
  quantity: number
  productionDays: number
  extraDays: number
  days: number
}

/**
 * Il record congelato sull'ordine. `state: 'frozen'` e' l'unico caso in cui
 * `days` e `promisedDate` esistono: un ordine senza promessa non porta numeri
 * inventati.
 */
export interface ProductionEtaSnapshot {
  version: number
  state: 'frozen' | 'unavailable'
  /** Giorni di produzione promessi (base + coda), `null` se non congelati. */
  days: number | null
  /** Data promessa della produzione, `YYYY-MM-DD`, `null` se non congelata. */
  promisedDate: string | null
  /** Giornata di produzione a cui appartiene il calcolo. */
  dayKey: string | null
  batchSize: number
  /** Giorni aggiunti dalla coda. */
  extraDays: number | null
  /** Istante del calcolo: permette di ricostruire la coda letta. */
  computedAt: string
  /** Esito del catalogo: `unavailable` = tempi base non verificati. */
  catalogState: 'ok' | 'unavailable' | 'unknown'
  /** Righe che hanno contribuito alla promessa. */
  lines: ProductionEtaSnapshotLine[]
  /**
   * SKU il cui `productionDays` non e' dichiarato dal catalogo e vale 0, come fa
   * gia' la scheda prodotto. Registrato perche' chi indaga sappia su quale
   * assunzione e' stata scritta la promessa.
   */
  productionDaysAssumedZero: string[]
  /** Perche' non e' stata congelata una promessa, quando `state` e' `unavailable`. */
  reason: string | null
}

function unavailableSnapshot(args: {
  computedAt: string
  reason: string
  catalogState: ProductionEtaSnapshot['catalogState']
  extraDays: number | null
  lines: ProductionEtaSnapshotLine[]
  dayKey: string | null
  productionDaysAssumedZero?: string[]
}): ProductionEtaSnapshot {
  return {
    version: PRODUCTION_ETA_SNAPSHOT_VERSION,
    state: 'unavailable',
    days: null,
    promisedDate: null,
    dayKey: args.dayKey,
    batchSize: PRODUCTION_BATCH_SIZE,
    extraDays: args.extraDays,
    computedAt: args.computedAt,
    catalogState: args.catalogState,
    lines: args.lines,
    productionDaysAssumedZero: args.productionDaysAssumedZero ?? [],
    reason: args.reason,
  }
}

function snapshotLines(lines: ProductionEtaLine[]): ProductionEtaSnapshotLine[] {
  return lines.map((line) => ({
    sku: line.sku,
    format: line.format,
    quantity: line.quantity,
    // `productionDays` null = il catalogo non dichiara la base. Non si congela
    // una promessa scritta su un'assunzione.
    productionDays: line.productionDays ?? 0,
    extraDays: line.extraDays,
    days: line.days,
  }))
}

/**
 * Costruisce lo snapshot da congelare sull'ordine.
 *
 * Congela solo quando la stima e' completa e i tempi base sono dichiarati dal
 * catalogo. Negli altri casi registra il motivo, senza giorni ne' data: il
 * cliente non riceve una promessa che non possiamo mantenere, e chi indaga sa
 * perche' quell'ordine non ce l'ha.
 */
export function buildProductionEtaSnapshot(args: {
  estimate: ProductionQueueReadResult | null
  now?: Date
}): ProductionEtaSnapshot {
  const computedAt = (args.now ?? new Date()).toISOString()
  const estimate = args.estimate

  if (!estimate) {
    return unavailableSnapshot({
      computedAt,
      reason: 'estimate_missing',
      catalogState: 'unknown',
      extraDays: null,
      lines: [],
      dayKey: null,
    })
  }

  if (estimate.state !== 'ok') {
    return unavailableSnapshot({
      computedAt,
      reason: `estimate_${(estimate as ProductionQueueUnavailable).reason}`,
      catalogState: 'unknown',
      extraDays: null,
      lines: [],
      dayKey: null,
    })
  }

  const lines = snapshotLines(estimate.lines)
  if (estimate.catalogState !== 'ok') {
    return unavailableSnapshot({
      computedAt,
      reason: 'catalog_unavailable',
      catalogState: 'unavailable',
      extraDays: estimate.extraDays,
      lines,
      dayKey: estimate.dayKey,
      productionDaysAssumedZero: estimate.productionDaysAssumedZero,
    })
  }

  // `productionDays` mancante vale 0, come fa gia' la scheda prodotto
  // (`productionDays ?? 0`): non si congela una promessa MIGLIORE di quella
  // mostrata. L'assunzione resta scritta nello snapshot.
  return {
    version: PRODUCTION_ETA_SNAPSHOT_VERSION,
    state: 'frozen',
    days: estimate.totalDays,
    promisedDate: addWorkingDays(estimate.dayKey, estimate.totalDays),
    dayKey: estimate.dayKey,
    batchSize: estimate.batchSize,
    extraDays: estimate.extraDays,
    computedAt: estimate.computedAt,
    catalogState: estimate.catalogState,
    lines,
    productionDaysAssumedZero: estimate.productionDaysAssumedZero,
    reason: null,
  }
}

/**
 * Cosa mostrare al cliente.
 *
 * - `estimate`: stima completa (coda + pezzi richiesti, tempi base verificati).
 * - `fallback`: la stima non c'e' (CMS giu', coda incompleta, catalogo non
 *   letto, tempi base mancanti). Si mostra il tempo base se lo si conosce —
 *   quello dichiarato dal prodotto, non un numero derivato — e si dice che la
 *   stima puo' variare. Nessuna data.
 */
export type ProductionEtaView =
  | { kind: 'estimate'; days: number; promisedDate: string }
  | { kind: 'fallback'; baseDays: number | null; reason: string | null }

/**
 * Quello che serve alla vista. E' la forma sia del risultato completo del lettore
 * sia della proiezione pubblica della rotta: la scheda prodotto e il carrello
 * ricevono gli stessi campi, quindi non possono mostrare due date diverse.
 */
export type ProductionEtaViewInput =
  | {
      state: 'ok'
      catalogState: 'ok' | 'unavailable'
      totalDays: number
      promisedProductionDate: string
      productionDaysAssumedZero: string[]
    }
  | { state: 'unavailable'; reason: string }

export function buildProductionEtaView(args: {
  estimate: ProductionEtaViewInput | null
  /** Tempi base che la pagina conosce gia' (scheda prodotto). */
  baseProductionDays?: number | null
}): ProductionEtaView {
  const fallback = (reason: string | null): ProductionEtaView => ({
    kind: 'fallback',
    baseDays: typeof args.baseProductionDays === 'number' && Number.isFinite(args.baseProductionDays)
      ? args.baseProductionDays
      : null,
    reason,
  })

  const estimate = args.estimate
  if (!estimate) return fallback('estimate_missing')
  if (estimate.state !== 'ok') return fallback(estimate.reason)
  if (estimate.catalogState !== 'ok') return fallback('catalog_unavailable')

  return {
    kind: 'estimate',
    days: estimate.totalDays,
    promisedDate: estimate.promisedProductionDate,
  }
}

/**
 * Legge la risposta della rotta (JSON non fidato) nella forma della vista.
 *
 * Un corpo inatteso non diventa una stima: `null` = "non lo so", e la vista cade
 * sul ripiego. Accettare un `totalDays` non numerico o una data non `YYYY-MM-DD`
 * significherebbe mostrare al cliente una data inventata.
 */
export function parseProductionEtaResponse(body: unknown): ProductionEtaViewInput | null {
  if (typeof body !== 'object' || body === null || Array.isArray(body)) return null
  const record = body as Record<string, unknown>

  if (record.state === 'unavailable') {
    return { state: 'unavailable', reason: typeof record.reason === 'string' ? record.reason : 'unavailable' }
  }
  if (record.state !== 'ok') return null
  if (record.catalogState !== 'ok' && record.catalogState !== 'unavailable') return null
  if (typeof record.totalDays !== 'number' || !Number.isSafeInteger(record.totalDays) || record.totalDays < 0) return null
  const promised = record.promisedProductionDate
  if (typeof promised !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(promised)) return null
  const assumedZero = record.productionDaysAssumedZero
  if (!Array.isArray(assumedZero) || assumedZero.some((entry) => typeof entry !== 'string')) return null

  return {
    state: 'ok',
    catalogState: record.catalogState,
    totalDays: record.totalDays,
    promisedProductionDate: promised,
    productionDaysAssumedZero: assumedZero as string[],
  }
}

/**
 * Formatta la data promessa (`YYYY-MM-DD`) nella lingua del cliente. La data e'
 * un giorno di calendario, non un istante: si legge in UTC per non spostarla di
 * un giorno su macchine con fuso negativo.
 */
export function formatPromisedDate(locale: string, dayKey: string): string {
  const date = new Date(`${dayKey}T00:00:00Z`)
  if (Number.isNaN(date.getTime())) throw new Error(`data non valida: ${dayKey}`)
  return new Intl.DateTimeFormat(locale, {
    day: 'numeric',
    month: 'long',
    year: 'numeric',
    timeZone: 'UTC',
  }).format(date)
}
