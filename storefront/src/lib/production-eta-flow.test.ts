/**
 * Integrazione della stima di produzione nei tre punti in cui il cliente la
 * incontra: scheda prodotto, carrello, checkout.
 *
 * Il CMS e' uno stub HTTP reale su porta effimera: la forma delle query
 * (`where[createdAt][greater_than_equal]`, `where[orderNumber][equals]`) e il
 * corpo del POST dell'ordine fanno parte del contratto, e un mock di funzione
 * non li verificherebbe.
 *
 * Cio' che questi test devono impedire:
 * - una stima calcolata senza le quantita' del cliente (promessa piu' corta);
 * - la somma dei formati invece del massimo;
 * - una data promessa che non rispetta i giorni lavorativi;
 * - un ordine creato senza snapshot, o con uno snapshot che un ricalcolo
 *   successivo puo' riscrivere.
 */
import assert from 'node:assert/strict'
import { createServer, type IncomingMessage, type ServerResponse } from 'node:http'
import type { AddressInfo } from 'node:net'
import test, { after, before, beforeEach } from 'node:test'
import type Stripe from 'stripe'

const SECRET = 'test-storefront-secret'

import {
  readProductionQueueEstimate,
  resetProductionQueueReadCache,
} from '@/lib/production-queue-service'
import { addWorkingDays } from '@/lib/production-queue'
import {
  PRODUCTION_ETA_SNAPSHOT_VERSION,
  buildProductionEtaSnapshot,
  buildProductionEtaView,
} from '@/lib/production-eta'
import { createOrderInCMS } from '@/lib/stripe-orders'
import { GET } from '@/app/api/produzione/coda/route'
import { NextRequest } from 'next/server'

// Il catalogo dichiara i tempi base: senza, la promessa non sarebbe verificabile.
const CATALOG = [
  {
    id: 1,
    slug: 't-sheet-dbl',
    name: 'T-Sheet Skin DBL',
    productionDays: 2,
    variants: [
      { sku: 'DBL-A4', label: 'A4', dimensions: '30×20 cm' },
      { sku: 'DBL-A5', label: 'A5', dimensions: '20×15 cm' },
    ],
    packs: [],
  },
]

function order(sku: string, quantity: number, overrides: Record<string, unknown> = {}) {
  return {
    id: `${sku}-${quantity}`,
    orderNumber: `FOOLISH-${sku}-${quantity}`,
    createdAt: new Date().toISOString(),
    paymentStatus: 'paid',
    source: 'storefront',
    lineItems: [{ sku, quantity }],
    ...overrides,
  }
}

interface StubState {
  orders: unknown[]
  catalog: unknown[]
  failOrders: boolean
  failCatalog: boolean
  /** Ordini gia' presenti, per la risoluzione idempotente del checkout. */
  existing: unknown[]
  posts: Array<Record<string, unknown>>
  orderListRequests: number
}

const state: StubState = {
  orders: [],
  catalog: CATALOG,
  failOrders: false,
  failCatalog: false,
  existing: [],
  posts: [],
  orderListRequests: 0,
}

function sendJson(res: ServerResponse, status: number, body: unknown) {
  res.writeHead(status, { 'Content-Type': 'application/json' })
  res.end(JSON.stringify(body))
}

const server = createServer((req: IncomingMessage, res: ServerResponse) => {
  const url = new URL(req.url ?? '/', 'http://stub.test')

  if (req.method === 'POST' && url.pathname === '/api/orders') {
    const chunks: Buffer[] = []
    req.on('data', (chunk: Buffer) => chunks.push(chunk))
    req.on('end', () => {
      const parsed = JSON.parse(Buffer.concat(chunks).toString('utf8')) as Record<string, unknown>
      state.posts.push(parsed)
      state.existing.push({
        id: 900 + state.posts.length,
        orderNumber: parsed.orderNumber,
        stripeSessionId: parsed.stripeSessionId,
      })
      sendJson(res, 201, { id: 900 + state.posts.length, orderNumber: parsed.orderNumber })
    })
    return
  }

  if (url.pathname === '/api/orders') {
    // Il filtro per data e' la lettura della coda; le altre sono risoluzioni
    // dell'ordine gia' esistente.
    if (url.searchParams.get('where[createdAt][greater_than_equal]')) {
      state.orderListRequests += 1
      if (state.failOrders) return sendJson(res, 500, { error: 'boom' })
      return sendJson(res, 200, {
        docs: state.orders,
        totalDocs: state.orders.length,
        hasNextPage: false,
      })
    }
    const orderNumber = url.searchParams.get('where[orderNumber][equals]')
    const stripeSessionId = url.searchParams.get('where[stripeSessionId][equals]')
    const match = state.existing.filter((entry) => {
      const record = entry as Record<string, unknown>
      if (orderNumber) return record.orderNumber === orderNumber
      if (stripeSessionId) return record.stripeSessionId === stripeSessionId
      return false
    })
    return sendJson(res, 200, { docs: match, totalDocs: match.length, hasNextPage: false })
  }

  if (url.pathname === '/api/products') {
    if (state.failCatalog) return sendJson(res, 500, { error: 'boom' })
    return sendJson(res, 200, {
      docs: state.catalog,
      totalDocs: state.catalog.length,
      hasNextPage: false,
    })
  }

  sendJson(res, 404, { error: 'not found' })
})

