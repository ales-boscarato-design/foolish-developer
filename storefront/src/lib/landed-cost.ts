/**
 * Quota landed cost LIVE per il checkout extra-UE — SERVER-ONLY.
 *
 * Perche' esiste: una tariffa extra-UE costruita su un profilo stimato e' una
 * STIMA. Il costo vero (trasporto + gestione + assicurazione + dazi e IVA
 * all'importazione + fee DDP) lo conosce solo la quota DDP, e per quotare serve
 * la chiave API Packlink. Quella chiave vive sulla Pi di Alfred e NON entra nel
 * negozio: il negozio chiama il servizio di quota (`POST /landed-cost/v1/quote`)
 * server-to-server, con il segreto condiviso in una variabile d'ambiente.
 *
 * Catena di risoluzione (decisione di Alessandro, 21/09/2026 — un guasto della
 * Pi deve costare PRECISIONE, non vendite):
 *
 *   1. quota live   → il costo reale documentato (fattura doganale di checkout)
 *   2. tabella in casa → i prezzi reali misurati, tenuti nel negozio e
 *                        aggiornati dalla Pi (`landed-cost-table.json`)
 *   3. profilo per paese + pavimento → l'ultima rete, mai sotto il costo
 *   4. nessuna base di prezzo → NON si vende (unica eccezione)
 *
 * Invarianti verificati dai test, non dalla buona volonta':
 *   - su una destinazione extra-UE non esiste un percorso che torni 0,00;
 *   - il prezzo non e' mai inferiore alla base quotata (`shipping_and_import`)
 *     ne' al pavimento `EXTRA_EU_MINIMUM_SHIPPING`;
 *   - il prezzo e' sempre un intero di centesimi, mai NaN;
 *   - il segreto condiviso non esce mai da questo modulo e non finisce mai in
 *     un errore, in un log o in una risposta HTTP.
 */

import { createHash, createHmac, timingSafeEqual } from 'node:crypto'
import { getShippingZone } from './shipping'
import {
  decideImportMode,
  parseQuoteModes,
  purchasableModes,
  type ImportMode,
  type ImportModeQuote,
} from './import-mode'
import {
  EXTRA_EU_MINIMUM_SHIPPING_CENTS,
  extraEuMarginCents,
  extraEuProfileFor,
  priceFromBasisCents,
  profileCostCents,
  prudentialBasisCents,
  tableCostCents,
  toCents,
} from './landed-cost-price'

// La parte PURA della catena di prezzo — tabella in casa, profilo di paese,
// margine, pavimento — vive in `landed-cost-price.ts`, che non ha credenziali e
// puo' girare anche nel browser: e' la stessa aritmetica che la pagina di
// checkout applica quando la risposta del server non arriva. Qui resta solo
// quello che non esce dal server: la chiamata alla Pi e il gettone firmato.
export { loadLandedCostTable, profileCostCents, tableCostCents } from './landed-cost-price'

/** Endpoint del servizio di quota sulla Pi (dietro il tunnel di Alfred). */
export const LANDED_COST_DEFAULT_URL = 'https://alfred.thefoolishbutcher.com/landed-cost/v1/quote'

/**
 * Attesa massima della quota live: decisa da Alessandro (21/09/2026, «entro un
 * tempo breve, consiglio 1,5 s»). Oltre quella soglia il cliente non deve
 * aspettare: si usa la tabella in casa.
 */
export const LANDED_COST_DEFAULT_TIMEOUT_MS = 1500

/** Limiti di forma della richiesta al servizio: oltre, non si quota. */
export const MAX_QUOTE_ITEMS = 20
export const MAX_QUOTE_ITEM_QUANTITY = 50

/** Validita' del gettone che congela il prezzo mostrato (secondi). */
export const QUOTE_TOKEN_TTL_SECONDS = 900

export type ShippingPriceSource = 'live_quote' | 'price_table' | 'profile'

export interface LandedCostQuoteParcel {
  weightKg: number
  widthCm: number
  heightCm: number
  lengthCm: number
  packages: number
}

/**
 * Copertura assicurativa DICHIARATA dal servizio (`insurance_coverage`).
 *
 * Decisione di Alessandro (21/09/2026), in esercizio sul servizio:
 * `goods_plus_shipping` — la base assicurata e' valore merce + costo di
 * spedizione sostenuto, premio escluso. Il negozio non deduce la copertura da
 * una differenza fra due campi: la legge dal blocco che il servizio dichiara
 * (base, aliquota, premio, e se il premio quotato segue la propria regola).
 */
export interface LandedCostInsuranceCoverage {
  policy: string
  /** Base assicurata dichiarata, in centesimi (merce + spedizione, premio escluso). */
  baseCents: number
  declaredGoodsValueCents: number | null
  shippingCostExcludingPremiumCents: number | null
  rate: number | null
  premiumCents: number
  premiumQuotedCents: number | null
  /** false = il premio quotato non segue la regola dichiarata: non e' un prezzo. */
  premiumAgrees: boolean | null
  /**
   * Differenza DICHIARATA fra la stima e la quota (`extra_cost`): e' il premio
   * che si paghera' all'acquisto se la quota e' stata fatta su una base
   * assicurata piu' bassa di quella che compreremo. Zero quando la quota e' gia'
   * sulla base giusta (il caso in esercizio). In centesimi.
   */
  extraCostCents: number
  baseSetAt: string | null
}

