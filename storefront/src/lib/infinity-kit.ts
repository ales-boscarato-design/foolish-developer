import type { Product, ProductVariant } from '@/lib/cms'

export const INFINITY_FORMATS = {
  single: { id: 'single', cells: '1×1', skuCode: '1X1', dimensions: '15 × 15 cm', note: '1 pelle · 15 × 15 cm', imageBase: 'singola' },
  long: { id: 'long', cells: '3×1', skuCode: '3X1', dimensions: '45 × 15 cm', note: '3 pelli · 45 × 15 cm', imageBase: 'rettangolo' },
  square: { id: 'square', cells: '2×2', skuCode: '2X2', dimensions: '30 × 30 cm', note: '4 pelli · 30 × 30 cm', imageBase: 'quadrato' },
  wide: { id: 'wide', cells: '3×2', skuCode: '3X2', dimensions: '45 × 30 cm', note: '6 pelli · 45 × 30 cm', imageBase: 'estesa' },
  grid: { id: 'grid', cells: '3×3', skuCode: '3X3', dimensions: '45 × 45 cm', note: '9 pelli · 45 × 45 cm', imageBase: 'nove' },
} as const

/**
 * Finiture di lancio: riguardano la cornice e le basi, non la superficie in silicone.
 * `assetColor` è la variante del render (`<formato>-<assetColor>.webp`) e ogni finitura di
 * lancio ne ha una; `assetIndicative` dichiara che la tinta è un'approssimazione: i campioni
 * fisici possono differire, quindi l'annotazione in pagina è obbligatoria.
 *
 * `grafite` è l'identificativo interno storico del nero: conserva lo SKU `GRA` e l'asset
 * esistente, mentre l'etichetta commerciale di lancio è «Nero opaco».
 */
export interface InfinityFinishDefinition {
  id: string
  skuCode: string
  label: string
  assetColor: string
  assetIndicative: boolean
}

export const INFINITY_FINISHES = {
  avorio: { id: 'avorio', skuCode: 'AVO', label: 'Bianco avorio', assetColor: 'avorio', assetIndicative: true },
  grafite: { id: 'grafite', skuCode: 'GRA', label: 'Nero opaco', assetColor: 'grafite', assetIndicative: true },
  legno: { id: 'legno', skuCode: 'LEG', label: 'Legno chiaro', assetColor: 'legno', assetIndicative: true },
} as const satisfies Record<string, InfinityFinishDefinition>

/**
 * SKU del rosso ossido già assegnati: restano registrati per gli ordini storici, ma la
 * finitura è esclusa dal lancio e non è selezionabile. `infinityVariantSku` non li genera:
 * il codice commerciale `OSS` e i suoi asset non vanno riusati per un'altra finitura.
 */
export const INFINITY_LEGACY_FINISHES = {
  ossido: { id: 'ossido', skuCode: 'OSS', label: 'Rosso ossido' },
} as const

export type InfinityFormatId = keyof typeof INFINITY_FORMATS
export type InfinityFinishId = keyof typeof INFINITY_FINISHES

export const INFINITY_DEFAULT_FINISH_ID: InfinityFinishId = 'grafite'

/** SKU di una variante di lancio; un colore fuori dalle tre finiture non produce SKU. */
export function infinityVariantSku(formatId: string, finishId: string): string | null {
  const format = INFINITY_FORMATS[formatId as InfinityFormatId]
  const finish = INFINITY_FINISHES[finishId as InfinityFinishId]
  return format && finish ? `INF-${format.skuCode}-${finish.skuCode}` : null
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

export function readInfinitySelection(product: Product, formatId: string, finishId: string): InfinitySelection {
  const sku = infinityVariantSku(formatId, finishId)
  return readVariantSelection(sku ? product.variants.find(item => item.sku === sku) ?? null : null, sku)
}

export function infinityFormatPrice(product: Product, formatId: string): { priceCents: number | null; consistent: boolean } {
  if (!INFINITY_FORMATS[formatId as InfinityFormatId]) return { priceCents: null, consistent: false }
  const values = Object.keys(INFINITY_FINISHES).map(finish => readInfinitySelection(product, formatId, finish).priceCents)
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
 * Se le finiture hanno prezzi diversi in CMS la riga resta senza prezzo (il configuratore mostra
 * il prezzo reale della combinazione scelta) invece di attribuire un prezzo fisso che il checkout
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
 * `foolish-infinity`: prezzo e disponibilità del listino sono quindi gli stessi che il
 * checkout rilegge, e un articolo entra in pagina solo quando il catalogo ha davvero lo SKU,
 * un prezzo valido e uno stato acquistabile.
 *
 * `INFINITY_PART_CATALOG` è la tabella di aggancio: gli SKU sono il contratto concordato con
 * il catalogo, non record esistenti. Finché il CMS non li crea (vedi
 * `storefront/docs/infinity-listino.md`) il listino mostra «Non ancora in vendita», senza
 * importi ipotetici.
 *
 * I fissaggi non hanno un prezzo approvato e restano fuori dal lancio: sono compresi nel
 * prezzo del lato Ogiva (2 cassette, 2 perni e 2 chiavi per lato) e non si vendono a parte.
 */
export type InfinityPartId = 'skin' | 'base' | 'side' | 'corner'

export interface InfinityPartDefinition {
  id: InfinityPartId
  label: string
  detail: string
}

export const INFINITY_PARTS: readonly InfinityPartDefinition[] = [
  { id: 'skin', label: 'Pelle Infinity con base', detail: 'Una pelle con la sua base.' },
  { id: 'base', label: 'Base di ricambio', detail: 'Per una pelle già in uso.' },
  { id: 'side', label: 'Lato Ogiva con fissaggi', detail: '2 cassette, 2 perni e 2 chiavi inclusi.' },
  { id: 'corner', label: 'Angolo Ogiva', detail: 'Per chiudere il perimetro della cornice.' },
]

export type InfinityPartCatalog = Partial<Record<InfinityPartId, string | null>>

/** Mapping di attivazione: gli SKU che il catalogo deve creare. Nessun record è ancora in CMS. */
export const INFINITY_PART_CATALOG: InfinityPartCatalog = {
  skin: 'INF-PELLA-BASE',
  base: 'INF-BASE-RIC',
  side: 'INF-LATO-OGIVA',
  corner: 'INF-ANGOLO-OGIVA',
}

export interface InfinityPartPrice {
  id: InfinityPartId
  label: string
  detail: string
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
    return [{ id: part.id, label: part.label, detail: part.detail, sku: selection.sku, priceCents: selection.priceCents }]
  })
}
