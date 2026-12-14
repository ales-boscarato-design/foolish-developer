import assert from 'node:assert/strict'
import test from 'node:test'
import {
  ALLOWED_SHIPPING_COUNTRIES,
  COUNTRY_SHIPPING_COST_OVERRIDES,
  FLAT_ZONE_CONFIG,
} from './shipping'
import { formatEuro, formatWholeMoney } from './money'
import { guardReply, numbersInText } from './chat-policy'
import {
  CATALOG_TIMEOUT_MS,
  SUPPORT_CMS_URL,
  SUPPORT_PRODUCTS_URL,
  buildSupportKb,
  estimateDeliveryDays,
  renderKbContext,
  type KbProduct,
  type ProductsFetcher,
  type SupportKb,
} from './support-kb'

/**
 * La fixture ha la forma reale del CMS (Payload, `depth=0`): id, active,
 * unlisted, order, name, slug, shortDescription, madeToOrder, productionDays,
 * shippingDays, variants[{sku,label,price,stockStatus,limitedQty}]. I prodotti
 * sono inventati, ma i campi no.
 */
function cmsProduct(overrides: Record<string, unknown> = {}) {
  return {
    id: 'product-1',
    active: true,
    unlisted: false,
    order: 10,
    name: 'Prodotto CMS',
    slug: 'prodotto-cms',
    shortDescription: null,
    madeToOrder: false,
    productionDays: null,
    shippingDays: 3,
    variants: [{
      sku: 'SKU-1',
      label: 'A5',
      price: 10,
      stockStatus: 'available',
      limitedQty: null,
    }],
    ...overrides,
  }
}

const T_SHEET = cmsProduct({
  id: 'product-tsheet',
  order: 1,
  name: 'T-Sheet Skin -DBL-',
  slug: 't-sheet-dbl',
  shortDescription: 'Due facce: incarnato e bianco a contrasto.',
  productionDays: null,
  shippingDays: 3,
  variants: [
    { sku: 'TS-A5', label: 'A5', price: 92, stockStatus: 'available', limitedQty: null },
    { sku: 'TS-A4', label: 'A4', price: 135, stockStatus: 'limited', limitedQty: 4 },
  ],
})

const INFINITY = cmsProduct({
  id: 'product-infinity',
  order: 2,
  name: 'FOOLISH INFINITY — Kit tela componibile',
  slug: 'foolish-infinity',
  shortDescription: null,
  madeToOrder: true,
  productionDays: 2,
  shippingDays: 2,
  variants: [
    { sku: 'INF-1X1', label: '1×1', price: 21.95, stockStatus: 'available', limitedQty: null },
  ],
})

const KIT_PROVA = cmsProduct({
  id: 'product-kit',
  order: 3,
  name: 'Kit Prova',
  slug: 'kit-prova',
  productionDays: null,
  shippingDays: 5,
  variants: [
    { sku: 'KIT-TRIAL', label: 'Trial', price: 100, stockStatus: 'available', limitedQty: null },
  ],
})

const UNLISTED = cmsProduct({
  id: 'product-unlisted',
  order: 0,
  name: 'Prodotto unlisted',
  slug: 'prodotto-unlisted',
  unlisted: true,
})

const INACTIVE = cmsProduct({
  id: 'product-inactive',
  order: 0,
  name: 'Prodotto inactive',
  slug: 'prodotto-inactive',
  active: false,
})

const NO_SLUG = cmsProduct({
  id: 'product-no-slug',
  order: 4,
  name: 'Senza slug',
  slug: '   ',
})

const CATALOG = {
  docs: [T_SHEET, INFINITY, KIT_PROVA, UNLISTED, INACTIVE, NO_SLUG],
  totalDocs: 6,
}

function fetcherFor(body: unknown, status = 200): ProductsFetcher {
  return async () => ({ ok: status >= 200 && status < 300, status, json: async () => body })
}

function productNamed(kb: SupportKb, slug: string): KbProduct {
  const found = kb.catalog.products.find((product) => product.slug === slug)
  assert.ok(found, `prodotto ${slug} assente dal catalogo costruito`)
  return found
}

