/**
 * Lettore server-side della coda di produzione dei fogli.
 *
 * Il calcolo vive in `production-queue.ts` (puro, verificato con fixture): qui
 * c'e' solo la lettura dal CMS, la prova che la lettura sia completa e la
 * traduzione degli errori in `state: 'unavailable'`.
 *
 * PERCHE' ESISTE. Il modulo puro sa contare, ma non sa se l'elenco che riceve e'
 * completo. Un conteggio troncato o una risposta d'errore usati come elenco
 * completo producono una promessa piu' corta della realta': e' l'unico errore
 * che questa feature non si puo' permettere. Ogni strada che non dimostra la
 * completezza finisce in `unavailable`, mai in `extraDays = 0`.
 *
 * CHI LO CONSUMA:
 * - scheda prodotto (server component): `readProductionQueueEstimate({ skus })`
 *   con lo SKU della variante selezionata;
 * - carrello/checkout (client): `GET /api/produzione/coda?sku=...&sku=...`,
 *   che accetta lo stesso elenco di SKU (righe pack comprese: lo SKU di base lo
 *   ricava il modulo puro);
 * - creazione ordine (server): stessa funzione, per congelare la promessa.
 *
 * La lettura e' read-only: nessuna scrittura sul CMS.
 */
import { cmsServiceSecret } from '@/lib/cms-service-secret'
import {
  addWorkingDays,
  baseSkuOf,
  computeProductionEstimate,
  productionQueueDayKey,
  type ProductionQueueEstimate,
  type ProductionQueueOk,
  type ProductionQueueUnavailable,
} from '@/lib/production-queue'

/**
 * Finestra di lettura degli ordini, come superset della giornata di produzione.
 *
 * 96 ore e non 48: sabato e domenica si riportano al lunedi', quindi il lunedi'
 * alle 12:00 il bucket contiene ordini da sabato 00:00 — circa 84 ore prima.
 * Con una finestra di 48 ore quegli ordini non verrebbero letti e la stima
 * risulterebbe piu' corta della realta'. Le 96 ore coprono anche il cambio
 * ora legale/solare (una giornata dura 23 o 25 ore reali).
 */
export const PRODUCTION_QUEUE_ORDERS_WINDOW_HOURS = 96

/** Limite di una pagina Payload. Se la lettura eccede, la stima non e' disponibile. */
export const PRODUCTION_QUEUE_ORDERS_PAGE_LIMIT = 500

/** Limite del catalogo: oltre, gli SKU mancanti finiscono in `unknownPieces` (prudente). */
export const PRODUCTION_QUEUE_CATALOG_PAGE_LIMIT = 500

/** Coerenza con l'ISR del negozio (60 s). */
export const PRODUCTION_QUEUE_CACHE_TTL_MS = 60_000

/** Un CMS che non risponde non deve appendere il render della pagina. */
export const PRODUCTION_QUEUE_FETCH_TIMEOUT_MS = 5_000
/** Tetto agli SKU richiedibili in una chiamata (carrello molto grande). */
export const PRODUCTION_QUEUE_MAX_SKUS = 50

export interface ProductionQueueReaderDeps {
  /** Iniettabile nei test; default `globalThis.fetch`. */
  fetchImpl?: typeof fetch
  /** Istante di calcolo: iniettabile per rendere deterministici i confini. */
  now?: Date
  /** Default `PAYLOAD_PUBLIC_URL`, come il resto del client CMS. */
  cmsUrl?: string
  /** Default `STOREFRONT_API_SECRET` (fallback `PAYLOAD_API_SECRET`). */
  secret?: string
  /** `false` disabilita la cache in memoria (test e prima esecuzione reale). */
  useCache?: boolean
  /** Tetto di attesa per ogni lettura; il checkout lo abbassa (l'ordine e' pagato). */
  fetchTimeoutMs?: number
}

/**
 * Metadati aggiunti dal lettore, non dal calcolo puro: dicono su cosa e' stata
 * costruita la risposta, senza cambiare la formula.
 */
export interface ProductionQueueReadMetadata {
  catalogState: 'ok' | 'unavailable'
  ordersWindowHours: number
  ordersRead: number
}

