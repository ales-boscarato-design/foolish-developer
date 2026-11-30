import type { Product, ProductVariant } from '@/lib/cms'

export const INFINITY_FORMATS = {
  single: { id: 'single', cells: '1×1', skuCode: '1X1', dimensions: '15 × 15 cm', note: '1 pelle · 15 × 15 cm', imageBase: 'singola' },
  long: { id: 'long', cells: '3×1', skuCode: '3X1', dimensions: '45 × 15 cm', note: '3 pelli · 45 × 15 cm', imageBase: 'rettangolo' },
  square: { id: 'square', cells: '2×2', skuCode: '2X2', dimensions: '30 × 30 cm', note: '4 pelli · 30 × 30 cm', imageBase: 'quadrato' },
  wide: { id: 'wide', cells: '3×2', skuCode: '3X2', dimensions: '45 × 30 cm', note: '6 pelli · 45 × 30 cm', imageBase: 'estesa' },
  grid: { id: 'grid', cells: '3×3', skuCode: '3X3', dimensions: '45 × 45 cm', note: '9 pelli · 45 × 45 cm', imageBase: 'nove' },
} as const

export const INFINITY_COLORS = {
  grafite: { id: 'grafite', skuCode: 'GRA', label: 'Nero grafite' },
  avorio: { id: 'avorio', skuCode: 'AVO', label: 'Avorio' },
  ossido: { id: 'ossido', skuCode: 'OSS', label: 'Rosso ossido' },
} as const

export type InfinityFormatId = keyof typeof INFINITY_FORMATS
export type InfinityColorId = keyof typeof INFINITY_COLORS

export function infinityVariantSku(formatId: string, colorId: string): string | null {
  const format = INFINITY_FORMATS[formatId as InfinityFormatId]
  const color = INFINITY_COLORS[colorId as InfinityColorId]
  return format && color ? `INF-${format.skuCode}-${color.skuCode}` : null
}

export interface InfinitySelection {
  state: 'orderable' | 'unavailable' | 'missing'
  sku: string | null
  priceCents: number | null
  variant: ProductVariant | null
}

/** Unica lettura di una variante di catalogo: `readInfinitySelection` e il listino passano da qui. */
function readVariantSelection(variant: ProductVariant | null, sku: string | null): InfinitySelection {
  if (!variant) return { state: 'missing', sku, priceCents: null, variant: null }
  const price = variant.price as unknown
  if (typeof price !== 'number' || !Number.isFinite(price) || price <= 0) {
    return { state: variant.stockStatus === 'unavailable' ? 'unavailable' : 'missing', sku, priceCents: null, variant }
  }
  const priceCents = Math.round(price * 100)
  if (!Number.isSafeInteger(priceCents) || priceCents <= 0) return { state: variant.stockStatus === 'unavailable' ? 'unavailable' : 'missing', sku, priceCents: null, variant }
  if (variant.stockStatus === 'unavailable') return { state: 'unavailable', sku, priceCents, variant }
  if (variant.stockStatus !== 'available' && variant.stockStatus !== 'low') return { state: 'missing', sku, priceCents: null, variant }
  return { state: 'orderable', sku, priceCents, variant }
}

export function readInfinitySelection(product: Product, formatId: string, colorId: string): InfinitySelection {
  const sku = infinityVariantSku(formatId, colorId)
  return readVariantSelection(sku ? product.variants.find(item => item.sku === sku) ?? null : null, sku)
}

export function infinityFormatPrice(product: Product, formatId: string): { priceCents: number | null; consistent: boolean } {
  if (!INFINITY_FORMATS[formatId as InfinityFormatId]) return { priceCents: null, consistent: false }
  const values = Object.keys(INFINITY_COLORS).map(color => readInfinitySelection(product, formatId, color).priceCents)
  if (values.some(value => value === null)) return { priceCents: null, consistent: false }
  const first = values[0]!
  return { priceCents: values.every(value => value === first) ? first : null, consistent: values.every(value => value === first) }
}