test('il catalogo si costruisce da un fetcher iniettato, senza rete', async () => {
  let calls = 0
  const fetcher: ProductsFetcher = async (url) => {
    calls += 1
    assert.equal(url, SUPPORT_PRODUCTS_URL)
    assert.equal(SUPPORT_PRODUCTS_URL, `${SUPPORT_CMS_URL}/api/products?limit=100&depth=0`)
    assert.equal(CATALOG_TIMEOUT_MS, 6000)
    return { ok: true, status: 200, json: async () => CATALOG }
  }

  const kb = await buildSupportKb({ fetchProducts: fetcher })
  assert.equal(calls, 1, 'il fetcher iniettato deve essere l\'unica sorgente del catalogo')
  assert.equal(kb.catalog.state, 'ok')
  assert.deepEqual(kb.catalog.products.map((product) => product.slug), [
    't-sheet-dbl',
    'foolish-infinity',
    'kit-prova',
  ], 'unlisted, inactive e senza slug restano fuori; l\'ordine e\' quello del CMS')
})

test('min/max prezzo e stati stock vengono dalle varianti valide', async () => {
  const kb = await buildSupportKb({ fetchProducts: fetcherFor(CATALOG) })
  const tSheet = productNamed(kb, 't-sheet-dbl')
  assert.equal(tSheet.priceMin, 92)
  assert.equal(tSheet.priceMax, 135)
  assert.deepEqual(tSheet.stockStatuses, ['available', 'limited'])
  assert.equal(tSheet.shortDescription, 'Due facce: incarnato e bianco a contrasto.')
  assert.equal(tSheet.productionDays, null)
  assert.equal(tSheet.shippingDays, 3)

  const infinity = productNamed(kb, 'foolish-infinity')
  assert.equal(infinity.priceMin, 21.95)
  assert.equal(infinity.priceMax, 21.95)
  assert.equal(infinity.madeToOrder, true)
})

test('prezzi non finiti, non positivi e non numerici non entrano nella fascia', async () => {
  const noisy = {
    docs: [cmsProduct({
      name: 'Noisy',
      slug: 'noisy',
      variants: [
        { sku: 'ZERO', label: 'zero', price: 0, stockStatus: '' },
        { sku: 'NEG', label: 'neg', price: -5, stockStatus: null },
        { sku: 'STR', label: 'str', price: '5', stockStatus: 'available' },
        { sku: 'NULL', label: 'null', price: null, stockStatus: 'available' },
        { sku: 'MAX', label: 'max', price: 30.5, stockStatus: 'available' },
        { sku: 'MIN', label: 'min', price: 10, stockStatus: 'sold-out' },
        { sku: 'DUP', label: 'dup', price: 10, stockStatus: 'available' },
      ],
    })],
  }
  const kb = await buildSupportKb({ fetchProducts: fetcherFor(noisy) })
  const product = productNamed(kb, 'noisy')
  assert.equal(product.priceMin, 10)
  assert.equal(product.priceMax, 30.5)
  assert.deepEqual(product.stockStatuses, ['available', 'sold-out'])
})

test('estimateDeliveryDays usa la stessa formula della scheda prodotto', () => {
  assert.equal(estimateDeliveryDays({ productionDays: 2, shippingDays: 2 }), 4)
  assert.equal(estimateDeliveryDays({ productionDays: 2, shippingDays: null }), 5, 'transito mancante -> 3')
  assert.equal(estimateDeliveryDays({ productionDays: 2 }), 5)
  assert.equal(estimateDeliveryDays({ productionDays: 2, shippingDays: 2.5 }), 4.5, 'il transito e\' un numero finito, non per forza intero')
  assert.equal(estimateDeliveryDays({ productionDays: null, shippingDays: 2 }), null)
  assert.equal(estimateDeliveryDays({ productionDays: -1, shippingDays: 2 }), null)
  assert.equal(estimateDeliveryDays({ productionDays: 2.5, shippingDays: 2 }), null)
})