/**
 * La riga che il cliente sta ordinando, con i giorni che gli competono.
 *
 * `productionDays` e' il tempo base dichiarato dal prodotto nel catalogo CMS
 * (`null` = il catalogo non lo dichiara). `days` e' la promessa di produzione di
 * QUELLA riga: base + giorni di coda. `productionDaysAssumedZero` dice, senza
 * nasconderlo, quali righe sono state stimate partendo da zero perche' il dato
 * mancava.
 */
export interface ProductionEtaLine {
  sku: string
  format: string | null
  quantity: number
  productionDays: number | null
  extraDays: number
  days: number
}

export interface ProductionEtaSummary {
  lines: ProductionEtaLine[]
  /** Promessa del carrello: il massimo fra le righe, mai la somma. */
  totalDays: number
  /** Data promessa (giorni lavorativi italiani) della produzione. */
  promisedProductionDate: string
  /** SKU senza `productionDays` nel catalogo: la base e' stata assunta 0. */
  productionDaysAssumedZero: string[]
}

export type ProductionQueueReadResult =
  | (ProductionQueueOk & ProductionQueueReadMetadata & ProductionEtaSummary)
  | ProductionQueueUnavailable

/**
 * Proiezione pubblica: e' quello che esce dall'endpoint HTTP, raggiungibile da
 * chiunque (carrello e checkout sono client-side, prima del login).
 *
 * Fuori restano `unknownSkus`, `unknownPieces`, `excludedOrders`, `loads`,
 * `extraDaysByFormat` e i metadati di lettura: dicono quali SKU sono fuori
 * catalogo, quanto lavoro c'e' in laboratorio oggi e — soprattutto — quali
 * numeri d'ordine sono stati esclusi. Sono dati operativi, non del cliente che
 * sta chiedendo la propria stima; `excludedOrders` porterebbe numeri d'ordine di
 * terzi su una rotta pubblica. Restano invece i giorni e la data promessa del
 * SUO carrello, che sono esattamente cio' che deve leggere.
 */
export type PublicProductionQueueEstimate =
  | {
      state: 'ok'
      dayKey: string
      computedAt: string
      batchSize: number
      extraDays: number
      totalDays: number
      promisedProductionDate: string
      lines: ProductionEtaLine[]
      productionDaysAssumedZero: string[]
      requested: ProductionQueueOk['requested']
      catalogState: ProductionQueueReadMetadata['catalogState']
    }
  | ProductionQueueUnavailable

export function toPublicProductionQueueEstimate(
  result: ProductionQueueReadResult,
): PublicProductionQueueEstimate {
  if (result.state !== 'ok') {
    return { state: 'unavailable', reason: result.reason, detail: result.detail }
  }
  return {
    state: 'ok',
    dayKey: result.dayKey,
    computedAt: result.computedAt,
    batchSize: result.batchSize,
    extraDays: result.extraDays,
    totalDays: result.totalDays,
    promisedProductionDate: result.promisedProductionDate,
    lines: result.lines,
    productionDaysAssumedZero: result.productionDaysAssumedZero,
    requested: result.requested,
    catalogState: result.catalogState,
  }
}

interface CachedDay {
  dayKey: string
  storedAt: number
  orders: unknown[]
  products: unknown[] | null
  catalogState: 'ok' | 'unavailable'
  productionDays: ProductionDaysIndex
}

/**
 * Cache di processo: solo letture riuscite e complete. Un errore non viene mai
 * messo in cache, altrimenti un guasto di un secondo diventerebbe un minuto di
 * "stima non disponibile" (o, peggio, un elenco parziale riusato).
 */
let cachedDay: CachedDay | null = null

/** Solo per i test: azzera la cache di processo. */
export function resetProductionQueueReadCache(): void {
  cachedDay = null
}

const QUEUE_SKU_MAX_LENGTH = 200

/**
 * Normalizza l'elenco di SKU richiesti: deduplica, conserva l'ordine e rifiuta
 * qualunque voce che non sia una stringa non vuota e ragionevole. Rifiutare e'
 * meglio che filtrare: un SKU scartato in silenzio toglierebbe un formato dal
 * calcolo e renderebbe la stima piu' corta.
 *
 * Il tetto vale sugli SKU **distinti**: 51 parametri che ripetono lo stesso SKU
 * sono una richiesta legittima da un carrello costruito male, non 51 formati.
 */