export interface LandedCostQuote {
  serviceId: number
  carrier: string
  serviceName: string
  /** Costo documentato della riga "spedizione e import" (quota). In centesimi. */
  shippingAndImportCents: number
  /** Trasporto del corriere della quota, in centesimi (base dei dazi/IVA). */
  transportCents: number
  /** Oneri import (dazi + IVA all'importazione) della quota, in centesimi. */
  importChargesCents: number
  /**
   * Costo che il servizio dichiara per la copertura approvata
   * (`landed_cost_estimate`), in centesimi. Sul servizio in esercizio dal
   * 21/09/2026 coincide con `shipping_and_import`: il +1,52 che stava qui dentro
   * era la costante di riconciliazione di un'assicurazione su una base diversa,
   * smentita dalla diagnosi — la quota della copertura approvata e' una sola.
   * L'invariante non e' una speranza: se i due numeri divergono senza che la
   * copertura dichiari la differenza, la quota non si usa (`parseQuoteResponse`).
   */
  landedCostCents: number
  /** Copertura assicurativa dichiarata dal servizio, se presente. */
  insuranceCoverage: LandedCostInsuranceCoverage | null
  checkoutInvoiceNumber: string | null
  parcel: LandedCostQuoteParcel | null
  /** Scadenza della quota (epoch secondi), se dichiarata. */
  expiresAt: number | null
  goodsValueCents: number | null
}

export interface ExtraEuShippingResolution {
  /** Quello che il cliente paga: intero di centesimi, mai 0, mai sotto il pavimento. */
  costCents: number
  source: ShippingPriceSource
  /**
   * Modalita' doganale ADDEBITATA: `dap` o `ddp` quando il prezzo nasce da una
   * modalita' dichiarata dal servizio (o dal percorso DDP storico, che comprende
   * dazi e IVA). E' sempre nota: un prezzo extra-UE che non sappia dire chi paga
   * i dazi non esiste.
   */
  mode: ImportMode
  /**
   * true quando il prezzo appartiene a una modalita' che qualcuno HA SCELTO:
   * il cliente, oppure l'unica acquistabile, oppure il percorso storico a una
   * sola opzione. false SOLO nell'anteprima di visualizzazione della rotta del
   * carrello, dove la scelta non c'e' ancora: quel prezzo si mostra, non si
   * incassa e non produce `import_mode` nei metadata.
   */
  modeChosen: boolean
  /** Le modalita' dichiarate dal servizio (contratto `modes`), o `null`. */
  modes: ImportModeQuote[] | null
  /** Collo quotato: serve alla pratica di spedizione, anche senza quota DDP. */
  parcel: LandedCostQuoteParcel | null
  /** Base di costo (senza margine) da cui nasce il prezzo, in centesimi. */
  basisCostCents: number
  marginCents: number
  minChargeCents: number
  minimumChargeApplied: boolean
  quote: LandedCostQuote | null
  /** true = prezzo verificato su una quota documentata; false = prudenziale. */
  verified: boolean
  /** Perche' non c'e' una quota: diagnostica, nessun importo. */
  quoteFailure: string | null
  /** Costo stimato dal profilo di paese, per diagnostica e confronto. */
  profileCostCents: number
  /** Costo dalla tabella in casa, se quel paese ha bande. */
  tableCostCents: number | null
}

function positiveCents(value: unknown): number | null {
  const cents = toCents(value)
  return cents !== null && cents > 0 ? cents : null
}

function boundedString(value: unknown, maxLength: number): string | null {
  if (typeof value !== 'string') return null
  const trimmed = value.trim()
  if (trimmed.length === 0 || trimmed.length > maxLength) return null
  return trimmed
}

/**
 * Impronta del carrello: lega il gettone del prezzo al carrello che lo ha
 * prodotto. Senza, un gettone ottenuto su un carrello economico potrebbe essere
 * riusato su un carrello caro: il negozio ricalcola comunque tutto server-side,
 * ma il prezzo congelato non deve poter essere trapiantato.
 */
export function cartFingerprint(
  items: readonly { sku: string; quantity: number }[],
  countryCode: string,
): string {
  const country = String(countryCode ?? '').trim().toUpperCase()
  const lines = items
    .map((item) => `${String(item.sku ?? '').trim().toUpperCase()}:${Number(item.quantity) || 0}`)
    .sort()
  return createHash('sha256').update(`${country}|${lines.join('|')}`).digest('hex').slice(0, 32)
}

/**
 * Segreto che firma il gettone del prezzo mostrato. DEDICATO: non si riusa un
 * segreto di produzione che serve a un altro scopo (il segreto del CMS non
 * firma prezzi). Se non e' configurato, il gettone non esiste e il checkout
 * risolve da capo: il prezzo resta quello VERO del server, mai quello che
 * manda il browser.
 */
function quoteTokenSecret(): string {
  return (process.env.SHIPPING_QUOTE_TOKEN_SECRET || '').trim()
}

function signWith(payload: string, secret: string): string {
  return createHmac('sha256', secret).update(payload).digest('base64url')
}

