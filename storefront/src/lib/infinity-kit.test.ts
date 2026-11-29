import assert from 'node:assert/strict'
import test from 'node:test'
import { INFINITY_COLORS, INFINITY_FORMATS, infinityFormatPrice, infinityVariantSku, readInfinitySelection } from './infinity-kit'
import { APPROVED_KIT_PRICE_CENTS, infinityKitFixture } from './infinity-kit.fixture'
import type { Product } from './cms'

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
