import assert from 'node:assert/strict'
import { createServer } from 'node:http'
import { after, test } from 'node:test'
import { homeCollectionProducts, INFINITY_PRODUCT_SLUG, productCardHref } from '../lib/infinity-route'

const BASE_URL = 'https://thefoolishbutcher.com'
const BASE_PRODUCT_SLUG = 't-sheet-dbl'
const INACTIVE_DUPLICATE_SLUG = 't-sheet-dbl-abbonamento'

let server: ReturnType<typeof createServer> | undefined
let baseUrl = ''
let activeFilter: string | null = null

async function startFakeCms() {
  server = createServer((req, res) => {
    const url = new URL(req.url ?? '/', 'http://127.0.0.1')
    activeFilter = url.searchParams.get('where[active][equals]')
    const products = [
      { id: '33', slug: BASE_PRODUCT_SLUG, active: true },
      { id: '56', slug: INACTIVE_DUPLICATE_SLUG, active: false },
      { id: '72', slug: INFINITY_PRODUCT_SLUG, active: true },
    ]
    const docs = activeFilter === 'true' ? products.filter((product) => product.active) : products
    res.writeHead(200, { 'content-type': 'application/json' })
    res.end(JSON.stringify({ docs }))
  })
  await new Promise<void>((resolve) => server!.listen(0, '127.0.0.1', resolve))
  const address = server!.address()
  if (!address || typeof address === 'string') throw new Error('fake CMS did not bind a port')
  baseUrl = `http://127.0.0.1:${address.port}`
  process.env.PAYLOAD_PUBLIC_URL = baseUrl
}

after(async () => {
  if (server) await new Promise<void>((resolve, reject) => server!.close((error) => error ? reject(error) : resolve()))
})

test('sitemap requests active products and includes the base product, not the inactive duplicate', async () => {
  await startFakeCms()
  const { default: sitemap } = await import('./sitemap')
  const entries = await sitemap()

  assert.equal(activeFilter, 'true', `expected fake CMS request to include active=true (CMS: ${baseUrl})`)
  const urls = entries.map((entry) => entry.url)
  for (const locale of ['it', 'en', 'fr', 'es', 'de']) {
    assert.ok(urls.includes(`${BASE_URL}/${locale}/prodotto/${BASE_PRODUCT_SLUG}`), `${locale} base product present`)
    assert.ok(!urls.includes(`${BASE_URL}/${locale}/prodotto/${INACTIVE_DUPLICATE_SLUG}`), `${locale} inactive duplicate absent`)
    assert.ok(!urls.includes(`${BASE_URL}/${locale}/prodotto/${INFINITY_PRODUCT_SLUG}`), `${locale} Infinity PDP absent`)
    assert.equal(urls.filter(url => url === `${BASE_URL}/${locale}/infinity`).length, 1, `${locale} landing listed exactly once`)
  }
})

test('catalog cards link directly to the locale Infinity landing, and leave other products alone', () => {
  for (const locale of ['it', 'en', 'fr', 'es', 'de']) {
    assert.equal(productCardHref(INFINITY_PRODUCT_SLUG, locale), `/${locale}/infinity`)
    assert.equal(productCardHref(BASE_PRODUCT_SLUG, locale), `/prodotto/${BASE_PRODUCT_SLUG}`)
    assert.equal(productCardHref('foolish-infinity-extra', locale), '/prodotto/foolish-infinity-extra')
  }
})

test('home grids omit the duplicate Infinity card before choosing their featured product', () => {
  const infinity = { slug: INFINITY_PRODUCT_SLUG, price: 2 }
  const base = { slug: BASE_PRODUCT_SLUG, price: 25 }
  const other = { slug: 'foolish-infinity-extra', price: 12 }
  const catalog = Object.freeze([infinity, base, other])
  const home = homeCollectionProducts(catalog)
  assert.deepEqual(home, [base, other])
  assert.equal(home[0], base)
  assert.equal(catalog[0], infinity)
  assert.deepEqual(homeCollectionProducts([infinity]), [])
})
