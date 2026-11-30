import assert from 'node:assert/strict'
import test from 'node:test'
import {
  INFINITY_DEFAULT_FINISH_ID,
  INFINITY_FINISHES,
  INFINITY_FORMATS,
  INFINITY_LEGACY_FINISHES,
  INFINITY_PARTS,
  INFINITY_PART_CATALOG,
  infinityFormatPrice,
  infinityPartSelection,
  infinityParts,
  infinityPriceList,
  infinityVariantSku,
  readInfinitySelection,
} from './infinity-kit'
import {
  APPROVED_KIT_PRICE_CENTS,
  APPROVED_PART_PRICE_CENTS,
  infinityKitFixture,
  infinityLegacyOssidoVariant,
  infinityPartsFixture,
} from './infinity-kit.fixture'
import type { Product, ProductVariant } from './cms'

const finishes = Object.values(INFINITY_FINISHES)

test('tre finiture di lancio: Bianco avorio, Nero opaco, Legno chiaro', () => {
  assert.deepEqual(finishes.map(finish => finish.label), ['Bianco avorio', 'Nero opaco', 'Legno chiaro'])
  assert.deepEqual(finishes.map(finish => finish.skuCode), ['AVO', 'GRA', 'LEG'])
  assert.equal(INFINITY_DEFAULT_FINISH_ID, 'grafite')
  // La ripresa della cornice esiste solo per le prime due, dichiarata indicativa; legno non ha asset.
  assert.deepEqual(finishes.map(finish => finish.assetColor), ['avorio', 'grafite', null])
  assert.deepEqual(finishes.map(finish => finish.assetIndicative), [true, true, false])
})

test('il rosso ossido resta uno SKU legacy, fuori dal lancio e mai riusato per il legno', () => {
  assert.deepEqual(Object.keys(INFINITY_LEGACY_FINISHES), ['ossido'])
  assert.equal(INFINITY_LEGACY_FINISHES.ossido.skuCode, 'OSS')
  assert.notEqual(INFINITY_FINISHES.legno.skuCode, INFINITY_LEGACY_FINISHES.ossido.skuCode)
  for (const format of Object.keys(INFINITY_FORMATS)) {
    assert.equal(infinityVariantSku(format, 'ossido'), null)
    assert.equal(infinityVariantSku(format, 'legno'), `INF-${INFINITY_FORMATS[format as keyof typeof INFINITY_FORMATS].skuCode}-LEG`)
  }
  // Anche con una variante ossido disponibile in catalogo il modello non la seleziona.
  const withOssido: Product = { ...structuredClone(infinityKitFixture), variants: [...infinityKitFixture.variants, infinityLegacyOssidoVariant] }
  const legacy = readInfinitySelection(withOssido, 'single', 'ossido')
  assert.equal(legacy.state, 'missing')
  assert.equal(legacy.sku, null)
  assert.equal(legacy.priceCents, null)
})

test('15 SKU di lancio univoci e coerenti con la fixture', () => {
  const skus = Object.entries(INFINITY_FORMATS).flatMap(([format]) => finishes.map(finish => infinityVariantSku(format, finish.id)))
  assert.equal(new Set(skus).size, 15)
  assert.equal(skus.some(sku => sku?.endsWith('-OSS')), false)
  assert.deepEqual(new Set(skus), new Set(infinityKitFixture.variants.map(variant => variant.sku)))
})

for (const [formatId, expected] of Object.entries(APPROVED_KIT_PRICE_CENTS)) {
  test(`prezzo e disponibilità per ${formatId} su tutte e tre le finiture`, () => {
    for (const finish of finishes) {
      const selected = readInfinitySelection(infinityKitFixture, formatId, finish.id)
      assert.equal(selected.state, 'orderable', `${formatId}/${finish.id}`)
      assert.equal(selected.sku, infinityVariantSku(formatId, finish.id))
      assert.equal(selected.priceCents, expected)
    }
    assert.deepEqual(infinityFormatPrice(infinityKitFixture, formatId), { priceCents: expected, consistent: true })
  })
}

test('esaurito, mancante e prezzi malformati falliscono chiusi', () => {
  const unavailable = structuredClone(infinityKitFixture)
  unavailable.variants[0]!.stockStatus = 'unavailable'
  assert.equal(readInfinitySelection(unavailable, 'single', 'avorio').state, 'unavailable')
  assert.notEqual(readInfinitySelection(unavailable, 'single', 'avorio').state, 'orderable')
  const without = { ...infinityKitFixture, variants: infinityKitFixture.variants.slice(1) }
  assert.equal(readInfinitySelection(without, 'single', 'avorio').state, 'missing')
  for (const price of ['21,95', 0, Number.NaN, null]) {
    const malformed = structuredClone(infinityKitFixture) as Product
    ;(malformed.variants[0] as unknown as { price: unknown }).price = price
    const result = readInfinitySelection(malformed, 'single', 'avorio')
    assert.notEqual(result.state, 'orderable')
    assert.equal(result.priceCents, null)
  }
})

test('nessun app o componente importa la fixture di semina', async () => {
  const { spawnSync } = await import('node:child_process')
  const result = spawnSync('grep', ['-R', '-n', 'infinity-kit.fixture', 'src/app', 'src/components'], { cwd: new URL('../..', import.meta.url), encoding: 'utf8' })
  assert.equal(result.status, 1)
  assert.equal(result.stdout, '')
})