before(async () => {
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve))
  const address = server.address() as AddressInfo
  process.env.PAYLOAD_PUBLIC_URL = `http://127.0.0.1:${address.port}`
  process.env.PAYLOAD_API_SECRET = SECRET
  delete process.env.STOREFRONT_API_SECRET
})

after(async () => {
  await new Promise<void>((resolve) => server.close(() => resolve()))
})

beforeEach(() => {
  state.orders = []
  state.catalog = CATALOG
  state.failOrders = false
  state.failCatalog = false
  state.existing = []
  state.posts = []
  state.orderListRequests = 0
  resetProductionQueueReadCache()
})

// ── Scheda prodotto ─────────────────────────────────────────────────────────

test('scheda prodotto: giorni per lo SKU e la quantita\' selezionati', async () => {
  // 19 A4 gia' in coda, il cliente ne chiede 1: 20 -> ancora dentro il giorno
  // base. Con 2 richiesti sarebbe 21 -> +1.
  state.orders = [order('DBL-A4', 19)]

  const estimate = await readProductionQueueEstimate({
    skus: ['DBL-A4'],
    pieces: [1],
    deps: { useCache: false, now: new Date() },
  })
  assert.equal(estimate.state, 'ok')
  if (estimate.state !== 'ok') return

  assert.equal(estimate.extraDays, 0)
  assert.equal(estimate.totalDays, 2) // productionDays del prodotto
  assert.deepEqual(estimate.lines, [{
    sku: 'DBL-A4',
    format: 'a4',
    quantity: 1,
    productionDays: 2,
    extraDays: 0,
    days: 2,
  }])
  assert.equal(estimate.promisedProductionDate, addWorkingDays(estimate.dayKey, 2))
  assert.equal(estimate.productionDaysAssumedZero.length, 0)
})

test('scheda prodotto: la seconda copia fa scattare la soglia', async () => {
  state.orders = [order('DBL-A4', 19)]

  const estimate = await readProductionQueueEstimate({
    skus: ['DBL-A4'],
    pieces: [2],
    deps: { useCache: false, now: new Date() },
  })
  assert.equal(estimate.state, 'ok')
  if (estimate.state !== 'ok') return

  assert.equal(estimate.extraDays, 1)
  assert.equal(estimate.totalDays, 3)
  assert.equal(estimate.lines[0]!.quantity, 2)
})

// ── Carrello ────────────────────────────────────────────────────────────────

test('carrello: il massimo fra i formati, mai la somma', async () => {
  // 25 A4 in coda (+1) e 19 A5 (+0). Il cliente aggiunge 1 pezzo per riga:
  // A4 26 -> +1, A5 20 -> +0. La promessa e' 2+1 = 3, non 3+2 = 5.
  state.orders = [order('DBL-A4', 25), order('DBL-A5', 19)]

  const estimate = await readProductionQueueEstimate({
    skus: ['DBL-A4', 'DBL-A5'],
    pieces: [1, 1],
    deps: { useCache: false, now: new Date() },
  })
  assert.equal(estimate.state, 'ok')
  if (estimate.state !== 'ok') return

  assert.equal(estimate.lines.length, 2)
  assert.equal(estimate.lines[0]!.extraDays, 1)
  assert.equal(estimate.lines[1]!.extraDays, 0)
  assert.equal(estimate.totalDays, 3)
})

