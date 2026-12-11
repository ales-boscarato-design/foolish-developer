/**
 * Prezzo della riga "spedizione e import" per una destinazione extra-UE.
 *
 * Perche' esiste: la chiave API Packlink vive solo sulla Pi di Alfred, quindi il
 * browser non puo' chiedere la quota direttamente. Il negozio fa da tramite
 * server-to-server (segreto in una variabile d'ambiente) e restituisce al
 * carrello il PREZZO, non il costo: la scomposizione del costo non esce dal
 * server se non per i campi che servono a mostrare l'avviso.
 *
 * Dal 01/12/2026 la risposta porta anche le DUE modalita' doganali dichiarate dal
 * servizio (`modes`): DAP (dazi e IVA al destinatario, alla consegna) e DDP
 * (tutto incluso). Il carrello le mostra e il cliente sceglie; il `price_cents`
 * di ciascuna e' quello che il checkout addebita se il cliente sceglie quella
 * modalita'. Lo stesso percorso di risoluzione e' usato dal checkout: quello che
 * il cliente vede e quello che paga nascono dallo stesso calcolo.
 */

import { NextRequest, NextResponse } from 'next/server'
import { resolveCheckoutCatalog } from '@/lib/catalog'
import { cartSubtotalCents, normalizeCheckoutItems } from '@/lib/promo'
import { getShippingZone, isAllowedShippingCountry } from '@/lib/shipping'
import {
  cartFingerprint,
  isPackSku,
  quoteClientConfig,
  resolveExtraEuShippingOutcome,
  signQuoteToken,
  type ExtraEuShippingOutcome,
  type ExtraEuShippingResolution,
} from '@/lib/landed-cost'
import { checkUkImportRule, purchasableModes, ukGbpPerEurRate } from '@/lib/import-mode'

export const dynamic = 'force-dynamic'

/** Il servizio di quota crea documenti doganali: non e' spammabile. */
const RATE_LIMIT_WINDOW_MS = 10 * 60 * 1000
const RATE_LIMIT_MAX = 40
/** Cache breve della sola quota VIVA: assorbe i cambi di indirizzo del checkout. */
const CACHE_TTL_MS = 60_000
/**
 * Quanto vive una chiamata al servizio, indipendentemente dall'attesa della
 * risposta HTTP. Misurato il 02/12/2026: una quota a freddo impiega 4,5-10 s
 * (fattura doganale + tre quotazioni Packlink in parallelo; 7 s e 10 s nelle
 * due misure di oggi, 4,5-5,1 s in quelle del coordinatore). Il primo totale
 * non aspetta (`LANDED_COST_TIMEOUT_MS`, 1,5 s), ma la chiamata NON viene piu'
 * abortita a 1,5 s: continua in background e deposita la quota viva nella
 * cache, cosi' il secondo passaggio del carrello la trova senza una seconda
 * fattura. Il tetto a 20 s e' quello dentro cui il servizio stesso dichiara
 * di rinunciare (Packlink, 20 s per chiamata): serve solo a non lasciare una
 * promessa appesa per sempre.
 */
const SERVICE_HARD_TIMEOUT_MS = 20_000
/**
 * Attesa del secondo passaggio: il primo totale e' gia' a schermo, quindi qui
 * si puo' aspettare la quota che sta arrivando. 8 s perche' la quota a freddo
 * misurata il 02/12/2026 arriva fra 7 e 10 s dal primo invio, e il secondo
 * passaggio parte ~4 s dopo: 8 s coprono la misura peggiore osservata.
 */
const FOLLOW_UP_WAIT_MS = 8_000

interface CacheEntry {
  resolution: ExtraEuShippingResolution
  expiresAt: number
}

const quoteCache = new Map<string, CacheEntry>()
const rateLimitHits = new Map<string, number[]>()
/**
 * Chiamate al servizio in corso, per chiave di cache. Il secondo passaggio del
 * carrello aspetta QUESTA promessa: senza, partirebbe una seconda quotazione a
 * freddo (il servizio non deduplica le richieste in volo) che scadrebbe di
 * nuovo a 1,5 s e non mostrerebbe mai le due modalita'.
 */
const inFlightQuotes = new Map<string, Promise<ExtraEuShippingOutcome>>()

/** Attesa del primo totale: la regola di sempre, da env (default 1,5 s). */
function firstTotalWaitMs(): number {
  return quoteClientConfig().timeoutMs
}

