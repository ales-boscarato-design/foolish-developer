/**
 * La knowledge base della chat di assistenza: SOLO fatti costruiti dal codice.
 *
 * Il modello non legge il CMS, non legge `shipping.ts`, non legge i termini: la
 * rotta gli passa questo blocco di testo e gli chiede di comporre una frase
 * sopra quei fatti. Prezzi, tariffe, soglie, paesi e giorni nascono qui dalle
 * stesse costanti che usa il checkout; i testi legali arrivano da
 * `messages/it.json` (namespace `termini`) con i segnaposto gia' sostituiti.
 *
 * Se il catalogo non risponde, la funzione NON lancia: restituisce
 * `state: 'unavailable'` e il contesto lo dichiara. Un assistente che tace e'
 * meglio di un assistente che inventa un prezzo.
 *
 * Server-only: nessun import di React o di moduli client.
 */

import {
  ALLOWED_SHIPPING_COUNTRIES,
  COUNTRY_SHIPPING_COST_OVERRIDES,
  FLAT_ZONE_CONFIG,
} from './shipping'
import { formatEuro, formatWholeMoney } from './money'
import { SUPPORT_EMAIL } from './chat-i18n'
import itMessages from '../../messages/it.json'

export const SUPPORT_CMS_URL =
  process.env.PAYLOAD_PUBLIC_URL || 'https://cms-production-1e56.up.railway.app'
export const SUPPORT_PRODUCTS_URL = `${SUPPORT_CMS_URL}/api/products?limit=100&depth=0`
export const CATALOG_TIMEOUT_MS = 6000

const MAX_PRODUCTS = 40
const DEFAULT_SHIPPING_DAYS = 3

export interface KbProduct {
  slug: string
  name: string
  shortDescription: string | null
  madeToOrder: boolean
  productionDays: number | null
  shippingDays: number | null
  priceMin: number | null
  priceMax: number | null
  stockStatuses: string[]
}

export interface KbShippingFacts {
  italy: { cost: number; freeAbove: number }
  europe: { cost: number; freeAbove: number }
  malta: number
  cyprus: number
  countries: readonly string[]
}

export interface KbTermsFacts {
  seller: string
  pricing: string
  shipping: string
  withdrawal: string
  warranty: string
}

export interface SupportKb {
  catalog: { state: 'ok' | 'unavailable'; products: KbProduct[] }
  shipping: KbShippingFacts
  terms: KbTermsFacts
}

export type ProductsFetcher = (
  url: string,
  init?: { signal?: AbortSignal },
) => Promise<{ ok: boolean; status: number; json: () => Promise<unknown> }>

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function productionDayCount(value: unknown): number | null {
  return typeof value === 'number' && Number.isInteger(value) && value >= 0 ? value : null
}

function shippingDayCount(value: unknown): number | null {
  return typeof value === 'number' && Number.isFinite(value) && value >= 0 ? value : null
}

function shippingFacts(): KbShippingFacts {
  return {
    italy: { cost: FLAT_ZONE_CONFIG.IT.cost, freeAbove: FLAT_ZONE_CONFIG.IT.freeAbove },
    europe: { cost: FLAT_ZONE_CONFIG.EU.cost, freeAbove: FLAT_ZONE_CONFIG.EU.freeAbove },
    malta: COUNTRY_SHIPPING_COST_OVERRIDES.MT ?? FLAT_ZONE_CONFIG.EU.cost,
    cyprus: COUNTRY_SHIPPING_COST_OVERRIDES.CY ?? FLAT_ZONE_CONFIG.EU.cost,
    countries: ALLOWED_SHIPPING_COUNTRIES,
  }
}

function fillPlaceholders(text: string): string {
  const shipping = shippingFacts()
  return text
    .replace(/\{email\}/g, SUPPORT_EMAIL)
    .replace(/\{cost\}/g, formatEuro('it', shipping.italy.cost))
    .replace(/\{amount\}/g, formatWholeMoney('it', shipping.italy.freeAbove))
    .replace(/\{malta\}/g, formatEuro('it', shipping.malta))
    .replace(/\{cyprus\}/g, formatEuro('it', shipping.cyprus))
}