test('carrello: un formato che non c\'e\' in coda resta ai giorni base', async () => {
  const estimate = await readProductionQueueEstimate({
    skus: ['DBL-A5'],
    pieces: [3],
    deps: { useCache: false, now: new Date() },
  })
  assert.equal(estimate.state, 'ok')
  if (estimate.state !== 'ok') return
  assert.equal(estimate.extraDays, 0)
  assert.equal(estimate.totalDays, 2)
})

// ── CMS giu\' ───────────────────────────────────────────────────────────────

test('CMS giu\': la rotta risponde `unavailable` senza data e la vista ripiega sul tempo base', async () => {
  state.failOrders = true

  const response = await GET(new NextRequest('http://localhost/api/produzione/coda?sku=DBL-A4&pieces=1'))
  assert.equal(response.status, 200)
  const body = await response.json() as Record<string, unknown>
  assert.equal(body.state, 'unavailable')
  assert.equal(body.reason, 'cms_unavailable')
  assert.equal('totalDays' in body, false)
  assert.equal('promisedProductionDate' in body, false)

  const view = buildProductionEtaView({
    estimate: { state: 'unavailable', reason: String(body.reason) },
    baseProductionDays: 2,
  })
  assert.deepEqual(view, { kind: 'fallback', baseDays: 2, reason: 'cms_unavailable' })
})

test('catalogo giu\': coda letta, ma nessuna data promessa (i tempi base non sono verificati)', async () => {
  state.failCatalog = true
  state.orders = [order('DBL-A4', 5)]

  const estimate = await readProductionQueueEstimate({
    skus: ['DBL-A4'],
    pieces: [1],
    deps: { useCache: false, now: new Date() },
  })
  assert.equal(estimate.state, 'ok')
  if (estimate.state !== 'ok') return
  assert.equal(estimate.catalogState, 'unavailable')

  const view = buildProductionEtaView({ estimate, baseProductionDays: 2 })
  assert.equal(view.kind, 'fallback')
})

// ── Rotta: pezzi e allineamento ────────────────────────────────────────────

test('rotta: i pezzi richiesti entrano nel calcolo e tornano nella risposta', async () => {
  state.orders = [order('DBL-A4', 19)]

  const response = await GET(new NextRequest('http://localhost/api/produzione/coda?sku=DBL-A4&pieces=2'))
  const body = await response.json() as Record<string, unknown>

  assert.equal(body.state, 'ok')
  assert.equal(body.extraDays, 1)
  assert.equal(body.totalDays, 3)
  assert.deepEqual(body.requested, [{ sku: 'DBL-A4', format: 'a4', quantity: 2, extraDays: 1 }])
  assert.equal(body.promisedProductionDate, addWorkingDays(String(body.dayKey), 3))
})

test('rotta: pezzi disallineati o fuori scala sono un 400, senza toccare il CMS', async () => {
  const misaligned = await GET(new NextRequest('http://localhost/api/produzione/coda?sku=DBL-A4&sku=DBL-A5&pieces=1'))
  assert.equal(misaligned.status, 400)
  assert.equal(state.orderListRequests, 0)

  const zero = await GET(new NextRequest('http://localhost/api/produzione/coda?sku=DBL-A4&pieces=0'))
  assert.equal(zero.status, 400)
  assert.equal(state.orderListRequests, 0)

  const notNumber = await GET(new NextRequest('http://localhost/api/produzione/coda?sku=DBL-A4&pieces=molti'))
  assert.equal(notNumber.status, 400)
  assert.equal(state.orderListRequests, 0)
})

test('rotta: senza `pieces` vale un pezzo per riga (mai zero)', async () => {
  state.orders = [order('DBL-A4', 20)]

  const body = await (await GET(new NextRequest('http://localhost/api/produzione/coda?sku=DBL-A4'))).json() as Record<string, unknown>
  assert.equal(body.extraDays, 1)
  assert.deepEqual(body.requested, [{ sku: 'DBL-A4', format: 'a4', quantity: 1, extraDays: 1 }])
})

// ── Checkout: snapshot sull'ordine ─────────────────────────────────────────

function checkoutSession(items: Array<{ sku: string; qty: number; name: string; variantLabel: string; price: number }>): Stripe.Checkout.Session {
  return {
    id: 'cs_test_production_eta',
    object: 'checkout.session',
    livemode: true,
    mode: 'payment',
    payment_status: 'paid',
    payment_intent: 'pi_test_production_eta',
    amount_total: items.reduce((sum, item) => sum + item.price * item.qty, 0) * 100,
    currency: 'eur',
    customer_email: 'eta-test@example.invalid',
    customer_details: null,
    collected_information: null,
    metadata: {
      order_ref: 'FOOLISH-ETA-TEST',
      customer_name: 'Eta Test',
      customer_country: 'IT',
      customer_address: 'Via Test 1|Torino|10100',
      items_json: JSON.stringify(items),
    },
  } as unknown as Stripe.Checkout.Session
}

