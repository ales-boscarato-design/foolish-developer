/**
 * Serializzazione delle righe d'ordine nei metadata della sessione Stripe.
 *
 * Stripe impone un tetto di 500 caratteri PER VALORE dei metadata (e 50 chiavi
 * per sessione). Il checkout scriveva tutte le righe in un solo valore
 * `items_json`: con le etichette lunghe (kit + ricambi Infinity) bastavano
 * quattro righe distinte per superare il tetto e rifiutare il pagamento, mentre
 * il limite di prodotto (`MAX_CHECKOUT_ITEMS = 50`) resta cinquanta.
 *
 * Formato di scrittura (in ordine di preferenza):
 *
 *   1. Una sola chiave, `items_json`, con l'array completo `[{sku,qty,name,
 *      variantLabel,price}]`: e' il formato storico, byte per byte identico a
 *      quello scritto prima di questo modulo. Si usa finche' ci sta.
 *   2. Righe divise in blocchi: `items_json_1`, `items_json_2`, ... (ognuno un
 *      array JSON con la riga COMPLETA), piu' `items_json_format = 'chunks_v1'`
 *      e `items_json_chunks = <numero di blocchi>`. Il conteggio e' obbligatorio:
 *      un blocco perso o un conteggio sbagliato rende il metadata ILLEGGIBILE
 *      (fail-closed), mai una lettura parziale.
 *
 * In entrambi i casi `items_json` contiene una lista completa delle righe con
 * SKU, quantita' e prezzo: quando si usa il formato a blocchi e' una copia
 * ridotta (senza `name`/`variantLabel`) che serve ai lettori della versione
 * precedente durante un deploy graduale. Quei lettori vedono tutte le righe con
 * gli importi esatti (mai un ordine parziale o con importi inventati); perdono
 * solo le descrizioni, che il lettore nuovo prende dai blocchi.
 *
 * Se nemmeno la copia ridotta sta in un valore, la codifica restituisce `null`:
 * un carrello che non puo' essere letto in modo completo da qualunque lettore
 * vivo viene rifiutato (`Dati ordine troppo lunghi`), invece di produrre una
 * sessione che qualcuno leggera' a meta'.
 */

/** Tetto Stripe per il valore di un singolo metadata. */
export const MAX_STRIPE_METADATA_VALUE_LENGTH = 500
/** Righe distinte gestibili in un carrello (allineato a `normalizeCheckoutItems`). */
export const MAX_CHECKOUT_ITEMS = 50
export const MAX_ITEM_QUANTITY = 100
export const MAX_ITEM_PRICE_CENTS = 99_999_999

export const ITEMS_METADATA_LEGACY_KEY = 'items_json'
export const ITEMS_METADATA_FORMAT_KEY = 'items_json_format'
export const ITEMS_METADATA_CHUNK_COUNT_KEY = 'items_json_chunks'
export const ITEMS_METADATA_CHUNK_PREFIX = 'items_json_'
export const ITEMS_METADATA_FORMAT_CHUNKED = 'chunks_v1'
/** Limite di sicurezza: con 50 chiavi per sessione non si arriva mai a 20 blocchi. */
export const MAX_ITEMS_METADATA_CHUNKS = 20

const ITEM_FIELD_LIMITS = {
  sku: 100,
  productName: 120,
  variantLabel: 80,
} as const

export interface CheckoutItemsMetadataItem {
  sku: string
  qty: number
  name: string
  variantLabel: string
  /**
   * Prezzo unitario addebitato in euro: e' il valore che il checkout usa per
   * ricostruire lo shipping (`amount_total - somma righe`), quindi deve essere
   * un numero di centesimi esatto.
   */
  price: number
}

export interface EncodedCheckoutItemsMetadata {
  /** Valore della chiave storica `items_json` (sempre scritta). */
  itemsJson: string
  /** Blocchi con la riga completa; `null` quando bastano il solo `items_json`. */
  chunks: string[] | null
}

export type CheckoutItemsMetadataInvalidReason =
  | 'malformed_items'
  | 'unknown_format'
  | 'incomplete_chunks'
  | 'chunk_mismatch'

export type CheckoutItemsMetadataRead =
  | { status: 'ok'; items: CheckoutItemsMetadataItem[] }
  | { status: 'invalid'; reason: CheckoutItemsMetadataInvalidReason }

/** Qualunque oggetto che porti i metadata di una sessione Stripe (o `null`). */
export interface CheckoutMetadataSource {
  metadata?: Record<string, string | undefined> | null
}

interface SanitizeOptions {
  /**
   * `true` per le righe che stiamo per scrivere: `name` e `variantLabel` sono
   * obbligatori, come li pretende il checkout. In lettura restano facoltativi:
   * un metadata storico senza descrizioni e' leggibile, e le righe non si
   * inventano comunque (SKU, quantita' e prezzo sono obbligatori sempre).
   */
  requireDescriptions: boolean
}