/** I testi legali, gia' nella forma che il modello puo' citare. */
function termsFacts(): KbTermsFacts {
  const termini = itMessages.termini
  return {
    seller: fillPlaceholders(termini.sellerText),
    pricing: fillPlaceholders(termini.pricingText),
    shipping: fillPlaceholders(termini.shippingText),
    withdrawal: fillPlaceholders(`${termini.withdrawalText1} ${termini.withdrawalText2}`),
    warranty: fillPlaceholders(termini.warrantyText),
  }
}

function toKbProduct(doc: unknown): { product: KbProduct; order: number | null } | null {
  if (!isRecord(doc)) return null
  if (doc.active !== true || doc.unlisted === true) return null
  if (typeof doc.slug !== 'string' || doc.slug.trim() === '') return null
  if (typeof doc.name !== 'string' || doc.name.trim() === '') return null

  const variants = Array.isArray(doc.variants) ? doc.variants : []
  const prices: number[] = []
  const stockStatuses: string[] = []
  for (const variant of variants) {
    if (!isRecord(variant)) continue
    if (typeof variant.price === 'number' && Number.isFinite(variant.price) && variant.price > 0) {
      prices.push(variant.price)
    }
    if (typeof variant.stockStatus === 'string' && variant.stockStatus.trim() !== '') {
      const status = variant.stockStatus.trim()
      if (!stockStatuses.includes(status)) stockStatuses.push(status)
    }
  }

  return {
    product: {
      slug: doc.slug.trim(),
      name: doc.name.trim(),
      shortDescription:
        typeof doc.shortDescription === 'string' && doc.shortDescription.trim() !== ''
          ? doc.shortDescription.trim()
          : null,
      madeToOrder: doc.madeToOrder === true,
      productionDays: productionDayCount(doc.productionDays),
      shippingDays: shippingDayCount(doc.shippingDays),
      priceMin: prices.length > 0 ? Math.min(...prices) : null,
      priceMax: prices.length > 0 ? Math.max(...prices) : null,
      stockStatuses,
    },
    order:
      typeof doc.order === 'number' && Number.isFinite(doc.order) ? doc.order : null,
  }
}

function unavailableCatalog(): SupportKb {
  return {
    catalog: { state: 'unavailable', products: [] },
    shipping: shippingFacts(),
    terms: termsFacts(),
  }
}

export async function buildSupportKb(options?: {
  fetchProducts?: ProductsFetcher
  timeoutMs?: number
}): Promise<SupportKb> {
  const fetcher: ProductsFetcher =
    options?.fetchProducts ??
    (async (url, init) => {
      const response = await fetch(url, { signal: init?.signal })
      return {
        ok: response.ok,
        status: response.status,
        json: () => response.json() as Promise<unknown>,
      }
    })
  const timeoutMs = options?.timeoutMs ?? CATALOG_TIMEOUT_MS

  const controller = new AbortController()
  let timer: ReturnType<typeof setTimeout> | undefined
  const timeout = new Promise<never>((_, reject) => {
    timer = setTimeout(() => {
      controller.abort()
      reject(new Error('catalog timeout'))
    }, timeoutMs)
  })

  try {
    const response = await Promise.race([
      fetcher(SUPPORT_PRODUCTS_URL, { signal: controller.signal }),
      timeout,
    ])
    if (!response.ok || response.status < 200 || response.status >= 300) {
      return unavailableCatalog()
    }
    const body = await response.json()
    if (!isRecord(body) || !Array.isArray(body.docs)) return unavailableCatalog()

    const products = body.docs
      .map(toKbProduct)
      .filter((entry): entry is { product: KbProduct; order: number | null } => entry !== null)
      .sort((left, right) => {
        if (left.order !== null && right.order !== null) {
          return left.order - right.order || left.product.name.localeCompare(right.product.name, 'it')
        }
        if (left.order !== null) return -1
        if (right.order !== null) return 1
        return left.product.name.localeCompare(right.product.name, 'it')
      })
      .slice(0, MAX_PRODUCTS)
      .map((entry) => entry.product)

    return {
      catalog: { state: 'ok', products },
      shipping: shippingFacts(),
      terms: termsFacts(),
    }
  } catch {
    return unavailableCatalog()
  } finally {
    if (timer !== undefined) clearTimeout(timer)
  }
}

/**
 * La stessa formula della scheda prodotto (`ProductDetail.tsx`):
 * produzione + transito, con il transito che ricade su 3 giorni se assente.
 * `null` quando la produzione non e' dichiarata: senza quel dato non c'e' una
 * stima da dare.
 */
