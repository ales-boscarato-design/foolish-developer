import assert from 'node:assert/strict'
import test from 'node:test'
import { INFINITY_COLORS, INFINITY_FORMATS, INFINITY_PARTS, INFINITY_PART_CATALOG, infinityFormatPrice, infinityPartSelection, infinityParts, infinityPriceList, infinityVariantSku, readInfinitySelection } from './infinity-kit'
import { APPROVED_KIT_PRICE_CENTS, APPROVED_SKIN_PRICE_CENTS, FIXTURE_PART_CATALOG, infinityKitFixture, infinityPartsFixture } from './infinity-kit.fixture'
import type { Product, ProductVariant } from './cms'

for (const [id, expected] of Object.entries(APPROVED_KIT_PRICE_CENTS)) {
  test(`prezzo CMS per ${id}`, () => {
    const selected = readInfinitySelection(infinityKitFixture, id, 'grafite')
    assert.equal(selected.state, 'orderable')
    assert.equal(selected.priceCents, expected)
    assert.equal(infinityFormatPrice(infinityKitFixture, id).priceCents, expected)
  })
  test(`colore non altera prezzo per ${id}`, () => {
    const prices = Object.keys(INFINITY_COLORS).map(color => readInfinitySelection(infinityKitFixture, id, color).priceCents)
    assert.deepEqual(new Set(prices), new Set([expected]))
    assert.equal(infinityFormatPrice(infinityKitFixture, id).consistent, true)
  })
}

test('15 SKU univoci e coerenti con la fixture', () => {
  const skus = Object.entries(INFINITY_FORMATS).flatMap(([format]) => Object.keys(INFINITY_COLORS).map(color => infinityVariantSku(format, color)))
  assert.equal(new Set(skus).size, 15)
  assert.deepEqual(new Set(skus), new Set(infinityKitFixture.variants.map(variant => variant.sku)))
})

test('esaurito, mancante e prezzi malformati falliscono chiusi', () => {
  const unavailable = structuredClone(infinityKitFixture)
  unavailable.variants[0]!.stockStatus = 'unavailable'
  assert.equal(readInfinitySelection(unavailable, 'single', 'grafite').state, 'unavailable')
  assert.notEqual(readInfinitySelection(unavailable, 'single', 'grafite').state, 'orderable')
  const without = { ...infinityKitFixture, variants: infinityKitFixture.variants.slice(1) }
  assert.equal(readInfinitySelection(without, 'single', 'grafite').state, 'missing')
  for (const price of ['21,95', 0, Number.NaN, null]) {
    const malformed = structuredClone(infinityKitFixture) as Product
    ;(malformed.variants[0] as unknown as { price: unknown }).price = price
    const result = readInfinitySelection(malformed, 'single', 'grafite')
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
    for (const color of Object.keys(INFINITY_COLORS)) {
      assert.equal(readInfinitySelection(infinityKitFixture, row.id, color).priceCents, row.priceCents)
    }
  }
})

test('un colore con prezzo diverso non diventa un prezzo fisso nel listino', () => {
  const divergent = structuredClone(infinityKitFixture)
  divergent.variants.find(variant => variant.sku === 'INF-1X1-OSS')!.price = 24.5
  const row = infinityPriceList(divergent).find(item => item.id === 'single')!
  assert.equal(row.priceCents, null)
  // Il configuratore continua a leggere i prezzi reali: è lui la consultazione per colore.
  assert.equal(readInfinitySelection(divergent, 'single', 'grafite').priceCents, 2195)
  assert.equal(readInfinitySelection(divergent, 'single', 'ossido').priceCents, 2450)
})

test('senza record di catalogo la pelle e i ricambi non hanno prezzo', () => {
  assert.deepEqual(infinityParts(infinityKitFixture), [])
  for (const part of INFINITY_PARTS) {
    assert.equal(infinityPartSelection(infinityKitFixture, part.id).state, 'missing')
    assert.equal(infinityPartSelection(infinityKitFixture, part.id).priceCents, null)
  }
  // Anche l'aggancio reale non inventa SKU: finché il catalogo non li assegna resta vuoto.
  for (const part of INFINITY_PARTS) {
    assert.equal(INFINITY_PART_CATALOG[part.id] ?? null, null)
  }
})

test('la pelle entra nel listino solo con lo SKU di catalogo e il prezzo approvato', () => {
  assert.deepEqual(infinityParts(infinityPartsFixture, FIXTURE_PART_CATALOG), [
    { id: 'skin', label: 'Pelle Infinity con base', sku: FIXTURE_PART_CATALOG.skin, priceCents: APPROVED_SKIN_PRICE_CENTS },
  ])
})

test('ricambi non approvati non sono esposti', () => {
  const variant = (sku: string, price: unknown, stockStatus: ProductVariant['stockStatus']): ProductVariant => ({
    sku, label: sku, price: price as number, stockStatus, validCombinations: [],
  })
  const withParts = (extra: ProductVariant[]): Product => ({ ...structuredClone(infinityPartsFixture), variants: [...infinityPartsFixture.variants, ...extra] })
  const catalog = { ...FIXTURE_PART_CATALOG, base: 'INF-FIXTURE-BASE', side: 'INF-FIXTURE-SIDE' }

  // prezzo assente in catalogo, esaurito, prezzo malformato: nessuna riga
  for (const extra of [variant('INF-FIXTURE-BASE', null, 'available'), variant('INF-FIXTURE-BASE', 4, 'unavailable'), variant('INF-FIXTURE-SIDE', '2,00', 'available')]) {
    assert.deepEqual(infinityParts(withParts([extra]), catalog).map(part => part.id), ['skin'])
  }
  // nessun aggancio di catalogo: nemmeno la pelle
  assert.deepEqual(infinityParts(infinityPartsFixture, {}), [])
})