/**
 * Gettone che congela il prezzo mostrato al cliente: al momento di aprire il
 * pagamento il negozio riusa ESATTAMENTE quel prezzo invece di ricalcolarlo,
 * cosi' la riga "spedizione e import" mostrata e quella incassata coincidono.
 * Il gettone e' firmato con un segreto che sta solo sul server: il browser non
 * puo' fabbricarne uno piu' basso.
 */
export function signQuoteToken(args: {
  countryCode: string
  fingerprint: string
  costCents: number
  /**
   * Modalita' doganale a cui il prezzo congelato appartiene. Un gettone DAP non
   * deve poter far incassare DDP (e viceversa): il pavimento del gettone alzerebbe
   * il prezzo della modalita' scelta fino a quello di un'ALTRA modalita' che il
   * cliente non ha scelto.
   */
  mode?: ImportMode | null
  now?: Date
  ttlSeconds?: number
}): string | null {
  const secret = quoteTokenSecret()
  if (!secret) return null
  if (!Number.isSafeInteger(args.costCents) || args.costCents <= 0) return null
  const now = args.now ?? new Date()
  const exp = Math.floor(now.getTime() / 1000) + (args.ttlSeconds ?? QUOTE_TOKEN_TTL_SECONDS)
  const payload = JSON.stringify({
    v: 1,
    c: String(args.countryCode ?? '').trim().toUpperCase(),
    f: args.fingerprint,
    m: args.mode ?? null,
    k: args.costCents,
    e: exp,
  })
  return `${Buffer.from(payload, 'utf8').toString('base64url')}.${signWith(payload, secret)}`
}

export function verifyQuoteToken(
  token: unknown,
  args: { countryCode: string; fingerprint: string; mode?: ImportMode | null; now?: Date },
): number | null {
  if (typeof token !== 'string' || token.length === 0 || token.length > 1024) return null
  const secret = quoteTokenSecret()
  if (!secret) return null
  const separator = token.lastIndexOf('.')
  if (separator <= 0) return null
  const encoded = token.slice(0, separator)
  const signature = token.slice(separator + 1)
  let payload: string
  try {
    payload = Buffer.from(encoded, 'base64url').toString('utf8')
  } catch {
    return null
  }
  const expected = signWith(payload, secret)
  const expectedBuffer = Buffer.from(expected, 'utf8')
  const providedBuffer = Buffer.from(signature, 'utf8')
  if (expectedBuffer.length !== providedBuffer.length) return null
  if (!timingSafeEqual(expectedBuffer, providedBuffer)) return null

  let parsed: Record<string, unknown>
  try {
    parsed = JSON.parse(payload) as Record<string, unknown>
  } catch {
    return null
  }
  if (parsed.v !== 1) return null
  if (parsed.c !== String(args.countryCode ?? '').trim().toUpperCase()) return null
  if (parsed.f !== args.fingerprint) return null
  // Il gettone vale per la modalita' che ha congelato. Un gettone senza modalita'
  // (`null`) non verifica una richiesta con modalita' e viceversa.
  if ((parsed.m ?? null) !== (args.mode ?? null)) return null
  const costCents = parsed.k
  if (!Number.isSafeInteger(costCents) || (costCents as number) <= 0) return null
  const exp = parsed.e
  if (!Number.isSafeInteger(exp)) return null
  const nowSeconds = Math.floor((args.now ?? new Date()).getTime() / 1000)
  if ((exp as number) <= nowSeconds) return null
  return costCents as number
}

/** Configurazione del client di quota, tutta server-side. */
export function quoteClientConfig(): {
  url: string
  secret: string
  timeoutMs: number
  enabled: boolean
} {
  const url = (process.env.LANDED_COST_URL || '').trim() || LANDED_COST_DEFAULT_URL
  const secret = (process.env.LANDED_COST_SHARED_SECRET || '').trim()
  const configured = Number(process.env.LANDED_COST_TIMEOUT_MS)
  const timeoutMs = Number.isFinite(configured) && configured >= 200 && configured <= 10_000
    ? Math.round(configured)
    : LANDED_COST_DEFAULT_TIMEOUT_MS
  return { url, secret, timeoutMs, enabled: secret.length > 0 }
}

/**
 * Tetto di plausibilita' sugli oneri import di una quota.
 *
 * MISURATO il 21/09/2026 su 25 quote reali: quando il carrello ha piu' di un
 * pezzo il servizio dichiara la base dei dazi/IVA come `quantita' x (merce +
 * trasporto)` invece di `merce + trasporto`, e gli oneri import crescono del
 * fattore quantita' (CH 10 pezzi: 210,86 su merce 239 invece di ~21; GB 10
 * pezzi: 574,36 su merce 239 invece di ~52; aliquota implicita fino al 241%).
 * Su un carrello a un pezzo la stessa quota e' coerente (aliquota implicita
 * 10,3%-31,4% contro aliquote di legge dell'8,1%-25%).
 *
 * Senza questa guardia il cliente pagherebbe dazi e IVA moltiplicati per il
 * numero di pezzi, e la fattura doganale dichiarerebbe piu' di quanto ha
 * pagato — cioe' esattamente il caso in cui il pacco si blocca in dogana.
 * La quota incoerente viene SCARTATA: si usa la base prudenziale in casa.
 */
export const MAX_IMPLIED_IMPORT_RATE = 0.60