function clientKey(req: NextRequest): string {
  const forwarded = req.headers.get('cf-connecting-ip') || req.headers.get('x-forwarded-for') || ''
  const first = forwarded.split(',')[0]?.trim()
  return first && first.length <= 64 ? first : 'unknown'
}

function isRateLimited(key: string, now: number): boolean {
  const hits = (rateLimitHits.get(key) ?? []).filter((stamp) => now - stamp < RATE_LIMIT_WINDOW_MS)
  if (hits.length >= RATE_LIMIT_MAX) {
    rateLimitHits.set(key, hits)
    return true
  }
  hits.push(now)
  rateLimitHits.set(key, hits)
  return false
}

function readCache(key: string, now: number): ExtraEuShippingResolution | null {
  const entry = quoteCache.get(key)
  if (!entry) return null
  if (entry.expiresAt <= now) {
    quoteCache.delete(key)
    return null
  }
  return entry.resolution
}

function writeCache(key: string, resolution: ExtraEuShippingResolution, now: number): void {
  // SOLO la quota viva si mette in cache. Una risoluzione con `source !==
  // 'live_quote'` e' un ripiego (servizio irraggiungibile, timeout a 1,5 s,
  // carrello con pack): metterla in cache per 60 s la incolla al carrello anche
  // quando il servizio e' gia' caldo, che e' esattamente il difetto chiuso qui
  // (misurato il 02/12/2026: tabella servita per un minuto dopo un timeout).
  if (resolution.source !== 'live_quote') return
  if (quoteCache.size > 500) quoteCache.clear()
  quoteCache.set(key, { resolution, expiresAt: now + CACHE_TTL_MS })
}

/**
 * Avvia (o riusa) la chiamata al servizio per questa chiave. La promessa vive
 * oltre l'attesa della risposta HTTP: chi arriva dopo — il secondo passaggio del
 * carrello — aspetta la stessa chiamata invece di avviarne una seconda a freddo.
 */
function sharedOutcome(
  cacheKey: string,
  args: {
    countryCode: string
    goodsCents: number
    destination: { zip?: string; city?: string }
    items: readonly { sku: string; quantity: number }[]
  },
): Promise<ExtraEuShippingOutcome> {
  const running = inFlightQuotes.get(cacheKey)
  if (running) return running
  const started = resolveExtraEuShippingOutcome({
    ...args,
    allowUnselectedModePreview: true,
    timeoutMs: Math.max(firstTotalWaitMs(), SERVICE_HARD_TIMEOUT_MS),
  })
    // La quota viva che arriva dopo l'attesa del primo totale si deposita in
    // cache: il secondo passaggio la trova anche se la promessa e' gia' chiusa.
    .then((outcome) => {
      if (outcome.status === 'ok') writeCache(cacheKey, outcome.resolution, Date.now())
      return outcome
    })
    // Una chiamata che fallisce non deve lasciare una promessa rifiutata in
    // mappa: il chiamante la tratta come «nessuna base di prezzo».
    .catch((): ExtraEuShippingOutcome => ({ status: 'no_price_base' }))
  const tracked = started.finally(() => {
    if (inFlightQuotes.get(cacheKey) === tracked) inFlightQuotes.delete(cacheKey)
  })
  inFlightQuotes.set(cacheKey, tracked)
  return tracked
}

/**
 * Aspetta una promessa per un tempo limitato. `null` = il tempo e' scaduto e la
 * promessa continua: il chiamante risponde con il ripiego prudenziale.
 */
async function waitFor(
  promise: Promise<ExtraEuShippingOutcome>,
  ms: number,
): Promise<ExtraEuShippingOutcome | null> {
  let timer: ReturnType<typeof setTimeout> | null = null
  try {
    const expired = new Promise<null>((resolve) => {
      timer = setTimeout(() => resolve(null), ms)
    })
    return await Promise.race([promise, expired])
  } finally {
    if (timer) clearTimeout(timer)
  }
}

/**
 * Ripiego prudenziale senza rete: la stessa catena del server con il client di
 * quota spento (tabella in casa -> profilo di paese). E' il prezzo che il
 * carrello ha sempre mostrato quando la quota non arriva.
 */
function offlineOutcome(args: {
  countryCode: string
  goodsCents: number
  destination: { zip?: string; city?: string }
  items: readonly { sku: string; quantity: number }[]
}): Promise<ExtraEuShippingOutcome> {
  return resolveExtraEuShippingOutcome({
    ...args,
    allowUnselectedModePreview: true,
    quoteConfig: { url: '', secret: '', enabled: false },
  })
}