export function parseQueueSkus(
  raw: unknown,
): { ok: true; skus: string[] } | { ok: false; detail: 'sku_missing' | 'sku_invalid' | 'too_many_skus' } {
  if (!Array.isArray(raw)) return { ok: false, detail: 'sku_invalid' }
  if (raw.length === 0) return { ok: false, detail: 'sku_missing' }
  const seen = new Set<string>()
  const skus: string[] = []
  for (const candidate of raw) {
    if (typeof candidate !== 'string') return { ok: false, detail: 'sku_invalid' }
    const sku = candidate.trim()
    if (!sku || sku.length > QUEUE_SKU_MAX_LENGTH) return { ok: false, detail: 'sku_invalid' }
    if (seen.has(sku)) continue
    seen.add(sku)
    skus.push(sku)
  }
  if (skus.length === 0) return { ok: false, detail: 'sku_missing' }
  if (skus.length > PRODUCTION_QUEUE_MAX_SKUS) return { ok: false, detail: 'too_many_skus' }
  return { ok: true, skus }
}

/** Tetto ai pezzi richiesti in una singola riga: oltre non e' un ordine, e' un payload rotto. */
export const PRODUCTION_QUEUE_MAX_PIECES_PER_LINE = 100_000

/**
 * Somma i pezzi delle righe che ripetono lo stesso SKU.
 *
 * Il carrello identifica una riga con `sku + attributi selezionati`, quindi lo
 * stesso SKU puo' comparire due volte (stessa variante, attributi diversi).
 * Per la coda di produzione quelle righe sono un unico carico sullo stesso
 * formato: sommarle qui evita che un carrello legittimo arrivi al calcolo con
 * meno SKU che pezzi (che il lettore rifiuterebbe come `pieces_invalid`) e che
 * il checkout perda la promessa. L'ordine e' quello della prima occorrenza.
 */
export function sumPiecesBySku(
  skus: readonly string[],
  pieces: readonly number[],
): { skus: string[]; pieces: number[] } {
  const order: string[] = []
  const totals = new Map<string, number>()
  for (let index = 0; index < skus.length; index += 1) {
    const sku = skus[index]!.trim()
    if (!totals.has(sku)) {
      totals.set(sku, 0)
      order.push(sku)
    }
    totals.set(sku, totals.get(sku)! + (pieces[index] ?? 0))
  }
  return { skus: order, pieces: order.map((sku) => totals.get(sku)!) }
}

/**
 * Quantita' richieste, allineate per posizione a `skus`.
 *
 * `undefined` = sola coda (nessun pezzo del cliente): e' la semantica dei test
 * di contratto del lettore. La rotta HTTP non usa questo default — li' un
 * cliente che non dichiara i pezzi viene letto come 1 per riga, il minimo
 * acquistabile — cosi' nessun flusso cliente puo' descrivere una coda vuota.
 */
export function parseQueuePieces(
  raw: unknown,
  skuCount: number,
): { ok: true; pieces: number[] } | { ok: false; detail: 'pieces_invalid' } {
  if (raw === undefined || raw === null) return { ok: true, pieces: skuCount > 0 ? Array(skuCount).fill(0) : [] }
  if (!Array.isArray(raw) || raw.length !== skuCount) return { ok: false, detail: 'pieces_invalid' }
  const pieces: number[] = []
  for (const candidate of raw) {
    if (typeof candidate !== 'number' || !Number.isSafeInteger(candidate)) return { ok: false, detail: 'pieces_invalid' }
    if (candidate < 1 || candidate > PRODUCTION_QUEUE_MAX_PIECES_PER_LINE) return { ok: false, detail: 'pieces_invalid' }
    pieces.push(candidate)
  }
  return { ok: true, pieces }
}

function cmsBaseUrl(deps: ProductionQueueReaderDeps | undefined): string {
  return (deps?.cmsUrl ?? process.env.PAYLOAD_PUBLIC_URL ?? 'https://cms-production-1e56.up.railway.app')
    .replace(/\/+$/, '')
}

function unavailable(
  reason: ProductionQueueUnavailable['reason'],
  detail: string,
): ProductionQueueUnavailable {
  return { state: 'unavailable', reason, detail }
}

interface CmsListPage {
  docs: unknown[]
  totalDocs: number
  hasNextPage: boolean
}

type CmsListRead =
  | { ok: true; page: CmsListPage }
  | { ok: false; result: ProductionQueueUnavailable }