test('checkout: al pagamento la stima si ricalcola e finisce nello snapshot dell\'ordine', async () => {
  // 20 A4 gia' in coda + 2 del cliente = 22 -> +1 giorno. La promessa scritta
  // sull'ordine e' 3 giorni (2 base + 1 coda).
  state.orders = [order('DBL-A4', 20)]

  const result = await createOrderInCMS(checkoutSession([
    { sku: 'DBL-A4', qty: 2, name: 'T-Sheet DBL', variantLabel: 'A4', price: 20 },
  ]))
  assert.equal(result.created, true)
  assert.equal(state.posts.length, 1)

  const posted = state.posts[0]!
  assert.equal(posted.productionEtaDays, 3)

  const snapshot = posted.productionEtaSnapshot as Record<string, unknown>
  assert.equal(snapshot.version, PRODUCTION_ETA_SNAPSHOT_VERSION)
  assert.equal(snapshot.state, 'frozen')
  assert.equal(snapshot.days, 3)
  assert.equal(snapshot.extraDays, 1)
  assert.equal(snapshot.batchSize, 20)
  assert.equal(typeof snapshot.dayKey, 'string')
  assert.equal(snapshot.promisedDate, addWorkingDays(String(snapshot.dayKey), 3))
  assert.deepEqual(snapshot.lines, [{
    sku: 'DBL-A4',
    format: 'a4',
    quantity: 2,
    productionDays: 2,
    extraDays: 1,
    days: 3,
  }])
  // Il valore persistito e quello mostrato nascono dallo stesso calcolo.
  assert.deepEqual(buildProductionEtaView({
    estimate: {
      state: 'ok',
      catalogState: 'ok',
      totalDays: 3,
      promisedProductionDate: String(snapshot.promisedDate),
      productionDaysAssumedZero: [],
    },
  }), { kind: 'estimate', days: 3, promisedDate: snapshot.promisedDate })
})

test('checkout: un nuovo ordine nella coda non riscrive lo snapshot gia\' salvato', async () => {
  state.orders = [order('DBL-A4', 5)]

  await createOrderInCMS(checkoutSession([
    { sku: 'DBL-A4', qty: 1, name: 'T-Sheet DBL', variantLabel: 'A4', price: 20 },
  ]))
  assert.equal(state.posts.length, 1)
  const frozen = state.posts[0]!.productionEtaSnapshot as Record<string, unknown>
  assert.equal(frozen.days, 2)

  // Il webhook viene riconsegnato dopo che la coda si e' riempita: l'ordine
  // esiste gia', quindi non si scrive una seconda volta.
  state.orders = [order('DBL-A4', 80), order('DBL-A5', 80)]
  const duplicate = await createOrderInCMS(checkoutSession([
    { sku: 'DBL-A4', qty: 1, name: 'T-Sheet DBL', variantLabel: 'A4', price: 20 },
  ]))

  assert.equal(duplicate.created, false)
  assert.equal(state.posts.length, 1, 'nessun secondo POST: lo snapshot non si puo\' riscrivere')
  assert.deepEqual(state.posts[0]!.productionEtaSnapshot, frozen)
})

test('checkout: due righe dello stesso SKU non perdono la promessa', async () => {
  // Il carrello permette due righe dello stesso SKU quando cambiano gli
  // attributi (chiave `sku + attributi`). Prima questo carrello arrivava al
  // lettore come elenchi disallineati: `productionEtaDays` assente e snapshot
  // `unavailable` con CMS sano. I pezzi sono 2 + 3 = 5, la promessa e' la base
  // del prodotto (2 giorni) con la coda vuota.
  const result = await createOrderInCMS(checkoutSession([
    { sku: 'DBL-A4', qty: 2, name: 'T-Sheet DBL', variantLabel: 'A4', price: 20 },
    { sku: 'DBL-A4', qty: 3, name: 'T-Sheet DBL', variantLabel: 'A4', price: 20 },
  ]))

  assert.equal(result.created, true)
  assert.equal(state.posts.length, 1)
  const posted = state.posts[0]!
  assert.equal(posted.productionEtaDays, 2)

  const snapshot = posted.productionEtaSnapshot as Record<string, unknown>
  assert.equal(snapshot.state, 'frozen')
  assert.equal(snapshot.days, 2)
  assert.deepEqual(snapshot.lines, [{
    sku: 'DBL-A4',
    format: 'a4',
    quantity: 5,
    productionDays: 2,
    extraDays: 0,
    days: 2,
  }])
})