test('renderKbContext: prezzi nel locale, consegna, tariffe e termini dal codice', async () => {
  const kb = await buildSupportKb({ fetchProducts: fetcherFor(CATALOG) })
  const it = renderKbContext(kb, 'it')
  const en = renderKbContext(kb, 'en')

  assert.ok(it.includes('92,00€'), 'in italiano la cifra usa la virgola')
  assert.ok(en.includes('92.00€'), 'in inglese la cifra usa il punto')
  assert.ok(it.includes(formatEuro('it', 92)))
  assert.ok(en.includes(formatEuro('en', 92)))

  assert.ok(it.includes('solo transito 3 giorni: la produzione non e\' dichiarata'))
  assert.ok(it.includes('produzione 2 giorni + transito 2 giorni = stima 4 giorni'))

  // "14 giorni" e "2 anni" vengono da messages/it.json (termini), non da qui.
  assert.ok(it.includes('14 giorni'))
  assert.ok(it.includes('2 anni'))
  assert.ok(it.includes('support.foolish@agentmail.to'))

  // Le tariffe si asseriscono costruendole dalle costanti, mai ricopiando cifre.
  assert.ok(it.includes(`Italia: ${formatEuro('it', FLAT_ZONE_CONFIG.IT.cost)}`))
  assert.ok(it.includes(`gratuita sopra ${formatWholeMoney('it', FLAT_ZONE_CONFIG.IT.freeAbove)}€`))
  assert.ok(it.includes(`Unione Europea: ${formatEuro('it', FLAT_ZONE_CONFIG.EU.cost)}`))
  assert.ok(it.includes(`gratuita sopra ${formatWholeMoney('it', FLAT_ZONE_CONFIG.EU.freeAbove)}€`))
  assert.ok(it.includes(`Malta: ${formatEuro('it', COUNTRY_SHIPPING_COST_OVERRIDES.MT as number)}`))
  assert.ok(it.includes(`Cipro: ${formatEuro('it', COUNTRY_SHIPPING_COST_OVERRIDES.CY as number)}`))
  assert.ok(it.includes(ALLOWED_SHIPPING_COUNTRIES.join(', ')))
  assert.ok(it.includes('in chat non si danno cifre doganali'))

  // Nessuna cifra doganale e nessuna sigla DDP nel prompt.
  assert.doesNotMatch(it, /DDP/i)
  assert.doesNotMatch(it, /\b(?:dazi|dazio|dogana|sdoganamento)\b[^\n]*\d/i)
})

test('il contesto verificato fa passare la cifra del prodotto', async () => {
  const kb = await buildSupportKb({ fetchProducts: fetcherFor(CATALOG) })
  const context = renderKbContext(kb, 'it')
  const allowed = new Set(numbersInText(context))
  assert.deepEqual(guardReply('T-Sheet DBL costa 92,00€.', allowed), { ok: true })
})

async function assertUnavailable(kb: SupportKb) {
  assert.equal(kb.catalog.state, 'unavailable')
  assert.deepEqual(kb.catalog.products, [])
  const context = renderKbContext(kb, 'it')
  assert.match(context, /NON verificabile/)
  assert.doesNotMatch(context, /Fascia di prezzo/)
  assert.ok(!context.includes('92,00€'), 'senza catalogo il contesto non contiene prezzi di prodotto')
}

test('un 500 del CMS produce uno stato unavailable senza lanciare', async () => {
  const kb = await buildSupportKb({ fetchProducts: fetcherFor({ error: 'nope' }, 500) })
  await assertUnavailable(kb)
})

test('un corpo non oggetto produce uno stato unavailable', async () => {
  await assertUnavailable(await buildSupportKb({ fetchProducts: fetcherFor('non-un-oggetto') }))
  await assertUnavailable(await buildSupportKb({ fetchProducts: fetcherFor(null) }))
  await assertUnavailable(await buildSupportKb({ fetchProducts: fetcherFor({ foo: 'bar' }) }))
})

test('un fetcher che lancia produce uno stato unavailable', async () => {
  const kb = await buildSupportKb({
    fetchProducts: async () => { throw new Error('rete assente') },
  })
  await assertUnavailable(kb)
})

test('un fetcher che non risponde mai va in timeout e produce unavailable', async () => {
  const never: ProductsFetcher = () => new Promise<never>(() => {})
  const kb = await buildSupportKb({ fetchProducts: never, timeoutMs: 20 })
  await assertUnavailable(kb)
})