test('listino kit e configuratore leggono gli stessi centesimi dal catalogo', () => {
  const rows = infinityPriceList(infinityKitFixture)
  assert.deepEqual(rows.map(row => row.id), Object.keys(INFINITY_FORMATS))
  for (const row of rows) {
    assert.equal(row.priceCents, APPROVED_KIT_PRICE_CENTS[row.id])
    assert.equal(infinityFormatPrice(infinityKitFixture, row.id).priceCents, row.priceCents)
    for (const finish of finishes) {
      assert.equal(readInfinitySelection(infinityKitFixture, row.id, finish.id).priceCents, row.priceCents)
    }
  }
})

test('una finitura con prezzo diverso non diventa un prezzo fisso nel listino', () => {
  const divergent = structuredClone(infinityKitFixture)
  divergent.variants.find(variant => variant.sku === 'INF-1X1-LEG')!.price = 24.5
  const row = infinityPriceList(divergent).find(item => item.id === 'single')!
  assert.equal(row.priceCents, null)
  // Il configuratore continua a leggere i prezzi reali: è lui la consultazione per finitura.
  assert.equal(readInfinitySelection(divergent, 'single', 'grafite').priceCents, 2195)
  assert.equal(readInfinitySelection(divergent, 'single', 'legno').priceCents, 2450)
})

test('i ricambi sono quattro e i fissaggi non sono una riga a parte', () => {
  assert.deepEqual(INFINITY_PARTS.map(part => part.id), ['skin', 'base', 'side', 'corner'])
  assert.equal(INFINITY_PARTS.some(part => part.id === ('clips' as string)), false)
  assert.deepEqual(Object.keys(INFINITY_PART_CATALOG), ['skin', 'base', 'side', 'corner'])
  assert.match(INFINITY_PARTS.find(part => part.id === 'side')!.detail, /2 cassette, 2 perni e 2 chiavi inclusi/)
})

test('senza record di catalogo la pelle e i ricambi non hanno prezzo', () => {
  // Il prodotto di lancio contiene solo le 15 varianti dei kit: il mapping esiste ma il catalogo no.
  assert.deepEqual(infinityParts(infinityKitFixture), [])
  for (const part of INFINITY_PARTS) {
    const selection = infinityPartSelection(infinityKitFixture, part.id)
    assert.equal(selection.state, 'missing')
    assert.equal(selection.priceCents, null)
    assert.equal(selection.sku, INFINITY_PART_CATALOG[part.id])
  }
  // Nessun aggancio: nemmeno la pelle.
  assert.deepEqual(infinityParts(infinityKitFixture, {}), [])
})

test('pelle e ricambi entrano nel listino solo con SKU, prezzo approvato e stock acquistabile', () => {
  assert.deepEqual(infinityParts(infinityPartsFixture), [
    { id: 'skin', label: 'Pelle Infinity con base', detail: 'Una pelle con la sua base.', sku: INFINITY_PART_CATALOG.skin, priceCents: APPROVED_PART_PRICE_CENTS.skin },
    { id: 'base', label: 'Base di ricambio', detail: 'Per una pelle già in uso.', sku: INFINITY_PART_CATALOG.base, priceCents: APPROVED_PART_PRICE_CENTS.base },
    { id: 'side', label: 'Lato Ogiva con fissaggi', detail: '2 cassette, 2 perni e 2 chiavi inclusi.', sku: INFINITY_PART_CATALOG.side, priceCents: APPROVED_PART_PRICE_CENTS.side },
    { id: 'corner', label: 'Angolo Ogiva', detail: 'Per chiudere il perimetro della cornice.', sku: INFINITY_PART_CATALOG.corner, priceCents: APPROVED_PART_PRICE_CENTS.corner },
  ])
  assert.deepEqual(Object.values(APPROVED_PART_PRICE_CENTS), [1450, 400, 200, 200])
  // La fixture di semina ha esattamente 15 kit + 4 ricambi: nessuna riga fissaggi.
  assert.equal(infinityPartsFixture.variants.length, 19)
})

test('ricambi senza prezzo, esauriti o con prezzo malformato non sono esposti', () => {
  const variant = (sku: string, price: unknown, stockStatus: ProductVariant['stockStatus']): ProductVariant => ({
    sku, label: sku, price: price as number, stockStatus, validCombinations: [],
  })
  const base = structuredClone(infinityPartsFixture)
  const withoutBase = { ...base, variants: base.variants.filter(variant => variant.sku !== INFINITY_PART_CATALOG.base) }
  const withParts = (extra: ProductVariant[]): Product => ({ ...structuredClone(withoutBase), variants: [...withoutBase.variants, ...extra] })
  const ids = (product: Product) => infinityParts(product).map(part => part.id)

  assert.deepEqual(ids(withParts([variant(INFINITY_PART_CATALOG.base!, null, 'available')])), ['skin', 'side', 'corner'])
  assert.deepEqual(ids(withParts([variant(INFINITY_PART_CATALOG.base!, 4, 'unavailable')])), ['skin', 'side', 'corner'])
  assert.deepEqual(ids(withParts([variant(INFINITY_PART_CATALOG.base!, '4,00', 'available')])), ['skin', 'side', 'corner'])
  // Se il prodotto è esaurito per intero il listino ricambi resta vuoto, non mostra prezzi "da confermare".
  const soldOut = structuredClone(infinityPartsFixture)
  soldOut.variants = soldOut.variants.map(item => ({ ...item, stockStatus: 'unavailable' as const }))
  assert.deepEqual(infinityParts(soldOut), [])
})