/**
 * Una lettura di lista Payload con la prova di completezza.
 *
 * `totalDocs` mancante o non coerente con `docs.length` significa che non si puo'
 * dimostrare che l'elenco sia completo: la risposta diventa `unavailable` invece
 * di un numero calcolato su un sottoinsieme.
 */
async function readCmsList(args: {
  path: string
  params: Record<string, string>
  deps: ProductionQueueReaderDeps | undefined
  label: 'orders' | 'products'
}): Promise<CmsListRead> {
  const fetchImpl = args.deps?.fetchImpl ?? globalThis.fetch
  if (typeof fetchImpl !== 'function') {
    return { ok: false, result: unavailable('cms_unavailable', `${args.label}_fetch_unavailable`) }
  }

  const secret = args.deps?.secret ?? cmsServiceSecret()
  if (!secret) {
    return { ok: false, result: unavailable('cms_unavailable', `${args.label}_secret_missing`) }
  }

  let url: URL
  try {
    url = new URL(`${cmsBaseUrl(args.deps)}/api/${args.path}`)
    for (const [key, value] of Object.entries(args.params)) url.searchParams.set(key, value)
  } catch {
    // `PAYLOAD_PUBLIC_URL` malformato (es. senza schema): anche questa e' una
    // lettura impossibile, non un'eccezione da far uscire dalla rotta.
    return { ok: false, result: unavailable('cms_unavailable', `${args.label}_url_invalid`) }
  }

  let response: Response
  try {
    response = await fetchImpl(url.toString(), {
      headers: { 'Content-Type': 'application/json', 'x-storefront-secret': secret },
      // Il caching e' gestito qui (cache di processo), non dal data cache di
      // Next: cosi' una risposta d'errore non resta appesa per 60 secondi.
      cache: 'no-store',
      signal: AbortSignal.timeout(
        typeof args.deps?.fetchTimeoutMs === 'number' && args.deps.fetchTimeoutMs > 0
          ? args.deps.fetchTimeoutMs
          : PRODUCTION_QUEUE_FETCH_TIMEOUT_MS,
      ),
    })
  } catch {
    // Niente dettaglio dell'eccezione: puo' contenere l'URL completo.
    return { ok: false, result: unavailable('cms_unavailable', `${args.label}_fetch_failed`) }
  }

  if (!response.ok) {
    return {
      ok: false,
      result: unavailable('cms_unavailable', `${args.label}_http_${response.status}`),
    }
  }

  let body: unknown
  try {
    body = await response.json()
  } catch {
    return { ok: false, result: unavailable('cms_unavailable', `${args.label}_response_not_json`) }
  }

  if (typeof body !== 'object' || body === null || Array.isArray(body)) {
    return { ok: false, result: unavailable('cms_unavailable', `${args.label}_response_invalid`) }
  }

  const record = body as Record<string, unknown>
  const docs = record.docs
  if (!Array.isArray(docs)) {
    return { ok: false, result: unavailable('cms_unavailable', `${args.label}_docs_missing`) }
  }

  const totalDocs = record.totalDocs
  if (typeof totalDocs !== 'number' || !Number.isSafeInteger(totalDocs) || totalDocs < 0) {
    // Senza `totalDocs` non c'e' modo di distinguere un elenco completo da uno
    // troncato: si fail-chiuso.
    return { ok: false, result: unavailable('incomplete_orders', `${args.label}_total_docs_missing`) }
  }

  const hasNextPage = record.hasNextPage === true
  if (hasNextPage || docs.length < totalDocs) {
    return { ok: false, result: unavailable('incomplete_orders', `${args.label}_read_truncated`) }
  }
  if (docs.length > totalDocs) {
    // Impossibile in Payload: se succede, la forma della risposta non e' quella
    // attesa e non ci si puo' fidare del conteggio.
    return { ok: false, result: unavailable('cms_unavailable', `${args.label}_docs_inconsistent`) }
  }

  return { ok: true, page: { docs, totalDocs, hasNextPage } }
}

interface CatalogRead {
  products: unknown[] | null
  catalogState: 'ok' | 'unavailable'
  productionDays: ProductionDaysIndex
}

interface ProductionDaysIndex {
  /** SKU -> tempo base valido dichiarato dal prodotto. */
  bySku: Record<string, number>
  /** SKU il cui prodotto dichiara un tempo base non valido (frazione, negativo, non finito). */
  invalidSkus: Set<string>
}

function isPlainRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

/**
 * Indice `sku -> productionDays` del prodotto. Il tempo base e' dichiarato sul
 * prodotto (`Products.productionDays`, condiviso dalle varianti), quindi si
 * propaga su ogni SKU di variante. Un valore non valido non viene inventato:
 * la riga resta senza base e il chiamante lo dichiara.
 *
 * Un campo ASSENTE (`null`/`undefined`, il default del CMS per un prodotto non
 * su ordinazione) e' "non dichiarato" e vale 0 con l'assunzione scritta. Un
 * numero dichiarato ma non intero e' invece un dato rotto: `addWorkingDays`
 * solleva su giorni frazionari, e un'eccezione qui diventava un 500 sulla rotta
 * pubblica. Questi SKU si annotano e il lettore risponde `unavailable`.
 */
function buildProductionDaysIndex(products: unknown[]): ProductionDaysIndex {
  const bySku: Record<string, number> = {}
  const invalidSkus = new Set<string>()
  for (const product of products) {
    if (!isPlainRecord(product)) continue
    if (!Array.isArray(product.variants)) continue
    const days = product.productionDays
    const declared = typeof days === 'number'
    const valid = declared && Number.isSafeInteger(days) && days >= 0

    for (const variant of product.variants) {
      if (!isPlainRecord(variant)) continue
      const sku = typeof variant.sku === 'string' ? variant.sku.trim() : ''
      if (!sku) continue
      if (declared && !valid) {
        invalidSkus.add(sku)
        continue
      }
      if (valid) bySku[sku] = days as number
    }
  }
  return { bySku, invalidSkus }
}

async function readCatalog(
  deps: ProductionQueueReaderDeps | undefined,
): Promise<CatalogRead> {
  const read = await readCmsList({
    path: 'products',
    params: {
      'where[active][equals]': 'true',
      sort: 'order',
      'depth': '0',
      limit: String(PRODUCTION_QUEUE_CATALOG_PAGE_LIMIT),
    },
    deps,
    label: 'products',
  })

  if (read.ok) {
    return {
      products: read.page.docs,
      catalogState: 'ok',
      productionDays: buildProductionDaysIndex(read.page.docs),
    }
  }

  // Un catalogo non leggibile non blocca la stima: senza indice ogni pezzo
  // finisce in `unknownPieces` e viene attribuito a ogni formato, quindi la
  // stima sale. E' prudente, ed e' l'unico ripiego ammesso dal contratto.
  console.warn('[production-queue] catalogo non leggibile, formato ignoto per ogni pezzo:', read.result.detail)
  return { products: null, catalogState: 'unavailable', productionDays: { bySku: {}, invalidSkus: new Set() } }
}

/**
 * Stima per gli SKU richiesti (scheda prodotto: uno; carrello/checkout: tutte le
 * righe), con le quantita' che il cliente sta ordinando. Non solleva mai: ogni
 * errore e' un `state: 'unavailable'` tipizzato.
 */