export function estimateDeliveryDays(product: {
  productionDays?: number | null
  shippingDays?: number | null
}): number | null {
  const production = product.productionDays
  if (typeof production !== 'number' || !Number.isInteger(production) || production < 0) {
    return null
  }
  const shipping =
    typeof product.shippingDays === 'number'
    && Number.isFinite(product.shippingDays)
    && product.shippingDays >= 0
      ? product.shippingDays
      : DEFAULT_SHIPPING_DAYS
  return production + shipping
}

function priceRange(product: KbProduct, locale: string): string {
  if (product.priceMin === null || product.priceMax === null) return 'prezzo non disponibile'
  if (product.priceMin === product.priceMax) return formatEuro(locale, product.priceMin)
  return `${formatEuro(locale, product.priceMin)} – ${formatEuro(locale, product.priceMax)}`
}

function deliveryLine(product: KbProduct): string {
  if (product.productionDays === null || !Number.isInteger(product.productionDays)) {
    const transit =
      typeof product.shippingDays === 'number' ? product.shippingDays : DEFAULT_SHIPPING_DAYS
    return `solo transito ${transit} giorni: la produzione non e' dichiarata`
  }
  const total = estimateDeliveryDays(product)
  const transit =
    typeof product.shippingDays === 'number' ? product.shippingDays : DEFAULT_SHIPPING_DAYS
  return `produzione ${product.productionDays} giorni + transito ${transit} giorni = stima ${total} giorni`
}

/**
 * Il blocco che il modello legge. E' scritto in italiano (il modello traduce
 * nella lingua del cliente) e non contiene nessun numero scritto a mano: ogni
 * cifra viene dalle costanti di spedizione, dal catalogo o dai testi termini.
 */
export function renderKbContext(kb: SupportKb, locale: string): string {
  const lines: string[] = ['CONTESTO VERIFICATO DAL CODICE DEL NEGOZIO']
  lines.push('')

  if (kb.catalog.state === 'unavailable') {
    lines.push(
      'Catalogo CMS live: NON verificabile in questo momento. Non citare prezzi, disponibilita\' o giorni di consegna dei prodotti: non sono stati verificati.',
    )
  } else {
    lines.push(`Catalogo CMS live: ${kb.catalog.products.length} prodotti verificati.`)
    for (const product of kb.catalog.products) {
      lines.push(`- ${product.name} (slug: ${product.slug})`)
      lines.push(`  Descrizione: ${product.shortDescription ?? 'nessuna descrizione breve'}`)
      lines.push(`  Fascia di prezzo: ${priceRange(product, locale)}`)
      lines.push(
        `  Disponibilita': ${product.stockStatuses.length > 0 ? product.stockStatuses.join(', ') : 'non dichiarata'}`,
      )
      lines.push(`  Consegna: ${deliveryLine(product)}`)
    }
  }

  lines.push('')
  lines.push('Tariffe di spedizione (dalle costanti del checkout):')
  lines.push(
    `- Italia: ${formatEuro(locale, kb.shipping.italy.cost)} · gratuita sopra ${formatWholeMoney(locale, kb.shipping.italy.freeAbove)}€`,
  )
  lines.push(
    `- Unione Europea: ${formatEuro(locale, kb.shipping.europe.cost)} · gratuita sopra ${formatWholeMoney(locale, kb.shipping.europe.freeAbove)}€`,
  )
  lines.push(
    `- Malta: ${formatEuro(locale, kb.shipping.malta)} · Cipro: ${formatEuro(locale, kb.shipping.cyprus)} · gratuita sopra ${formatWholeMoney(locale, kb.shipping.europe.freeAbove)}€`,
  )
  lines.push(`- Paesi serviti: ${kb.shipping.countries.join(', ')}`)
  lines.push(
    '- Extra-UE: il costo si calcola al checkout; in chat non si danno cifre doganali.',
  )

  lines.push('')
  lines.push('Fatti dai termini ufficiali:')
  lines.push(`- Venditore: ${kb.terms.seller}`)
  lines.push(`- Prezzi: ${kb.terms.pricing}`)
  lines.push(`- Spedizioni: ${kb.terms.shipping}`)
  lines.push(`- Recesso: ${kb.terms.withdrawal}`)
  lines.push(`- Garanzia: ${kb.terms.warranty}`)

  return lines.join('\n')
}
