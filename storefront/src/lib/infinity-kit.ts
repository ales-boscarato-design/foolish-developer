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

export function readInfinitySelection(product: Product, formatId: string, colorId: string): InfinitySelection {
  const sku = infinityVariantSku(formatId, colorId)
  const variant = sku ? product.variants.find(item => item.sku === sku) ?? null : null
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

export function infinityFormatPrice(product: Product, formatId: string): { priceCents: number | null; consistent: boolean } {
  if (!INFINITY_FORMATS[formatId as InfinityFormatId]) return { priceCents: null, consistent: false }
  const values = Object.keys(INFINITY_COLORS).map(color => readInfinitySelection(product, formatId, color).priceCents)
  if (values.some(value => value === null)) return { priceCents: null, consistent: false }
  const first = values[0]!
  return { priceCents: values.every(value => value === first) ? first : null, consistent: values.every(value => value === first) }
}
