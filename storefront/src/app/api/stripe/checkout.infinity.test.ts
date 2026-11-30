import assert from 'node:assert/strict'
import { createServer } from 'node:http'
import { createRequire } from 'node:module'
import type { AddressInfo } from 'node:net'
import test from 'node:test'
import { NextRequest } from 'next/server'
import Stripe from 'stripe'
import type { Product } from '../../../lib/cms'

const kitCents: Record<string, Record<string, number>> = {
  '1X1': { GRA: 2195, AVO: 2195, LEG: 2195 },
  '3X1': { GRA: 5738, AVO: 5738, LEG: 5738 },
  '2X2': { GRA: 6560, AVO: 6560, LEG: 6560 },
  '3X2': { GRA: 9200, AVO: 9200, LEG: 9200 },
  '3X3': { GRA: 12188, AVO: 12188, LEG: 12188 },
}
const partCents: Record<string, number> = { 'INF-PELLA-BASE': 1450, 'INF-BASE-RIC': 400, 'INF-LATO-OGIVA': 200, 'INF-ANGOLO-OGIVA': 200 }
const productSeed = {
  id: 'infinity-fixture', name: 'FOOLISH INFINITY — Kit tela componibile', slug: 'foolish-infinity', section: 'tattoo', active: true, limitedStock: false, order: 0, basePrice: 21.95, images: [], attributes: [],
  variants: [
    ...Object.entries(kitCents).flatMap(([format, prices]) => Object.entries(prices).map(([finish, cents]) => ({ sku: `INF-${format}-${finish}`, label: `${format} ${finish}`, price: cents / 100, stockStatus: 'available' as const, validCombinations: [] }))),
    ...Object.entries(partCents).map(([sku, cents]) => ({ sku, label: sku, price: cents / 100, stockStatus: 'available' as const, validCombinations: [] })),
  ],
} as Product

const require = createRequire(import.meta.url)
const https = require('node:https') as typeof import('node:https')
const originalHttpsRequest = https.request
const originalHttpsGet = https.get
const originalFetch = globalThis.fetch
const originalEnv = { url: process.env.PAYLOAD_PUBLIC_URL, secret: process.env.STOREFRONT_API_SECRET, stripe: process.env.STRIPE_SECRET_KEY }
let externalRequests = 0
const product = structuredClone(productSeed)
const server = createServer((req, res) => {
  const url = new URL(req.url ?? '/', 'http://127.0.0.1')
  res.setHeader('content-type', 'application/json')
  if (url.pathname === '/api/products' && url.searchParams.get('where[variants.sku][equals]')) return res.end(JSON.stringify({ docs: [product] }))
  if (url.pathname === '/api/products/infinity-fixture') return res.end(JSON.stringify(product))
  if (url.pathname === '/api/orders') return res.end(JSON.stringify({ docs: [] }))
  res.statusCode = 404
  res.end(JSON.stringify({ docs: [] }))
})

