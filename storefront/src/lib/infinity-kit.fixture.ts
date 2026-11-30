// FIXTURE DI TEST E DI SEMINA — non è stock reale; i prezzi vengono dal listino approvato, la disponibilità è ipotetica e non va usata per attivare la vendita.
import type { Product, ProductVariant } from './cms'
import { INFINITY_FINISHES, INFINITY_FORMATS, INFINITY_PART_CATALOG, infinityPartSku, type InfinityPartId } from './infinity-kit'

export const APPROVED_KIT_PRICE_CENTS = { single: 2195, long: 5738, square: 6560, wide: 9200, grid: 12188 } as const
/** Prezzi approvati dei ricambi. Vivono solo qui: il listino li mostra dal catalogo. */
export const APPROVED_PART_PRICE_CENTS = { skin: 1450, base: 400, side: 200, corner: 200 } as const
const euro = (cents: number) => cents / 100

export const infinityKitFixture: Product = {
  id: 'infinity-fixture', name: 'FOOLISH INFINITY — Kit tela componibile', slug: 'foolish-infinity',
  section: 'tattoo', active: true, limitedStock: false, order: 0, basePrice: 21.95,
  madeToOrder: true, productionDays: 2, shippingDays: 2,
  shortDescription: 'Kit componibile FOOLISH INFINITY.', images: [], attributes: [],
  variants: Object.entries(INFINITY_FORMATS).flatMap(([formatId, format]) =>
    Object.values(INFINITY_FINISHES).map(finish => ({
      sku: `INF-${format.skuCode}-${finish.skuCode}`,
      label: `${format.cells} · ${finish.label}`,
      price: euro(APPROVED_KIT_PRICE_CENTS[formatId as keyof typeof APPROVED_KIT_PRICE_CENTS]),
      stockStatus: 'available' as const,
      dimensions: format.dimensions,
      validCombinations: [],
    })),
  ),
}

const partLabels: Record<InfinityPartId, string> = {
  skin: 'Pelle Infinity con base',
  base: 'Base di ricambio',
  side: 'Lato Ogiva con fissaggi',
  corner: 'Angolo Ogiva',
}

/**
 * Fixture con la pelle e i quattro ricambi approvati agganciati allo stesso prodotto di
 * catalogo. Serve a provare listino, carrello e checkout con 1450/400/200/200: gli SKU sono
 * quelli del mapping di attivazione (uno per finitura, stesso prezzo), la disponibilità resta
 * ipotetica.
 */
export const infinityPartsFixture: Product = {
  ...infinityKitFixture,
  variants: [
    ...infinityKitFixture.variants,
    ...(Object.keys(INFINITY_PART_CATALOG) as InfinityPartId[]).flatMap(partId =>
      Object.values(INFINITY_FINISHES).map(finish => ({
        sku: infinityPartSku(partId, finish.id) as string,
        label: `${partLabels[partId]} · ${finish.label}`,
        price: euro(APPROVED_PART_PRICE_CENTS[partId]),
        stockStatus: 'available' as const,
        dimensions: '15 × 15 cm',
        validCombinations: [],
      } satisfies ProductVariant)),
    ),
  ],
}

/** Variante del rosso ossido: serve solo a provare che una finitura fuori lancio non è selezionabile. */
export const infinityLegacyOssidoVariant = {
  sku: 'INF-1X1-OSS',
  label: '1×1 · Rosso ossido',
  price: euro(APPROVED_KIT_PRICE_CENTS.single),
  stockStatus: 'available' as const,
  dimensions: '15 × 15 cm',
  validCombinations: [],
} satisfies ProductVariant