function isPlainObject(value: unknown): value is Record<string, unknown> {
  if (value === null || typeof value !== 'object' || Array.isArray(value)) return false
  const prototype = Object.getPrototypeOf(value)
  return prototype === Object.prototype || prototype === null
}

function readDescription(value: unknown, maxLength: number): string | null {
  if (value === undefined || value === null) return ''
  if (typeof value !== 'string' || value.length > maxLength) return null
  return value
}

/**
 * Valida una riga e la riduce ai cinque campi del formato. Fail-closed su
 * qualunque valore che non sia esattamente rappresentabile: un prezzo con
 * rumore di virgola mobile o una quantita' non intera non diventano un importo.
 */
function sanitizeItem(value: unknown, options: SanitizeOptions): CheckoutItemsMetadataItem | null {
  if (!isPlainObject(value)) return null

  const sku = typeof value.sku === 'string' ? value.sku.trim() : ''
  if (sku.length === 0 || sku.length > ITEM_FIELD_LIMITS.sku) return null

  const qty = value.qty
  if (typeof qty !== 'number' || !Number.isSafeInteger(qty) || qty <= 0 || qty > MAX_ITEM_QUANTITY) return null

  const name = readDescription(value.name, ITEM_FIELD_LIMITS.productName)
  const variantLabel = readDescription(value.variantLabel, ITEM_FIELD_LIMITS.variantLabel)
  if (name === null || variantLabel === null) return null
  if (options.requireDescriptions && (name.trim().length === 0 || variantLabel.trim().length === 0)) return null

  const price = value.price
  if (typeof price !== 'number' || !Number.isFinite(price) || price < 0) return null
  const priceCents = Math.round(price * 100)
  if (!Number.isSafeInteger(priceCents) || priceCents > MAX_ITEM_PRICE_CENTS) return null
  if (Math.abs(price - priceCents / 100) >= 1e-8) return null

  return { sku, qty, name, variantLabel, price }
}

/** Ordine delle chiavi identico al formato storico: il caso a un valore resta byte-compatibile. */
function serializeItem(item: CheckoutItemsMetadataItem): Record<string, unknown> {
  return {
    sku: item.sku,
    qty: item.qty,
    name: item.name,
    variantLabel: item.variantLabel,
    price: item.price,
  }
}

function serializeItems(items: CheckoutItemsMetadataItem[]): string {
  return JSON.stringify(items.map(serializeItem))
}

function splitInChunks(items: CheckoutItemsMetadataItem[], maxValueLength: number): string[] | null {
  const chunks: string[] = []
  let current: CheckoutItemsMetadataItem[] = []
  for (const item of items) {
    const candidate = [...current, item]
    if (JSON.stringify(candidate.map(serializeItem)).length <= maxValueLength) {
      current = candidate
      continue
    }
    if (current.length === 0) return null // una riga da sola non entra in un valore
    chunks.push(serializeItems(current))
    current = [item]
  }
  if (current.length > 0) chunks.push(serializeItems(current))
  return chunks.length > 0 ? chunks : null
}

/**
 * Codifica le righe addebitate nei metadata di sessione. `null` significa: non
 * esiste una forma che ogni lettore vivo sappia leggere per intero — il
 * chiamante risponde 400, come prima, invece di scrivere una sessione ambigua.
 */
export function encodeCheckoutItemsMetadata(
  items: readonly CheckoutItemsMetadataItem[],
  maxValueLength: number = MAX_STRIPE_METADATA_VALUE_LENGTH,
): EncodedCheckoutItemsMetadata | null {
  if (!Array.isArray(items) || items.length === 0 || items.length > MAX_CHECKOUT_ITEMS) return null
  if (!Number.isSafeInteger(maxValueLength) || maxValueLength < 2) return null

  const normalized: CheckoutItemsMetadataItem[] = []
  for (const item of items) {
    const sanitized = sanitizeItem(item, { requireDescriptions: true })
    if (!sanitized) return null
    normalized.push(sanitized)
  }

  const full = serializeItems(normalized)
  if (full.length <= maxValueLength) return { itemsJson: full, chunks: null }

  const chunks = splitInChunks(normalized, maxValueLength)
  if (!chunks || chunks.length > MAX_ITEMS_METADATA_CHUNKS) return null

  // Copia ridotta per i lettori che conoscono solo `items_json`: tutte le righe,
  // SKU e importi esatti, senza descrizioni. Se non ci sta, il carrello viene
  // rifiutato: nessun lettore deve vedere una lista incompleta.
  const mirror = JSON.stringify(normalized.map(({ sku, qty, price }) => ({ sku, qty, price })))
  if (mirror.length > maxValueLength) return null

  return { itemsJson: mirror, chunks }
}

function parseItemsArray(raw: string, options: SanitizeOptions): CheckoutItemsMetadataItem[] | null {
  let parsed: unknown
  try {
    parsed = JSON.parse(raw)
  } catch {
    return null
  }
  if (!Array.isArray(parsed) || parsed.length > MAX_CHECKOUT_ITEMS) return null
  const items: CheckoutItemsMetadataItem[] = []
  for (const entry of parsed) {
    const sanitized = sanitizeItem(entry, options)
    if (!sanitized) return null
    items.push(sanitized)
  }
  return items
}