test('checkout: con il CMS giu\' l\'ordine si crea comunque, senza promessa inventata', async () => {
  state.failOrders = true

  const result = await createOrderInCMS(checkoutSession([
    { sku: 'DBL-A4', qty: 1, name: 'T-Sheet DBL', variantLabel: 'A4', price: 20 },
  ]))

  assert.equal(result.created, true)
  assert.equal(state.posts.length, 1)
  const posted = state.posts[0]!
  assert.equal('productionEtaDays' in posted, false)
  const snapshot = posted.productionEtaSnapshot as Record<string, unknown>
  assert.equal(snapshot.state, 'unavailable')
  assert.equal(snapshot.days, null)
  assert.equal(snapshot.promisedDate, null)
  assert.equal(snapshot.reason, 'estimate_cms_unavailable')
})

test('checkout: un catalogo giu\' non inventa i tempi base', async () => {
  state.failCatalog = true
  state.orders = [order('DBL-A4', 1)]

  await createOrderInCMS(checkoutSession([
    { sku: 'DBL-A4', qty: 1, name: 'T-Sheet DBL', variantLabel: 'A4', price: 20 },
  ]))

  const snapshot = state.posts[0]!.productionEtaSnapshot as Record<string, unknown>
  assert.equal(snapshot.state, 'unavailable')
  assert.equal(snapshot.reason, 'catalog_unavailable')
  assert.equal(snapshot.days, null)
  assert.equal('productionEtaDays' in state.posts[0]!, false)
})

test('checkout: lo snapshot e\' ricostruibile dai dati che contiene', async () => {
  state.orders = [order('DBL-A4', 20)]

  await createOrderInCMS(checkoutSession([
    { sku: 'DBL-A4', qty: 2, name: 'T-Sheet DBL', variantLabel: 'A4', price: 20 },
  ]))

  const snapshot = state.posts[0]!.productionEtaSnapshot as Record<string, unknown>
  const lines = snapshot.lines as Array<Record<string, number | string>>
  assert.equal(snapshot.catalogState, 'ok', 'senza catalogo verificato non esiste una promessa da ricostruire')
  const rebuiltDays = Math.max(...lines.map((line) => Number(line.days)))
  const rebuiltExtra = Math.max(...lines.map((line) => Number(line.extraDays)))

  assert.equal(snapshot.days, rebuiltDays)
  assert.equal(snapshot.extraDays, rebuiltExtra)
  assert.equal(snapshot.promisedDate, addWorkingDays(String(snapshot.dayKey), Number(snapshot.days)))
  // E il calcolo da zero, sui soli dati che lo snapshot contiene, produce lo
  // stesso risultato: nello snapshot ci sono giornata, righe e tempi base, non
  // soltanto il numero finale.
  const rebuilt = buildProductionEtaSnapshot({
    now: new Date(String(snapshot.computedAt)),
    estimate: {
      state: 'ok',
      dayKey: String(snapshot.dayKey),
      computedAt: String(snapshot.computedAt),
      batchSize: Number(snapshot.batchSize),
      loads: {},
      extraDaysByFormat: {},
      extraDays: Number(snapshot.extraDays),
      requestedPiecesByFormat: {},
      requested: [],
      unknownSkus: [],
      unknownPieces: 0,
      excludedOrders: [],
      catalogState: 'ok',
      ordersWindowHours: 96,
      ordersRead: 0,
      lines: lines.map((line) => ({
        sku: String(line.sku),
        format: line.format === null ? null : String(line.format),
        quantity: Number(line.quantity),
        productionDays: Number(line.productionDays),
        extraDays: Number(line.extraDays),
        days: Number(line.days),
      })),
      totalDays: Number(snapshot.days),
      promisedProductionDate: String(snapshot.promisedDate),
      productionDaysAssumedZero: snapshot.productionDaysAssumedZero as string[],
    },
  })

  assert.equal(rebuilt.state, 'frozen')
  assert.equal(rebuilt.days, snapshot.days)
  assert.equal(rebuilt.promisedDate, snapshot.promisedDate)
  assert.equal(rebuilt.extraDays, snapshot.extraDays)
})