/** Margine oltre l'aliquota di legge del paese, solo per i carrelli multi-pezzo. */
export const MULTI_UNIT_IMPORT_RATE_TOLERANCE = 0.08

/** Aliquota dazi+IVA di legge del paese di destinazione (profilo prudenziale). */
export function referenceImportRate(countryCode: string): number {
  // Stesso profilo del paese che usa il prezzo: un default (la Svizzera) darebbe
  // un'aliquota di riferimento sbagliata proprio ai paesi che non sono mappati.
  // Paese senza profilo (nessuna linea DDP): nessuna aliquota di riferimento.
  const profile = extraEuProfileFor(countryCode)
  if (!profile) return 0
  const rate = (Number.isFinite(profile.importVatRate) ? profile.importVatRate : 0)
    + (Number.isFinite(profile.dutyRate) ? profile.dutyRate : 0)
  return rate > 0 ? rate : 0
}

/**
 * true quando gli oneri import della quota non possono essere i dazi/IVA di
 * quella destinazione: la quota non si incassa (fail-closed sulla prudenziale).
 */
export function quoteImportChargesImplausible(
  quote: LandedCostQuote,
  args: { countryCode: string; totalQuantity: number },
): boolean {
  const transport = quote.transportCents
  const base = transport + (quote.goodsValueCents ?? 0)
  if (base <= 0) return false
  const impliedRate = quote.importChargesCents / base
  if (impliedRate > MAX_IMPLIED_IMPORT_RATE) return true
  const reference = referenceImportRate(args.countryCode)
  const quantity = Number.isFinite(args.totalQuantity) ? Math.max(1, Math.round(args.totalQuantity)) : 1
  if (quantity > 1 && impliedRate > reference + MULTI_UNIT_IMPORT_RATE_TOLERANCE) return true
  return false
}

function parseParcel(value: unknown): LandedCostQuoteParcel | null {
  if (!value || typeof value !== 'object') return null
  const parcel = value as Record<string, unknown>
  const weight = Number(parcel.weight)
  const width = Number(parcel.width)
  const height = Number(parcel.height)
  const length = Number(parcel.length)
  const packages = Number(parcel.packages ?? 1)
  if (![weight, width, height, length, packages].every((n) => Number.isFinite(n) && n > 0)) return null
  return {
    weightKg: Math.round(weight * 100) / 100,
    widthCm: width,
    heightCm: height,
    lengthCm: length,
    packages: Math.round(packages),
  }
}

function parseInsuranceCoverage(value: unknown): LandedCostInsuranceCoverage | null {
  if (!value || typeof value !== 'object') return null
  const coverage = value as Record<string, unknown>
  const policy = boundedString(coverage.policy, 40)
  const baseCents = positiveCents(coverage.base)
  const premiumCents = positiveCents(coverage.premium)
  // Una copertura senza base o senza premio non e' una copertura dichiarata:
  // vale come assente, e una stima sopra la quota senza copertura e' un margine
  // non dichiarato (vedi `parseQuoteResponse`).
  if (!policy || baseCents === null || premiumCents === null) return null
  const rate = Number(coverage.rate)
  return {
    policy,
    baseCents,
    declaredGoodsValueCents: toCents(coverage.declared_goods_value),
    shippingCostExcludingPremiumCents: toCents(coverage.shipping_cost_excluding_premium),
    rate: Number.isFinite(rate) && rate >= 0 && rate <= 1 ? rate : null,
    premiumCents,
    premiumQuotedCents: toCents(coverage.premium_quoted),
    premiumAgrees: typeof coverage.premium_agrees === 'boolean' ? coverage.premium_agrees : null,
    // `extra_cost` puo' valere zero (quota gia' sulla base che compreremo): e'
    // un valore, non un'assenza. Assente = il servizio non dichiara nulla.
    extraCostCents: toCents(coverage.extra_cost) ?? 0,
    baseSetAt: boundedString(coverage.base_set_at, 40),
  }
}

/**
 * Legge la risposta del servizio di quota con la stessa severita' del servizio
 * stesso: una quota senza dazi/IVA, senza fee DDP o senza collo NON e' una
 * quota. Meglio nessun prezzo che un prezzo falso (trappola misurata il
 * 21/09/2026: senza fattura doganale Packlink risponde 200 con dazi a 0,00).
 *
 * Sulla copertura assicurata la regola e' la stessa, ed e' un'INVARIANTE:
 *
 *   landed_cost_estimate == shipping_and_import == base di prezzo
 *
 * I due numeri sono la stessa quota sulla copertura APPROVATA
 * (`goods_plus_shipping`): il premio e' dentro `shipping_and_import`. Una
 * stima piu' alta senza che la copertura dichiari la differenza (`extra_cost`)
 * e' il +1,52 hardcoded del 21/09/2026, che ha smentito la propria motivazione:
 * quel margine non deve arrivare al prezzo del cliente passando da qui. Una
 * stima piu' bassa della quota e' incoerente allo stesso modo. In entrambi i
 * casi la quota non si usa (fail-prudenziale: tabella in casa -> profilo).
 */
