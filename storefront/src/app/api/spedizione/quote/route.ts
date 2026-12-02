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
  resolveExtraEuShippingOutcome,
  signQuoteToken,
  type ExtraEuShippingResolution,
} from '@/lib/landed-cost'
import { checkUkImportRule, purchasableModes, ukGbpPerEurRate } from '@/lib/import-mode'

export const dynamic = 'force-dynamic'

/** Il servizio di quota crea documenti doganali: non e' spammabile. */
const RATE_LIMIT_WINDOW_MS = 10 * 60 * 1000
const RATE_LIMIT_MAX = 40
/** Cache breve: assorbe i cambi di indirizzo del checkout senza ribattere la Pi. */
const CACHE_TTL_MS = 60_000

interface CacheEntry {
  resolution: ExtraEuShippingResolution
  expiresAt: number
}

const quoteCache = new Map<string, CacheEntry>()
const rateLimitHits = new Map<string, number[]>()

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
  if (quoteCache.size > 500) quoteCache.clear()
  quoteCache.set(key, { resolution, expiresAt: now + CACHE_TTL_MS })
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

  const request = body as { country?: unknown; city?: unknown; postalCode?: unknown; items?: unknown }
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
  const cacheKey = `${fingerprint}:${subtotalCents}`

  let resolution = readCache(cacheKey, now)
  if (!resolution) {
    const outcome = await resolveExtraEuShippingOutcome({
      countryCode: country,
      goodsCents: subtotalCents,
      destination: { zip: postalCode, city },
      items: items.map((item) => ({ sku: item.sku, quantity: item.quantity })),
      // QUESTA rotta deve solo MOSTRARE: con due modalita' acquistabili e
      // nessuna scelta restituisce l'anteprima (`modeChosen:false`) col prezzo
      // della prima, cosi' il carrello mostra le due opzioni. Il checkout NON
      // passa questo flag: li' senza scelta resta `import_mode_required`.
      allowUnselectedModePreview: true,
    })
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
    writeCache(cacheKey, resolution, now)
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