function readChunkCount(raw: string | undefined): number | null {
  if (typeof raw !== 'string' || !/^[1-9][0-9]?$/.test(raw)) return null
  const count = Number(raw)
  return count >= 1 && count <= MAX_ITEMS_METADATA_CHUNKS ? count : null
}

/** C'è un blocco oltre il conteggio annunciato? (chiave scritta ma non dichiarata). */
function hasUndeclaredChunk(metadata: Record<string, string | undefined>, chunkCount: number): boolean {
  return Object.keys(metadata).some((key) => {
    if (!key.startsWith(ITEMS_METADATA_CHUNK_PREFIX) || key === ITEMS_METADATA_CHUNK_COUNT_KEY) return false
    const suffix = key.slice(ITEMS_METADATA_CHUNK_PREFIX.length)
    return /^[0-9]+$/.test(suffix) && Number(suffix) > chunkCount
  })
}

/**
 * Rilegge le righe dai metadata di una sessione.
 *
 * - Formato storico (nessuna chiave di formato): un solo `items_json`.
 * - Formato a blocchi dichiarato: TUTTI i blocchi annunciati devono esistere e
 *   leggersi, nessun blocco può esistere oltre il conteggio, e le righe devono
 *   combaciare con la copia ridotta in `items_json`; ogni divergenza produce
 *   `invalid`, mai una lista parziale.
 * - Formato sconosciuto: `invalid` (fail-closed: non si interpreta a caso).
 *
 * `invalid` non inventa righe: il chiamante decide se l'ordine pagato debba
 * esistere comunque (webhook) o se l'operazione vada rifiutata (attribuzione).
 */
export function readCheckoutItemsMetadata(
  session: CheckoutMetadataSource,
): CheckoutItemsMetadataRead {
  const meta = session.metadata ?? {}
  const format = meta['items_json_format']

  if (format === undefined || format === null || format === '') {
    const legacy = meta.items_json
    if (legacy === undefined || legacy === null || legacy === '') return { status: 'ok', items: [] }
    const parsed = parseItemsArray(legacy, { requireDescriptions: false })
    return parsed ? { status: 'ok', items: parsed } : { status: 'invalid', reason: 'malformed_items' }
  }

  if (format !== ITEMS_METADATA_FORMAT_CHUNKED) return { status: 'invalid', reason: 'unknown_format' }

  const chunkCount = readChunkCount(meta['items_json_chunks'])
  if (chunkCount === null) return { status: 'invalid', reason: 'incomplete_chunks' }
  if (hasUndeclaredChunk(meta, chunkCount)) return { status: 'invalid', reason: 'incomplete_chunks' }

  const items: CheckoutItemsMetadataItem[] = []
  for (let index = 1; index <= chunkCount; index += 1) {
    const raw = meta[`${ITEMS_METADATA_CHUNK_PREFIX}${index}`]
    if (typeof raw !== 'string' || raw.length === 0) return { status: 'invalid', reason: 'incomplete_chunks' }
    if (raw.length > MAX_STRIPE_METADATA_VALUE_LENGTH) return { status: 'invalid', reason: 'malformed_items' }
    const chunk = parseItemsArray(raw, { requireDescriptions: false })
    if (!chunk) return { status: 'invalid', reason: 'malformed_items' }
    items.push(...chunk)
  }

  if (items.length === 0 || items.length > MAX_CHECKOUT_ITEMS) return { status: 'invalid', reason: 'malformed_items' }

  // Controprova sulla copia ridotta, che il formato a blocchi dichiara sempre
  // (e' il contratto: chi legge solo `items_json` deve vedere tutte le righe).
  // Il conteggio dei blocchi da solo non basta: un conteggio PIU' CORTO dei
  // blocchi scritti farebbe leggere i primi e restituirebbe un ordine con meno
  // righe, quindi uno shipping sbagliato. Le righe devono combaciare una per
  // una (SKU, quantita', prezzo) con la copia ridotta; copia assente,
  // troncata, riordinata o con un importo diverso e' `invalid`.
  const mirrorRaw = meta.items_json
  if (typeof mirrorRaw !== 'string' || mirrorRaw.length === 0) {
    return { status: 'invalid', reason: 'incomplete_chunks' }
  }
  const mirror = parseItemsArray(mirrorRaw, { requireDescriptions: false })
  if (!mirror) return { status: 'invalid', reason: 'malformed_items' }
  const mismatched = mirror.length !== items.length || mirror.some((row, index) => {
    const item = items[index]!
    return row.sku !== item.sku
      || row.qty !== item.qty
      || Math.abs(row.price - item.price) >= 1e-8
  })
  if (mismatched) return { status: 'invalid', reason: 'chunk_mismatch' }

  return { status: 'ok', items }
}