export function parseQuoteResponse(value: unknown): LandedCostQuote | null {
  if (!value || typeof value !== 'object') return null
  const body = value as Record<string, unknown>
  if (body.status !== 'ok') return null
  const services = body.services
  if (!Array.isArray(services) || services.length === 0) return null
  const goodsValueCents = toCents(body.goods_value)

  const candidates: LandedCostQuote[] = []
  for (const entry of services) {
    if (!entry || typeof entry !== 'object') continue
    const service = entry as Record<string, unknown>
    const shippingAndImportCents = positiveCents(service.shipping_and_import)
    const landedCostCents = positiveCents(service.landed_cost_estimate)
    const importChargesCents = toCents(service.import_charges)
    const ddpFeeCents = positiveCents(service.ddp_fee)
    const transportCents = positiveCents(service.transport)
    if (shippingAndImportCents === null || transportCents === null) continue
    if (importChargesCents === null || ddpFeeCents === null) continue
    if (importChargesCents <= 0 || ddpFeeCents <= 0) continue
    if (landedCostCents === null || landedCostCents < shippingAndImportCents) continue

    const insuranceCoverage = parseInsuranceCoverage(service.insurance_coverage)
    // Copertura che contraddice la propria regola: non e' un prezzo.
    if (insuranceCoverage?.premiumAgrees === false) continue
    // Base assicurata che non copre nemmeno la merce: non e' la copertura
    // approvata (merce + spedizione), quindi il costo che ne deriva non e' il
    // costo della copertura che compriamo.
    if (insuranceCoverage && goodsValueCents !== null && insuranceCoverage.baseCents < goodsValueCents) continue
    // L'invariante: fra stima e quota non c'e' spazio per un numero che nessuno
    // dichiara. Se il servizio stima di piu', deve dire quanto e perche'
    // (`insurance_coverage.extra_cost`); una differenza non dichiarata — o
    // dichiarata con un importo diverso — e' un margine nascosto.
    const estimateDeltaCents = landedCostCents - shippingAndImportCents
    if (estimateDeltaCents > 0) {
      if (!insuranceCoverage) continue
      if (insuranceCoverage.extraCostCents !== estimateDeltaCents) continue
    }

    const expiresAt = Number(service.expires_at)
    candidates.push({
      serviceId: Number.isSafeInteger(service.service_id) ? service.service_id as number : 0,
      carrier: boundedString(service.carrier, 40) ?? '',
      serviceName: boundedString(service.service_name, 80) ?? '',
      shippingAndImportCents,
      transportCents,
      importChargesCents,
      landedCostCents,
      insuranceCoverage,
      checkoutInvoiceNumber: boundedString(service.checkout_invoice_number, 64),
      parcel: parseParcel(body.parcel),
      expiresAt: Number.isFinite(expiresAt) && expiresAt > 0 ? Math.floor(expiresAt) : null,
      goodsValueCents,
    })
  }
  if (candidates.length === 0) return null

  // `services` e' ordinato per costo crescente: si prende il servizio DDP piu'
  // economico fra quelli validi, cioe' quello che Foolish paga davvero.
  candidates.sort((a, b) => a.shippingAndImportCents - b.shippingAndImportCents)
  return candidates[0]!
}

export type QuoteFetchResult =
  | { ok: true; quote: LandedCostQuote }
  | { ok: false; reason: string }

/** Risposta GREZZA del servizio: il corpo serve sia alle quote sia al campo `modes`. */
type QuoteEnvelopeResult =
  | { ok: true; body: unknown }
  | { ok: false; reason: string }

/**
 * Una sola richiesta al servizio di quota. Il corpo resta grezzo perche' le due
 * letture che ne derivano — `services` (quota DDP storica) e `modes` (le due
 * modalita') — non devono costare due chiamate: ogni quota puo' creare una
 * fattura doganale su Packlink.
 */
async function requestQuoteEnvelope(args: {
  cartId: string
  countryCode: string
  destination: { zip?: string; city?: string }
  items: readonly { sku: string; quantity: number }[]
  fetchImpl?: typeof fetch
  timeoutMs?: number
  config: { url: string; secret: string; enabled: boolean }
}): Promise<QuoteEnvelopeResult> {
  const config = args.config
  if (!config.enabled) return { ok: false, reason: 'disabled' }
  const timeoutMs = args.timeoutMs ?? quoteClientConfig().timeoutMs
  const doFetch = args.fetchImpl ?? fetch

  const payload = JSON.stringify({
    cart_id: args.cartId,
    destination: {
      country: args.countryCode,
      zip: args.destination.zip ?? '',
      city: args.destination.city ?? '',
    },
    items: args.items.map((item) => ({ sku: item.sku, quantity: item.quantity })),
  })

  try {
    const response = await doFetch(config.url, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'X-TFC-Key': config.secret,
      },
      body: payload,
      cache: 'no-store',
      signal: AbortSignal.timeout(timeoutMs),
    })
    if (!response.ok) return { ok: false, reason: `http_${response.status}` }
    return { ok: true, body: await response.json() }
  } catch (error) {
    const name = error instanceof Error ? error.name : 'Error'
    return { ok: false, reason: name === 'TimeoutError' || name === 'AbortError' ? 'timeout' : 'unreachable' }
  }
}

/**
 * Chiamata al servizio di quota, con attesa massima e nessun segreto in uscita
 * dal modulo (l'errore riporta il motivo, mai l'header).
 */