function boundedString(value: unknown, maxLength: number): string | null {
  if (typeof value !== 'string') return null
  const trimmed = value.trim()
  return trimmed.length > 0 && trimmed.length <= maxLength ? trimmed : null
}

export async function POST(req: NextRequest) {
  let body: unknown
  try {
    body = await req.json()
  } catch {
    return NextResponse.json({ error: 'Richiesta non valida' }, { status: 400 })
  }
  if (!body || typeof body !== 'object') {
    return NextResponse.json({ error: 'Richiesta non valida' }, { status: 400 })
  }

  const request = body as {
    country?: unknown
    city?: unknown
    postalCode?: unknown
    items?: unknown
    followUp?: unknown
  }
  const country = boundedString(request.country, 2)?.toUpperCase()
  if (!country || !isAllowedShippingCountry(country)) {
    return NextResponse.json({ error: 'Destinazione non ammessa' }, { status: 400 })
  }
  if (getShippingZone(country) !== 'EXTRA_EU') {
    // UE e Italia non hanno sdoganamento: la tariffa e' quella del corriere e
    // la calcola il carrello dal modulo di spedizione, senza toccare la Pi.
    return NextResponse.json({ error: 'Destinazione senza sdoganamento' }, { status: 400 })
  }

  // Il carrello e' risolto sul catalogo CMS: sku e quantita' del browser non
  // sono autorevoli, e il valore della merce che entra nel calcolo del profilo
  // deve venire dal catalogo, non dal client.
  const catalog = await resolveCheckoutCatalog(request.items)
  if (catalog.status === 'unavailable') {
    return NextResponse.json({ error: 'Catalogo temporaneamente non disponibile' }, { status: 503 })
  }
  if (catalog.status !== 'ok') {
    return NextResponse.json({ error: 'Carrello non valido' }, { status: 400 })
  }
  const items = normalizeCheckoutItems(catalog.items)
  if (!items) {
    return NextResponse.json({ error: 'Carrello non valido' }, { status: 400 })
  }
  const subtotalCents = cartSubtotalCents(items)
  if (subtotalCents === null || subtotalCents <= 0) {
    return NextResponse.json({ error: 'Carrello non valido' }, { status: 400 })
  }

  // Regno Unito sotto £135: non si vende, in NESSUNA modalita'. Sotto quella
  // soglia una vendita dal proprio sito impone al venditore di registrarsi alla
  // VAT UK e incassarla al checkout: non e' una scelta doganale. Il confronto e'
  // in GBP con un cambio dichiarato; senza cambio il percorso UK non vende.
  const ukCheck = checkUkImportRule({
    countryCode: country,
    goodsCents: subtotalCents,
    gbpPerEur: ukGbpPerEurRate(),
  })
  if (ukCheck.status === 'refused') {
    return NextResponse.json(
      {
        error: ukCheck.code === 'uk_rate_unavailable'
          ? 'Per questa destinazione non riusciamo a calcolare la spedizione: scrivici e la quotiamo.'
          : 'Per il Regno Unito sotto £135 di merce non possiamo completare l\'ordine online: scrivici.',
        code: ukCheck.code,
      },
      { status: ukCheck.code === 'uk_rate_unavailable' ? 503 : 409 },
    )
  }

  // Un carrello con pack: lo sku del pack non e' uno sku di variante, e il
  // servizio di quota non lo conosce. Meglio nessuna quota che una quota su un
  // carrello piu' piccolo di quello che si paga. Stessa guardia nel resolver
  // usato dal checkout (`resolveExtraEuShipping`), cosi' il checkout non manda
  // comunque gli sku-pack alla Pi.
  const hasPackLine = items.some((item) => isPackSku(item.sku))
  if (hasPackLine) {
    return NextResponse.json(
      { error: 'Per questo carrello la spedizione si quota con la base prudenziale' },
      { status: 409 },
    )
  }

  const now = Date.now()
  if (isRateLimited(clientKey(req), now)) {
    return NextResponse.json({ error: 'Troppe richieste' }, { status: 429 })
  }

  const city = boundedString(request.city, 80) ?? ''
  const postalCode = boundedString(request.postalCode, 16) ?? ''
  const fingerprint = cartFingerprint(items, country)
  // La quota dipende ANCHE dalla destinazione: CAP e citta' viaggiano nella
  // richiesta al servizio e cambiano il prezzo. La chiave di cache e della
  // chiamata in volo li porta, altrimenti una quota calcolata per un CAP
  // verrebbe servita — e firmata — per un altro (misurato in review: 4058 poi
  // 8001 restituiva il prezzo di 4058 senza nuove chiamate).
  const destinationKey = `${postalCode.toUpperCase()}|${city.toUpperCase()}`
  const cacheKey = `${fingerprint}:${subtotalCents}:${destinationKey}`
  // Il secondo passaggio del carrello (il primo totale e' gia' a schermo) puo'
  // aspettare la quota che sta gia' arrivando; il primo passaggio no.
  const followUp = request.followUp === true
  const resolutionArgs = {
    countryCode: country,
    goodsCents: subtotalCents,
    destination: { zip: postalCode, city },
    items: items.map((item) => ({ sku: item.sku, quantity: item.quantity })),
  }

  let resolution = readCache(cacheKey, now)
  if (!resolution) {
    // La stessa chiamata al servizio serve il primo passaggio (che aspetta
    // `LANDED_COST_TIMEOUT_MS`, 1,5 s) e il secondo (che aspetta fino a
    // `FOLLOW_UP_WAIT_MS`): nessuna seconda fattura doganale, nessuna seconda
    // quotazione a freddo.
    const settled = await waitFor(
      sharedOutcome(cacheKey, resolutionArgs),
      followUp ? FOLLOW_UP_WAIT_MS : firstTotalWaitMs(),
    )
    // Tempo scaduto: si risponde con la base prudenziale senza rete, mentre la
    // chiamata continua e depositera' la quota viva in cache per il secondo
    // passaggio.
    const outcome = settled ?? await offlineOutcome(resolutionArgs)
    if (outcome.status === 'import_mode_none_available') {
      return NextResponse.json(
        {
          error: 'Per questa destinazione non possiamo completare l\'ordine online: scrivici e lo quotiamo.',
          code: 'extra_eu_no_import_mode',
        },
        { status: 409 },
      )
    }
    if (outcome.status !== 'ok') {
      return NextResponse.json(
        {
          error: 'Per questa destinazione non esiste una base di prezzo: non si vende',
          code: 'extra_eu_no_price_base',
        },
        { status: 409 },
      )
    }
    resolution = outcome.resolution
    writeCache(cacheKey, resolution, Date.now())
  }

  // Un gettone per OGNI modalita' acquistabile: ognuno congela il prezzo della
  // propria modalita', cosi' il checkout non puo' incassare il prezzo di una
  // modalita' diversa da quella scelta.
  const modes = resolution.modes
  const quoteTokens: Record<string, string | null> = {}
  for (const block of purchasableModes(modes)) {
    quoteTokens[block.mode] = signQuoteToken({
      countryCode: country,
      fingerprint,
      costCents: block.priceCents as number,
      mode: block.mode,
    })
  }
  // Percorso a una sola opzione (servizio senza `modes`): il prezzo e' quello
  // DDP prudenziale o live, e il gettone porta la modalita' che quel prezzo
  // acquista.
  if (modes === null) {
    quoteTokens[resolution.mode] = signQuoteToken({
      countryCode: country,
      fingerprint,
      costCents: resolution.costCents,
      mode: resolution.mode,
    })
  }

  const firstPurchasable = purchasableModes(modes)[0] ?? null

  return NextResponse.json({
    country,
    // Prezzo della prima modalita' acquistabile (DAP quando c'e'): e' quello che
    // mostra un client che non conosce ancora `modes`.
    costCents: firstPurchasable?.priceCents ?? resolution.costCents,
    source: resolution.source,
    verified: resolution.verified,
    // Il costo e il margine restano sul server: al browser serve il PREZZO, non
    // da cosa e' composto il nostro margine.
    minimumChargeApplied: resolution.minimumChargeApplied,
    // Le due modalita', con il prezzo di ciascuna, nella STESSA forma in cui il
    // servizio le dichiara (`price_cents`): il browser le rilegge con
    // `parseQuoteModes`, cioe' con lo stesso parser fail-closed del server. Una
    // seconda forma (camelCase) farebbe scartare al client ogni blocco e la
    // scelta DAP/DDP non comparirebbe mai.
    modes: modes === null
      ? null
      : modes.map((block) => ({
          mode: block.mode,
          available: block.available,
          price_cents: block.priceCents,
          carrier: block.carrier,
          reason: block.reason,
        })),
    quoteToken: quoteTokens[resolution.mode] ?? null,
    quoteTokens,
    checkoutInvoiceNumber: resolution.quote?.checkoutInvoiceNumber ?? null,
    quoteExpiresAt: resolution.quote?.expiresAt ?? null,
  })
}