export interface InfinityPriceRow {
  id: InfinityFormatId
  label: string
  /** Prezzo del kit completo letto dal catalogo; `null` = il checkout non confermerebbe un prezzo unico. */
  priceCents: number | null
}

/**
 * Righe del listino «Kit completi»: stessa funzione del configuratore, nessun importo nel codice.
 * Se i colori hanno prezzi diversi in CMS la riga resta senza prezzo (il configuratore mostra il
 * prezzo reale della combinazione scelta) invece di attribuire un prezzo fisso che il checkout
 * non riconoscerebbe.
 */
export function infinityPriceList(product: Product): InfinityPriceRow[] {
  return Object.values(INFINITY_FORMATS).map(format => {
    const { priceCents, consistent } = infinityFormatPrice(product, format.id)
    return { id: format.id, label: format.note, priceCents: consistent ? priceCents : null }
  })
}

/**
 * Listino «Pelle e ricambi».
 *
 * La pelle Infinity con base e i ricambi sono varianti dello stesso prodotto di catalogo
 * `foolish-infinity` che il configuratore legge dal CMS: prezzo e disponibilità del listino
 * sono quindi gli stessi che il checkout rilegge, e un articolo entra in pagina solo quando
 * il catalogo ha davvero lo SKU, un prezzo valido e uno stato acquistabile.
 *
 * STATO DEL CATALOGO: nessuna di queste varianti esiste ancora. Gli agganci in
 * `INFINITY_PART_CATALOG` sono `null` e nessuno di questi valori è uno SKU produttivo:
 * vanno scritti qui gli SKU che il CMS assegnerà quando i record saranno creati (vedi
 * `storefront/docs/infinity-listino.md`). Fino ad allora il listino mostra il
 * fallback senza prezzi; non si espongono importi approvati in attesa di record, né le righe
 * «da confermare» dell'anteprima.
 */
export type InfinityPartId = 'skin' | 'base' | 'side' | 'corner' | 'clips'

export interface InfinityPartDefinition {
  id: InfinityPartId
  label: string
}

export const INFINITY_PARTS: readonly InfinityPartDefinition[] = [
  { id: 'skin', label: 'Pelle Infinity con base' },
  { id: 'base', label: 'Base di ricambio' },
  { id: 'side', label: 'Lato Ogiva con fissaggi' },
  { id: 'corner', label: 'Angolo Ogiva' },
  { id: 'clips', label: 'Fissaggi di ricambio' },
]

export type InfinityPartCatalog = Partial<Record<InfinityPartId, string | null>>

export const INFINITY_PART_CATALOG: InfinityPartCatalog = {
  skin: null,
  base: null,
  side: null,
  corner: null,
  clips: null,
}

export interface InfinityPartPrice {
  id: InfinityPartId
  label: string
  sku: string
  priceCents: number
}

export function infinityPartSelection(product: Product, partId: InfinityPartId, catalog: InfinityPartCatalog = INFINITY_PART_CATALOG): InfinitySelection {
  const sku = catalog[partId] ?? null
  if (!sku) return { state: 'missing', sku: null, priceCents: null, variant: null }
  return readVariantSelection(product.variants.find(item => item.sku === sku) ?? null, sku)
}

/** Solo gli articoli pubblicabili: SKU di catalogo, prezzo valido e stato acquistabile. */
export function infinityParts(product: Product, catalog: InfinityPartCatalog = INFINITY_PART_CATALOG): InfinityPartPrice[] {
  return INFINITY_PARTS.flatMap(part => {
    const selection = infinityPartSelection(product, part.id, catalog)
    if (selection.state !== 'orderable' || selection.priceCents === null || !selection.sku) return []
    return [{ id: part.id, label: part.label, sku: selection.sku, priceCents: selection.priceCents }]
  })
}