export async function fetchLandedCostQuote(args: {
  cartId: string
  countryCode: string
  destination: { zip?: string; city?: string }
  items: readonly { sku: string; quantity: number }[]
  fetchImpl?: typeof fetch
  timeoutMs?: number
  config?: { url: string; secret: string; enabled: boolean }
}): Promise<QuoteFetchResult> {
  const envelope = await requestQuoteEnvelope({
    ...args,
    config: args.config ?? quoteClientConfig(),
  })
  if (!envelope.ok) return { ok: false, reason: envelope.reason }
  const parsed = parseQuoteResponse(envelope.body)
  return parsed ? { ok: true, quote: parsed } : { ok: false, reason: 'response_invalid' }
}

/** Normalizza le righe per la quota: sku non vuoto e quantita' intera positiva. */
export function normalizeQuoteItems(
  items: unknown,
): { sku: string; quantity: number }[] | null {
  if (!Array.isArray(items) || items.length === 0 || items.length > MAX_QUOTE_ITEMS) return null
  const normalized: { sku: string; quantity: number }[] = []
  for (const entry of items) {
    if (!entry || typeof entry !== 'object') return null
    const item = entry as { sku?: unknown; quantity?: unknown }
    const sku = boundedString(item.sku, 64)
    const quantity = Number(item.quantity)
    if (!sku) return null
    if (!Number.isSafeInteger(quantity) || quantity <= 0 || quantity > MAX_QUOTE_ITEM_QUANTITY) return null
    normalized.push({ sku, quantity })
  }
  return normalized
}

/**
 * Uno sku di pack (`<variant-sku>-pack-<pack-id>`) non e' una variante del
 * catalogo doganale: il servizio di quota non lo conosce e quoterebbe un
 * carrello diverso da quello che si paga. Definizione UNICA, usata sia dalla
 * route della quota sia dal resolver usato dal checkout.
 */
export function isPackSku(sku: unknown): boolean {
  return typeof sku === 'string' && sku.toLowerCase().includes('-pack-')
}

/**
 * Esito della risoluzione del prezzo extra-UE, con il motivo quando non c'e' un
 * prezzo. Il `null` unico di prima non distingueva «nessuna base di prezzo» da
 * «il servizio dichiara le due modalita' e sono entrambe non quotabili»: due
 * situazioni che si rispondono al cliente in modo diverso.
 */
export type ExtraEuShippingOutcome =
  | { status: 'ok'; resolution: ExtraEuShippingResolution }
  | { status: 'not_extra_eu' }
  /** Nessuna base di prezzo: non si vende. */
  | { status: 'no_price_base' }
  /** Due modalita' acquistabili e nessuna scelta del cliente: si chiede. */
  | { status: 'import_mode_required' }
  /** La scelta dichiarata non e' una modalita' del contratto. */
  | { status: 'import_mode_unknown' }
  /** La modalita' scelta non e' quotabile per questa destinazione. */
  | { status: 'import_mode_unavailable'; requested: ImportMode }
  /** Il servizio non dichiara nessuna modalita' quotabile: non si vende. */
  | { status: 'import_mode_none_available'; modes: ImportModeQuote[] }

export interface ResolveExtraEuShippingArgs {
  countryCode: string
  goodsCents: number
  destination?: { zip?: string; city?: string }
  items?: readonly { sku: string; quantity: number }[]
  quoteToken?: unknown
  /** Scelta del cliente (`dap` | `ddp`). Assente = nessuna scelta dichiarata. */
  importMode?: unknown
  /**
   * SOLO VISUALIZZAZIONE — la rotta che serve il prezzo al carrello. Con due
   * modalita' acquistabili e nessuna scelta restituisce un'ANTEPRIMA
   * (`modeChosen:false`) col prezzo della prima modalita', cosi' il carrello
   * puo' mostrare le due opzioni. Il checkout non passa questo flag: li' senza
   * scelta resta `import_mode_required` e non si incassa niente.
   */
  allowUnselectedModePreview?: boolean
  now?: Date
  fetchImpl?: typeof fetch
  quoteConfig?: { url: string; secret: string; enabled: boolean }
  timeoutMs?: number
}

/**
 * Catena di risoluzione del prezzo extra-UE, con la modalita' doganale.
 *
 * Ordine (invariato dal 21/09/2026, con `modes` in testa quando il servizio lo
 * espone):
 *
 *   1. le due modalita' dichiarate dal servizio → si addebita il `price_cents`
 *      della modalita' SCELTA, in centesimi interi, senza margine e senza
 *      pavimento: sono costi misurati, non stime;
 *   2. quota live DDP storica (servizio senza `modes`) → base + margine +
 *      pavimento, come prima: quel prezzo comprende dazi, IVA e fee DDP, quindi
 *      la pratica che gli corrisponde e' DDP (`mode: 'ddp'`);
 *   3. tabella in casa / profilo di paese → stessa aritmetica prudenziale, modo
 *      DDP per lo stesso motivo (la base e' un costo sdoganato);
 *   4. nessuna base di prezzo → non si vende.
 */