test('checkout Infinity convalida le varianti dal CMS prima di Stripe', async () => {
  await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve))
  const { port } = server.address() as AddressInfo
  process.env.PAYLOAD_PUBLIC_URL = `http://127.0.0.1:${port}`
  process.env.STOREFRONT_API_SECRET = 'synthetic-test-secret'
  process.env.STRIPE_SECRET_KEY = '***'
  https.request = (() => { externalRequests++; throw new Error('HTTPS disabled in test') }) as typeof https.request
  https.get = https.request as typeof https.get
  globalThis.fetch = ((input: RequestInfo | URL, init?: RequestInit) => {
    const url = new URL(typeof input === 'string' || input instanceof URL ? input : input.url)
    if (url.protocol !== 'http:' || !['127.0.0.1', 'localhost'].includes(url.hostname)) { externalRequests++; return Promise.reject(new Error('external fetch disabled')) }
    return originalFetch(input, init)
  }) as typeof fetch
  const stripeCalls: Stripe.Checkout.SessionCreateParams[] = []
  const stripe = new Stripe('***')
  const resource = Object.getPrototypeOf(stripe.checkout.sessions) as { create: (params: Stripe.Checkout.SessionCreateParams) => Promise<unknown> }
  const originalCreate = resource.create
  resource.create = async params => { stripeCalls.push(params); return { id: 'cs_test', url: 'https://stripe.test/session' } }
  try {
    const { POST } = await import('./checkout/route')
    const checkout = async (sku: string) => POST(new NextRequest('http://shop.test/api/stripe/checkout', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ items: [{ productId: 'infinity-fixture', sku, quantity: 1 }], customer: { email: 'test@example.invalid', name: 'Test', firstName: 'Test', lastName: 'Customer', country: 'IT', address: 'Via Test 1', city: 'Torino', postalCode: '10100', phone: '+39000000000' } }) }))
    for (const [sku, cents] of [
      ...Object.entries(kitCents).flatMap(([format, prices]) => Object.keys(prices).map(finish => [`INF-${format}-${finish}`, prices[finish]!] as const)),
      ...Object.entries(partCents),
    ]) {
      const before = stripeCalls.length
      const response = await checkout(sku)
      assert.equal(response.status, 200, sku)
      const body = await response.json() as { checkoutUrl?: string }
      assert.ok(body.checkoutUrl)
      const lines = stripeCalls[before]!.line_items ?? []
      const productLines = lines.filter(line => line.price_data?.product_data?.metadata?.sku === sku)
      assert.equal(productLines.length, 1, `${sku}: una sola riga prodotto`)
      assert.equal(productLines[0]?.price_data?.unit_amount, cents, `${sku}: prezzo dal catalogo`)
      assert.equal(productLines[0]?.quantity, 1)
      // I fissaggi sono compresi nel lato: nessuna riga aggiuntiva che li addebiti.
      assert.equal(lines.some(line => /fissagg/i.test(line.price_data?.product_data?.name ?? '')), false, `${sku}: nessun costo extra fissaggi`)
    }
    product.variants = product.variants.map(variant => variant.sku === 'INF-2X2-GRA' ? { ...variant, stockStatus: 'unavailable' } : variant)
    const beforeUnavailable = stripeCalls.length
    const unavailable = await checkout('INF-2X2-GRA')
    assert.equal(unavailable.status, 400)
    assert.deepEqual(await unavailable.json(), { error: 'Carrello non valido' })
    assert.equal(stripeCalls.length, beforeUnavailable)
    product.variants = product.variants.map(variant => variant.sku === 'INF-BASE-RIC' ? { ...variant, stockStatus: 'unavailable' } : variant)
    const beforePartUnavailable = stripeCalls.length
    const partUnavailable = await checkout('INF-BASE-RIC')
    assert.equal(partUnavailable.status, 400)
    assert.deepEqual(await partUnavailable.json(), { error: 'Carrello non valido' })
    assert.equal(stripeCalls.length, beforePartUnavailable)
    const beforeMissing = stripeCalls.length
    const missing = await checkout('INF-9X9-GRA')
    assert.equal(missing.status, 400)
    assert.equal(stripeCalls.length, beforeMissing)
    assert.equal(externalRequests, 0)
  } finally {
    resource.create = originalCreate
    await new Promise<void>(resolve => server.close(() => resolve()))
    globalThis.fetch = originalFetch
    https.request = originalHttpsRequest
    https.get = originalHttpsGet
    if (originalEnv.url === undefined) delete process.env.PAYLOAD_PUBLIC_URL; else process.env.PAYLOAD_PUBLIC_URL = originalEnv.url
    if (originalEnv.secret === undefined) delete process.env.STOREFRONT_API_SECRET; else process.env.STOREFRONT_API_SECRET = originalEnv.secret
    if (originalEnv.stripe === undefined) delete process.env.STRIPE_SECRET_KEY; else process.env.STRIPE_SECRET_KEY = originalEnv.stripe
  }
})
