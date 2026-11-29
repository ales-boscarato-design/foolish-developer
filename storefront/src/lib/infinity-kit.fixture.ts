// FIXTURE DI TEST E DI SEMINA — non è stock reale; i prezzi vengono dal listino approvato, la disponibilità è ipotetica e non va usata per attivare la vendita.
import type { Product } from './cms'
import { INFINITY_COLORS, INFINITY_FORMATS } from './infinity-kit'

export const APPROVED_KIT_PRICE_CENTS = { single: 2195, long: 5738, square: 6560, wide: 9200, grid: 12188 } as const
const euro = (cents: number) => cents / 100

export const infinityKitFixture: Product = {
  id: 'infinity-fixture', name: 'FOOLISH INFINITY — Kit tela componibile', slug: 'foolish-infinity',
  section: 'tattoo', active: true, limitedStock: false, order: 0, basePrice: 21.95,
  shortDescription: 'Kit componibile FOOLISH INFINITY.', images: [], attributes: [],
  variants: Object.entries(INFINITY_FORMATS).flatMap(([formatId, format]) =>
    Object.values(INFINITY_COLORS).map(color => ({
      sku: `INF-${format.skuCode}-${color.skuCode}`,
      label: `${format.cells} · ${color.label}`,
      price: euro(APPROVED_KIT_PRICE_CENTS[formatId as keyof typeof APPROVED_KIT_PRICE_CENTS]),
      stockStatus: 'available' as const,
      dimensions: format.dimensions,
      validCombinations: [],
    })),
  ),
}