export async function resolveExtraEuShippingOutcome(
  args: ResolveExtraEuShippingArgs,
): Promise<ExtraEuShippingOutcome> {
  const country = String(args.countryCode ?? '').trim().toUpperCase()
  if (getShippingZone(country) !== 'EXTRA_EU') return { status: 'not_extra_eu' }
  const goodsCents = Number.isFinite(args.goodsCents) ? Math.max(0, Math.round(args.goodsCents)) : 0

  const items = args.items ? [...args.items] : []
  const fingerprint = cartFingerprint(items, country)

  // Uno sku di pack non e' una variante del catalogo doganale del servizio:
  // quotare quel carrello significherebbe quotare un carrello piu' piccolo di
  // quello che si paga. La guardia sta QUI, non solo nella route della quota,
  // cosi' vale anche per il checkout (che altrimenti manda gli sku-pack alla Pi
  // e dipende dal 409 del servizio per non incassare un prezzo sbagliato).
  const packLine = items.some((item) => isPackSku(item.sku))

  const config = args.quoteConfig ?? quoteClientConfig()
  let envelope: QuoteEnvelopeResult
  if (!config.enabled) {
    envelope = { ok: false, reason: 'disabled' }
  } else if (packLine) {
    envelope = { ok: false, reason: 'unsupported_cart_line' }
  } else if (items.length === 0) {
    envelope = { ok: false, reason: 'no_items' }
  } else {
    envelope = await requestQuoteEnvelope({
      cartId: `tfc-web-${fingerprint}`,
      countryCode: country,
      destination: args.destination ?? {},
      items,
      fetchImpl: args.fetchImpl,
      timeoutMs: args.timeoutMs,
      config,
    })
  }

  // Le due modalita' dichiarate dal servizio. `null` = il servizio non le
  // espone (contratto precedente): si resta sul percorso a una sola opzione.
  const modes = envelope.ok ? parseQuoteModes(envelope.body) : null

  let quote: LandedCostQuote | null = null
  let quoteFailure: string | null = null
  if (envelope.ok) {
    const parsed = parseQuoteResponse(envelope.body)
    if (parsed) {
      const totalQuantity = items.reduce(
        (sum, item) => sum + (Number.isFinite(item.quantity) ? item.quantity : 0),
        0,
      )
      if (quoteImportChargesImplausible(parsed, { countryCode: country, totalQuantity })) {
        quoteFailure = 'inconsistent_import_charges'
      } else {
        quote = parsed
      }
    } else {
      quoteFailure = 'response_invalid'
    }
  } else {
    quoteFailure = envelope.reason
  }

  const profileCost = profileCostCents(country, goodsCents)
  const tableCost = tableCostCents(country, goodsCents)
  // Il collo quotato serve alla pratica di spedizione: sulle modalita' la quota
  // DDP puo' non esistere (services vuoto) e il collo sta sulla risposta.
  const envelopeParcel = envelope.ok && envelope.body && typeof envelope.body === 'object'
    ? parseParcel((envelope.body as Record<string, unknown>).parcel)
    : null

  if (modes !== null) {
    const decision = decideImportMode(args.importMode, modes)
    if (decision.status === 'none_available') {
      return { status: 'import_mode_none_available', modes }
    }
    if (decision.status === 'required') {
      if (!args.allowUnselectedModePreview) return { status: 'import_mode_required' }
      // ANTEPRIMA di sola visualizzazione: il carrello deve poter mostrare le
      // due opzioni PRIMA che il cliente scelga, e la rotta della quota e' la
      // sua unica sorgente. Il prezzo e' quello della prima modalita'
      // acquistabile (DAP nell'ordine del contratto) e `modeChosen:false`
      // impedisce che diventi un incasso o un `import_mode` sui metadata.
      const preview = purchasableModes(modes)[0]!
      const previewCents = preview.priceCents as number
      return {
        status: 'ok',
        resolution: {
          costCents: previewCents,
          source: 'live_quote',
          mode: preview.mode,
          modeChosen: false,
          modes,
          basisCostCents: previewCents,
          marginCents: 0,
          minChargeCents: EXTRA_EU_MINIMUM_SHIPPING_CENTS,
          minimumChargeApplied: false,
          quote,
          parcel: quote?.parcel ?? envelopeParcel,
          verified: true,
          quoteFailure,
          profileCostCents: profileCost ?? 0,
          tableCostCents: tableCost,
        },
      }
    }
    if (decision.status === 'unknown') return { status: 'import_mode_unknown' }
    if (decision.status === 'unavailable') {
      return { status: 'import_mode_unavailable', requested: decision.requested }
    }
    if (decision.status !== 'ok') return { status: 'import_mode_none_available', modes }

    // Gettoni e prezzi sono legati alla STESSA modalita': un prezzo congelato su
    // DDP non deve alzare il prezzo di un ordine DAP.
    const frozenCents = verifyQuoteToken(args.quoteToken, {
      countryCode: country,
      fingerprint,
      mode: decision.mode,
      now: args.now,
    })
    const modePriceCents = decision.quote.priceCents as number
    // Il prezzo addebitato e' il `price_cents` della modalita' scelta. Il gettone
    // puo' solo ALZARLO (mai abbassarlo sotto il costo dichiarato dal servizio):
    // quello che il cliente ha visto non diventa mai meno di quello che paga.
    const costCents = Math.max(modePriceCents, frozenCents ?? 0)
    if (!Number.isSafeInteger(costCents) || costCents <= 0) return { status: 'no_price_base' }
    return {
      status: 'ok',
      resolution: {
        costCents,
        source: 'live_quote',
        mode: decision.mode,
        modeChosen: true,
        modes,
        basisCostCents: modePriceCents,
        marginCents: 0,
        minChargeCents: EXTRA_EU_MINIMUM_SHIPPING_CENTS,
        minimumChargeApplied: false,
        quote,
        parcel: quote?.parcel ?? envelopeParcel,
        verified: true,
        quoteFailure,
        profileCostCents: profileCost ?? 0,
        tableCostCents: tableCost,
      },
    }
  }

  // --- Percorso a una sola opzione (servizio senza `modes`) ------------------
  // Il prezzo di questo percorso nasce da una base SDOGANATA (quota DDP, tabella
  // in casa o profilo di paese con dazi, IVA e fee DDP): la pratica che gli
  // corrisponde e' DDP, e il prezzo comprende gia' l'import. Non e' un default
  // silenzioso: e' la modalita' che quel prezzo acquista.
  const legacyFrozenCents = verifyQuoteToken(args.quoteToken, {
    countryCode: country,
    fingerprint,
    mode: 'ddp',
    now: args.now,
  })

  let basisCostCents: number
  let source: ShippingPriceSource
  if (quote) {
    // Base = la quota del servizio sulla copertura APPROVATA
    // (`goods_plus_shipping`): `shipping_and_import` contiene gia' il premio
    // calcolato su merce + costo di spedizione sostenuto. `landed_cost_estimate`
    // e' lo stesso numero: un delta non dichiarato dalla copertura non arriva
    // qui, e' scartato in `parseQuoteResponse`. Il `max` resta come presa
    // prudente sull'unica differenza ammessa (delta dichiarato in `extra_cost`).
    basisCostCents = Math.max(quote.shippingAndImportCents, quote.landedCostCents)
    source = 'live_quote'
  } else if (profileCost === null && tableCost === null) {
    return { status: 'no_price_base' }
  } else {
    // Stessa funzione che il browser applica quando la risposta del server non
    // e' arrivata (`extraEuDisplayedPriceCents` in `landed-cost-price.ts`):
    // prenderne una sola delle due fonti sottostima il costo.
    basisCostCents = prudentialBasisCents(profileCost, tableCost)
    source = (tableCost ?? 0) > (profileCost ?? 0) ? 'price_table' : 'profile'
  }

  // Stessa aritmetica del profilo di paese (`calculateLandedCost`) e della
  // pagina di checkout: margine sulla base, poi pavimento.
  const marginCents = extraEuMarginCents(basisCostCents)
  const withMargin = priceFromBasisCents(basisCostCents)
  const minChargeCents = EXTRA_EU_MINIMUM_SHIPPING_CENTS

  // Il gettone congela il PREZZO mostrato (margine GIA' dentro), non una base
  // di costo: si applica come pavimento sul prezzo finale, fuori dalla base.
  // Se entrasse nella base, il margine verrebbe applicato una seconda volta e
  // il cliente pagherebbe piu' di quello che ha visto (misurato il 21/09/2026:
  // mostrato 52,49, incassato 57,74). Regola invariata: il gettone non ABBASSA
  // mai il prezzo — se il costo verificato adesso e' piu' alto, si addebita
  // quello piu' alto, mai meno del costo sdoganato.
  const frozenFloorCents = legacyFrozenCents ?? 0
  const costCents = Math.max(withMargin, minChargeCents, frozenFloorCents)

  if (!Number.isSafeInteger(costCents) || costCents <= 0) return { status: 'no_price_base' }

  return {
    status: 'ok',
    resolution: {
      costCents,
      source,
      mode: 'ddp',
      // Percorso a una sola opzione: il prezzo nasce da una base sdoganata e
      // acquista DDP. Non e' una scelta del cliente fra due alternative, ma la
      // modalita' che quel prezzo descrive — quindi e' una modalita' "scelta".
      modeChosen: true,
      modes: null,
      basisCostCents,
      marginCents,
      minChargeCents,
      minimumChargeApplied: minChargeCents > withMargin && minChargeCents > frozenFloorCents,
      quote,
      parcel: quote?.parcel ?? envelopeParcel,
      verified: quote !== null,
      quoteFailure,
      profileCostCents: profileCost ?? 0,
      tableCostCents: tableCost,
    },
  }
}

/**
 * Compatibilita' per i chiamanti che vogliono solo «c'e' un prezzo oppure no»
 * (riordino, route della quota). Restituisce `null` per OGNI esito diverso da
 * `ok`: chi deve distinguere i motivi usa `resolveExtraEuShippingOutcome`.
 *
 * Un'ANTEPRIMA di sola visualizzazione non e' un prezzo incassabile, quindi il
 * wrapper spegne `allowUnselectedModePreview`: un chiamante che chiede «c'e' un
 * prezzo?» non deve ricevere il prezzo di una modalita' che nessuno ha scelto.
 */
export async function resolveExtraEuShipping(
  args: ResolveExtraEuShippingArgs,
): Promise<ExtraEuShippingResolution | null> {
  const outcome = await resolveExtraEuShippingOutcome({ ...args, allowUnselectedModePreview: false })
  return outcome.status === 'ok' ? outcome.resolution : null
}
