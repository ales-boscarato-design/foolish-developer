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
const partStems: Record<string, number> = { 'INF-PELLA-BASE': 1450, 'INF-BASE-RIC': 400, 'INF-LATO-OGIVA': 200, 'INF-ANGOLO-OGIVA': 200 }
// Etichette REALI del CMS (prodotto 72, lette il 01/12/2026): sono le loro
// lunghezze a far superare i 500 caratteri a quattro righe distinte. Una fixture
// con etichette inventate piu' corte non riprodurrebbe il difetto.
const finishLabels: Record<string, string> = { AVO: 'Bianco avorio', GRA: 'Nero opaco', LEG: 'Legno chiaro' }
const partLabels: Record<string, string> = {
  'INF-PELLA-BASE': 'Pelle Infinity con base',
  'INF-BASE-RIC': 'Base di ricambio',
  'INF-LATO-OGIVA': 'Lato Ogiva con fissaggi',
  'INF-ANGOLO-OGIVA': 'Angolo Ogiva',
}
// Ogni pezzo ha una variante per finitura, allo stesso prezzo: la finitura viaggia nello SKU.
const partCents: Record<string, number> = Object.fromEntries(
  Object.entries(partStems).flatMap(([stem, cents]) => ['AVO', 'GRA', 'LEG'].map(code => [`${stem}-${code}`, cents])),
)
const productSeed = {
  id: 'infinity-fixture', name: 'FOOLISH INFINITY — Kit tela componibile', slug: 'foolish-infinity', section: 'tattoo', active: true, limitedStock: false, order: 0, basePrice: 21.95, images: [], attributes: [],
  variants: [
    ...Object.entries(kitCents).flatMap(([format, prices]) => Object.entries(prices).map(([finish, cents]) => ({ sku: `INF-${format}-${finish}`, label: `${format.replace('X', '×')} · ${finishLabels[finish]}`, price: cents / 100, stockStatus: 'available' as const, validCombinations: [] }))),
    ...Object.entries(partCents).map(([sku, cents]) => ({ sku, label: `${partLabels[sku.slice(0, sku.lastIndexOf('-'))]} · ${finishLabels[sku.slice(sku.lastIndexOf('-') + 1)]}`, price: cents / 100, stockStatus: 'available' as const, validCombinations: [] })),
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
    const customer = { email: 'test@example.invalid', name: 'Test', firstName: 'Test', lastName: 'Customer', country: 'IT', address: 'Via Test 1', city: 'Torino', postalCode: '10100', phone: '+390****0000' }
    const checkoutItems = async (items: Array<{ sku: string; quantity: number }>) => POST(new NextRequest('http://shop.test/api/stripe/checkout', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ items: items.map(item => ({ productId: 'infinity-fixture', ...item })), customer }) }))
    const checkout = async (sku: string) => checkoutItems([{ sku, quantity: 1 }])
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
      // I fissaggi sono compresi nel lato: nessuna riga AGGIUNTIVA che li addebiti.
      // (Con le etichette reali la parola "fissaggi" sta nel nome della riga
      // prodotto: la guardia riguarda le righe che non portano questo SKU.)
      const extraFixingLine = lines.find(line =>
        /fissagg/i.test(line.price_data?.product_data?.name ?? '')
        && line.price_data?.product_data?.metadata?.sku !== sku)
      assert.equal(extraFixingLine, undefined, `${sku}: nessun costo extra fissaggi`)
    }
    // Ordine misto: kit + ricambi in finiture diverse. Ogni riga porta il suo SKU (= la sua
    // finitura) e il prezzo del catalogo; nessuna riga viene fusa o persa.
    const beforeMixed = stripeCalls.length
    const mixed = await checkoutItems([
      { sku: 'INF-3X2-LEG', quantity: 1 },
      { sku: 'INF-BASE-RIC-AVO', quantity: 2 },
      { sku: 'INF-LATO-OGIVA-GRA', quantity: 1 },
    ])
    assert.equal(mixed.status, 200, await mixed.clone().text())
    const mixedLines = (stripeCalls[beforeMixed]!.line_items ?? []).filter(line => line.price_data?.product_data?.metadata?.sku)
    assert.deepEqual(
      mixedLines.map(line => [line.price_data!.product_data!.metadata!.sku, line.price_data!.unit_amount, line.quantity]),
      [['INF-3X2-LEG', 9200, 1], ['INF-BASE-RIC-AVO', 400, 2], ['INF-LATO-OGIVA-GRA', 200, 1]],
    )
    // Cinque righe distinte Infinity — kit 3×2 + pelle con base + base + lato +
    // angolo: sono le righe che un cliente compra dalla pagina, e prima di questa
    // modifica la quarta veniva rifiutata (`items_json` in un solo valore da 500
    // caratteri: tre righe 427, quattro 577). Ora le righe viaggiano anche a blocchi
    // e la sessione deve arrivare a Stripe con tutte e cinque, ognuna col suo SKU.
    const beforeFive = stripeCalls.length
    const five = await checkoutItems([
      { sku: 'INF-3X2-LEG', quantity: 1 },
      { sku: 'INF-PELLA-BASE-AVO', quantity: 1 },
      { sku: 'INF-BASE-RIC-AVO', quantity: 1 },
      { sku: 'INF-LATO-OGIVA-GRA', quantity: 1 },
      { sku: 'INF-ANGOLO-OGIVA-LEG', quantity: 1 },
    ])
    assert.equal(five.status, 200, await five.clone().text())
    assert.equal(stripeCalls.length, beforeFive + 1, 'una sola sessione creata')
    const fiveSession = stripeCalls[beforeFive]!
    const fiveLines = (fiveSession.line_items ?? []).filter(line => line.price_data?.product_data?.metadata?.sku)
    assert.deepEqual(
      fiveLines.map(line => [line.price_data!.product_data!.metadata!.sku, line.price_data!.unit_amount, line.quantity]),
      [
        ['INF-3X2-LEG', 9200, 1],
        ['INF-PELLA-BASE-AVO', 1450, 1],
        ['INF-BASE-RIC-AVO', 400, 1],
        ['INF-LATO-OGIVA-GRA', 200, 1],
        ['INF-ANGOLO-OGIVA-LEG', 200, 1],
      ],
    )
    // I metadata della sessione: un valore per riga non stanno in 500 caratteri,
    // quindi devono essere divisi, ogni valore entro il tetto Stripe, e ogni riga
    // conservata con il suo prezzo.
    const fiveMetadata: Record<string, string> = Object.fromEntries(
      Object.entries(fiveSession.metadata ?? {}).map(([key, value]) => [key, String(value)]),
    )
    assert.equal(fiveMetadata.items_json_format, 'chunks_v1')
    const chunkCount = Number(fiveMetadata.items_json_chunks)
    assert.ok(Number.isSafeInteger(chunkCount) && chunkCount >= 2, 'cinque righe: almeno due blocchi')
    for (const [key, value] of Object.entries(fiveMetadata)) {
      assert.ok(key.length <= 40, `${key}: chiave oltre il tetto Stripe`)
      assert.ok((value ?? '').length <= 500, `${key}: ${(value ?? '').length} caratteri`)
    }
    const chunkedSkus = Array.from({ length: chunkCount }, (_, index) => fiveMetadata[`items_json_${index + 1}`] ?? '[]')
      .flatMap(chunk => JSON.parse(chunk) as Array<{ sku: string; qty: number; price: number }>)
    assert.deepEqual(chunkedSkus, [
      { sku: 'INF-3X2-LEG', qty: 1, name: 'FOOLISH INFINITY — Kit tela componibile', variantLabel: '3×2 · Legno chiaro', price: 92 },
      { sku: 'INF-PELLA-BASE-AVO', qty: 1, name: 'FOOLISH INFINITY — Kit tela componibile', variantLabel: 'Pelle Infinity con base · Bianco avorio', price: 14.5 },
      { sku: 'INF-BASE-RIC-AVO', qty: 1, name: 'FOOLISH INFINITY — Kit tela componibile', variantLabel: 'Base di ricambio · Bianco avorio', price: 4 },
      { sku: 'INF-LATO-OGIVA-GRA', qty: 1, name: 'FOOLISH INFINITY — Kit tela componibile', variantLabel: 'Lato Ogiva con fissaggi · Nero opaco', price: 2 },
      { sku: 'INF-ANGOLO-OGIVA-LEG', qty: 1, name: 'FOOLISH INFINITY — Kit tela componibile', variantLabel: 'Angolo Ogiva · Legno chiaro', price: 2 },
    ])

    // Sei righe distinte: la sessione si crea e tutte le righe restano separate.
    const beforeSix = stripeCalls.length
    const six = await checkoutItems([
      { sku: 'INF-3X2-LEG', quantity: 1 },
      { sku: 'INF-PELLA-BASE-AVO', quantity: 1 },
      { sku: 'INF-BASE-RIC-AVO', quantity: 1 },
      { sku: 'INF-LATO-OGIVA-GRA', quantity: 1 },
      { sku: 'INF-ANGOLO-OGIVA-LEG', quantity: 1 },
      { sku: 'INF-1X1-AVO', quantity: 2 },
    ])
    assert.equal(six.status, 200, await six.clone().text())
    const sixLines = (stripeCalls[beforeSix]!.line_items ?? []).filter(line => line.price_data?.product_data?.metadata?.sku)
    assert.deepEqual(
      sixLines.map(line => [line.price_data!.product_data!.metadata!.sku, line.price_data!.unit_amount, line.quantity]),
      [
        ['INF-3X2-LEG', 9200, 1],
        ['INF-PELLA-BASE-AVO', 1450, 1],
        ['INF-BASE-RIC-AVO', 400, 1],
        ['INF-LATO-OGIVA-GRA', 200, 1],
        ['INF-ANGOLO-OGIVA-LEG', 200, 1],
        ['INF-1X1-AVO', 2195, 2],
      ],
    )

    // Il tetto resta un tetto: con ventisette righe distinte (tutte le varianti del
    // prodotto) nemmeno la copia ridotta sta in un valore, e il checkout rifiuta
    // invece di scrivere una sessione che un lettore vecchio leggerebbe a metà.
    const beforeCeiling = stripeCalls.length
    const ceiling = await checkoutItems(product.variants.map(variant => ({ sku: variant.sku, quantity: 1 })))
    assert.equal(ceiling.status, 400)
    assert.deepEqual(await ceiling.json(), { error: 'Dati ordine troppo lunghi' })
    assert.equal(stripeCalls.length, beforeCeiling)
    product.variants = product.variants.map(variant => variant.sku === 'INF-2X2-GRA' ? { ...variant, stockStatus: 'unavailable' } : variant)
    const beforeUnavailable = stripeCalls.length
    const unavailable = await checkout('INF-2X2-GRA')
    assert.equal(unavailable.status, 400)
    assert.deepEqual(await unavailable.json(), { error: 'Carrello non valido' })
    assert.equal(stripeCalls.length, beforeUnavailable)
    product.variants = product.variants.map(variant => variant.sku === 'INF-BASE-RIC-GRA' ? { ...variant, stockStatus: 'unavailable' } : variant)
    const beforePartUnavailable = stripeCalls.length
    const partUnavailable = await checkout('INF-BASE-RIC-GRA')
    assert.equal(partUnavailable.status, 400)
    assert.deepEqual(await partUnavailable.json(), { error: 'Carrello non valido' })
    assert.equal(stripeCalls.length, beforePartUnavailable)
    // Il rosso ossido non fa parte del lancio: la garanzia sta nei dati (nessuna variante OSS si
    // crea). Qui si prova che, se anche esistesse ma fosse esaurita, il checkout la rifiuta.
    product.variants = [...product.variants, { sku: 'INF-1X1-OSS', label: '1×1 · Rosso ossido', price: 21.95, stockStatus: 'unavailable' as const, validCombinations: [] }]
    const beforeOss = stripeCalls.length
    const oss = await checkout('INF-1X1-OSS')
    assert.equal(oss.status, 400)
    assert.deepEqual(await oss.json(), { error: 'Carrello non valido' })
    assert.equal(stripeCalls.length, beforeOss)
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