export async function readProductionQueueEstimate(
  args: { skus: unknown; pieces?: unknown; deps?: ProductionQueueReaderDeps },
): Promise<ProductionQueueReadResult> {
  const parsed = parseQueueSkus(args.skus)
  if (!parsed.ok) {
    return unavailable(
      'invalid_payload',
      parsed.detail === 'too_many_skus' ? 'too_many_skus' : 'skus_invalid',
    )
  }

  // Gli SKU sono deduplicati da `parseQueueSkus`, i pezzi restano allineati alle
  // righe: due righe dello stesso SKU (stesso `sku`, attributi diversi) sono un
  // unico carico sullo stesso formato, quindi i pezzi si sommano PRIMA di
  // confrontare le due liste. Senza questa somma un carrello legittimo arrivava
  // qui come `pieces_invalid` e il checkout non congelava nessuna promessa.
  const rawSkus = args.skus as string[]
  const parsedPieces = parseQueuePieces(args.pieces, rawSkus.length)
  if (!parsedPieces.ok) return unavailable('invalid_payload', parsedPieces.detail)
  const aggregated = sumPiecesBySku(rawSkus, parsedPieces.pieces)
  for (const quantity of aggregated.pieces) {
    if (!Number.isSafeInteger(quantity) || quantity < 0 || quantity > PRODUCTION_QUEUE_MAX_PIECES_PER_LINE) {
      return unavailable('invalid_payload', 'pieces_invalid')
    }
  }
  const { skus, pieces } = aggregated

  const deps = args.deps
  const now = deps?.now instanceof Date && !Number.isNaN(deps.now.getTime())
    ? deps.now
    : new Date()
  const dayKey = productionQueueDayKey(now)

  const cached = deps?.useCache === false ? null : cachedDay
  const cacheValid = cached !== null
    && cached.dayKey === dayKey
    && now.getTime() - cached.storedAt <= PRODUCTION_QUEUE_CACHE_TTL_MS

  let snapshot: CachedDay
  if (cacheValid && cached !== null) {
    snapshot = cached
  } else {
    const startedAt = new Date(now.getTime() - PRODUCTION_QUEUE_ORDERS_WINDOW_HOURS * 3_600_000)
    const ordersRead = await readCmsList({
      path: 'orders',
      params: {
        'where[createdAt][greater_than_equal]': startedAt.toISOString(),
        sort: '-createdAt',
        depth: '0',
        limit: String(PRODUCTION_QUEUE_ORDERS_PAGE_LIMIT),
      },
      deps,
      label: 'orders',
    })
    if (!ordersRead.ok) return ordersRead.result

    const catalog = await readCatalog(deps)
    snapshot = {
      dayKey,
      storedAt: now.getTime(),
      orders: ordersRead.page.docs,
      products: catalog.products,
      catalogState: catalog.catalogState,
      productionDays: catalog.productionDays,
    }
    if (deps?.useCache !== false) cachedDay = snapshot
  }

  const estimate: ProductionQueueEstimate = computeProductionEstimate({
    orders: snapshot.orders,
    products: snapshot.products,
    now,
    skus,
    pieces,
    ordersComplete: true,
  })
  if (estimate.state !== 'ok') return estimate

  // Tempo base dal catalogo + giorni di coda della riga. Il catalogo non
  // leggibile lascia `productionDays: null`: la base non si inventa.
  //
  // Un tempo base DICHIARATO ma non intero e' un dato rotto, non un'assenza:
  // `addWorkingDays` solleva su giorni frazionari e l'eccezione usciva dalla
  // rotta pubblica come 500. Qui il lettore dichiara `unavailable`, coerente con
  // il proprio contratto ("non solleva mai").
  const productionDaysAssumedZero: string[] = []
  for (const line of estimate.requested) {
    const baseSku = baseSkuOf(line.sku)
    if (snapshot.productionDays.invalidSkus.has(baseSku) || snapshot.productionDays.invalidSkus.has(line.sku)) {
      return unavailable('invalid_payload', 'production_days_invalid')
    }
  }
  const lines: ProductionEtaLine[] = estimate.requested.map((line) => {
    // Le righe pack registrano `<skuVariante>-pack-<id>`: la base sta sullo SKU
    // di variante.
    const productionDays = snapshot.productionDays.bySku[baseSkuOf(line.sku)]
      ?? snapshot.productionDays.bySku[line.sku]
      ?? null
    if (productionDays === null) productionDaysAssumedZero.push(line.sku)
    return {
      sku: line.sku,
      format: line.format,
      quantity: line.quantity,
      productionDays,
      extraDays: line.extraDays,
      days: (productionDays ?? 0) + line.extraDays,
    }
  })

  // Il carrello misto promette il massimo, mai la somma: chi aspetta il formato
  // piu' lento non aspetta due volte.
  const totalDays = lines.reduce((max, line) => Math.max(max, line.days), 0)
  // Guardia di contratto: `addWorkingDays` solleva su un numero non valido. Se
  // un giorno arrivasse qui rotto, la risposta e' `unavailable`, non un 500.
  if (!Number.isSafeInteger(totalDays) || totalDays < 0) {
    return unavailable('invalid_payload', 'total_days_invalid')
  }
  const promisedProductionDate = addWorkingDays(estimate.dayKey, totalDays)

  return {
    ...estimate,
    catalogState: snapshot.catalogState,
    ordersWindowHours: PRODUCTION_QUEUE_ORDERS_WINDOW_HOURS,
    ordersRead: snapshot.orders.length,
    lines,
    totalDays,
    promisedProductionDate,
    productionDaysAssumedZero,
  }
}
