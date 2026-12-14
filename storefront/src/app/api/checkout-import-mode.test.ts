/**
 * Checkout extra-UE: la scelta DAP/DDP arriva fino alla sessione Stripe.
 *
 * Il test importa l'HANDLER VERO della rotta (`./stripe/checkout/route`) e legge
 * i metadata che partono verso Stripe: e' il punto in cui la scelta del cliente
 * diventa un fatto contabile. Un test che chiamasse solo gli helper non
 * vedrebbe un `import_mode` dimenticato nel payload — ed e' esattamente il
 * difetto da cui nasce questa card (una pratica DDP creata per un ordine DAP:
 * 47,72 EUR di costo contro 14,99 incassati, ordine 31 Basilea).
 *
 * Niente rete: CMS e servizio di quota sono UNO stub `node:http` su porta
 * effimera, avviato prima del primo import della rotta (la rotta legge
 * `PAYLOAD_PUBLIC_URL` una volta sola, all'import: cambiare l'env fra un test e
 * l'altro non sposterebbe piu' niente e i test fallirebbero con 503 di
 * preflight). Stripe e' sostituito sulla classe: nessun addebito.
 */

import assert from 'node:assert/strict'
import { createRequire } from 'node:module'
import { createServer, type IncomingMessage, type Server, type ServerResponse } from 'node:http'
import type { AddressInfo } from 'node:net'
import test, { after, before } from 'node:test'
import { NextRequest } from 'next/server'
import Stripe from 'stripe'

const require = createRequire(import.meta.url)
const https = require('node:https') as typeof import('node:https')
const originalHttpsRequest = https.request
const originalHttpsGet = https.get
const originalFetch = globalThis.fetch
https.request = (() => { throw new Error('HTTPS disabled in test') }) as typeof https.request
https.get = https.request as typeof https.get

globalThis.fetch = ((input: RequestInfo | URL, init?: RequestInit) => {
  const url = new URL(typeof input === 'string' || input instanceof URL ? input : input.url)
  if (url.protocol !== 'http:' || !['127.0.0.1', 'localhost'].includes(url.hostname)) {
    return Promise.reject(new Error(`Only local HTTP allowed (${url.hostname})`))
  }
  return originalFetch(input, init)
}) as typeof fetch

const ENV_KEYS = [
  'PAYLOAD_PUBLIC_URL',
  'STOREFRONT_API_SECRET',
  'STRIPE_SECRET_KEY',
  'LANDED_COST_URL',
  'LANDED_COST_SHARED_SECRET',
  'UK_GBP_EUR_RATE',
  'SHIPPING_QUOTE_TOKEN_SECRET',
] as const
const originalEnv = Object.fromEntries(ENV_KEYS.map((key) => [key, process.env[key]]))

/** Le due modalita' della quotazione reale CH (DAP Fedex 2102, DDP UPS 4729). */
const CH_BOTH = {
  status: 'ok',
  goods_value: 99,
  parcel: { weight: 1, width: 20, height: 10, length: 30, packages: 1 },
  modes: [
    {
      mode: 'dap', available: true, price_cents: 2102, carrier: 'Fedex',
      components: { transport_cents: 1809, insurance_cents: 293 }, reason: null,
    },
    {
      mode: 'ddp', available: true, price_cents: 4729, carrier: 'UPS',
      components: { transport_cents: 2300, insurance_cents: 357, import_charges_cents: 1477, ddp_fee_cents: 496, management_fee_cents: 99 },
      reason: null,
    },
  ],
  services: [],
  cheapest: null,
}

/** La quotazione reale US: solo DAP (Poste 5354), DDP non quotabile. */
const US_DAP_ONLY = {
  status: 'ok',
  goods_value: 99,
  parcel: { weight: 1, width: 20, height: 10, length: 30, packages: 1 },
  modes: [
    {
      mode: 'dap', available: true, price_cents: 5354, carrier: 'Poste Italiane',
      components: { transport_cents: 4982, insurance_cents: 372 }, reason: null,
    },
    { mode: 'ddp', available: false, price_cents: null, carrier: null, components: null, reason: 'quote_incomplete' },
  ],
  services: [],
  cheapest: null,
}

const state = {
  productPrice: 99,
  quoteBody: CH_BOTH as unknown,
  quoteCalls: 0,
  cmsOrderPosts: 0,
  sessions: [] as Stripe.Checkout.SessionCreateParams[],
}

let server: Server | null = null
let restoreStripeClass: (() => void) | null = null

before(async () => {
  server = createServer((req: IncomingMessage, res: ServerResponse) => {
    const url = new URL(req.url ?? '/', 'http://127.0.0.1')
    res.setHeader('content-type', 'application/json')

    if (url.pathname === '/api/orders' && req.method === 'POST') {
      state.cmsOrderPosts += 1
      res.statusCode = 500
      res.end(JSON.stringify({ error: 'CMS writes are not part of this test' }))
      return
    }
    if (url.pathname === '/api/orders') {
      res.end(JSON.stringify({ docs: [] }))
      return
    }
    if (url.pathname === '/api/products/1') {
      res.end(JSON.stringify({
        id: 1,
        name: 'Synthetic extra-EU product',
        active: true,
        unlisted: false,
        section: 'tattoo',
        variants: [{
          sku: 'SYNTH-EXTRA-EU',
          label: 'Synthetic',
          price: state.productPrice,
          stockStatus: 'available',
        }],
      }))
      return
    }
    if (url.pathname === '/api/promo-codes') {
      res.end(JSON.stringify({ docs: [] }))
      return
    }
    if (url.pathname === '/quote') {
      state.quoteCalls += 1
      res.end(JSON.stringify(state.quoteBody))
      return
    }
    res.statusCode = 404
    res.end(JSON.stringify({ docs: [] }))
  })

  await new Promise<void>((resolve) => server!.listen(0, '127.0.0.1', resolve))
  const { port } = server!.address() as AddressInfo

  process.env.PAYLOAD_PUBLIC_URL = `http://127.0.0.1:${port}`
  process.env.STOREFRONT_API_SECRET = 'synthetic-test-secret'
  process.env.LANDED_COST_URL = `http://127.0.0.1:${port}/quote`
  process.env.LANDED_COST_SHARED_SECRET = 'synthetic-landed-cost-secret'
  process.env.SHIPPING_QUOTE_TOKEN_SECRET = 'synthetic-quote-token-secret'
  process.env.UK_GBP_EUR_RATE = '0.8588'
  process.env.STRIPE_SECRET_KEY = 'sk_test_synthetic'

  const stripe = new Stripe('sk_test_synthetic')
  const resource = Object.getPrototypeOf(stripe.checkout.sessions) as {
    create: (params: Stripe.Checkout.SessionCreateParams) => Promise<unknown>
  }
  const originalCreate = resource.create
  resource.create = async (params: Stripe.Checkout.SessionCreateParams) => {
    state.sessions.push(params)
    return { id: `cs_synthetic_${state.sessions.length}`, url: 'https://stripe.test/session' }
  }
  restoreStripeClass = () => { resource.create = originalCreate }
})

after(async () => {
  restoreStripeClass?.()
  await new Promise<void>((resolve) => (server ? server.close(() => resolve()) : resolve()))
  for (const key of ENV_KEYS) {
    if (originalEnv[key] === undefined) delete process.env[key]
    else process.env[key] = originalEnv[key]
  }
  https.request = originalHttpsRequest
  https.get = originalHttpsGet
  globalThis.fetch = originalFetch
})

/** Ogni caso parte da zero: nessuna sessione, nessuna quota, prezzi suoi. */
function reset(options: { productPrice?: number; quoteBody?: unknown } = {}) {
  state.sessions = []
  state.quoteCalls = 0
  state.cmsOrderPosts = 0
  state.productPrice = options.productPrice ?? 99
  state.quoteBody = options.quoteBody ?? CH_BOTH
}

const CH_CUSTOMER = {
  email: 'synthetic@example.invalid',
  name: 'Test Customer',
  firstName: 'Test',
  lastName: 'Customer',
  country: 'CH',
  address: 'Via Test 1',
  city: 'Torino',
  postalCode: '10100',
  phone: '+390111222333',
}

function customerFor(country: string) {
  if (country === 'GB') {
    return {
      ...CH_CUSTOMER,
      country: 'GB',
      address: '1 Test Street',
      city: 'London',
      postalCode: 'SW1A 1AA',
      phone: '+441111222333',
    }
  }
  if (country === 'US') {
    return {
      ...CH_CUSTOMER,
      country: 'US',
      address: '1 Test Street',
      city: 'New York',
      postalCode: '10001',
      phone: '+12111112222',
    }
  }
  return CH_CUSTOMER
}

async function postCheckout(body: Record<string, unknown>) {
  const { POST } = await import('./stripe/checkout/route')
  const { customer, ...rest } = body
  return POST(new NextRequest('http://shop.test/api/stripe/checkout', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({
      items: [{ productId: '1', sku: 'SYNTH-EXTRA-EU', quantity: 1 }],
      customer: customer ?? CH_CUSTOMER,
      ...rest,
    }),
  }))
}

/** La riga "Spedizione" della sessione: e' l'importo davvero addebitato. */
function chargedShippingCents(session: Stripe.Checkout.SessionCreateParams): number {
  const lines = session.line_items ?? []
  const shipping = lines.find((line) => line.price_data?.product_data?.name === 'Spedizione')
  return shipping?.price_data?.unit_amount ?? 0
}

test('DAP scelto: import_mode=dap e si addebita il price_cents del DAP', async () => {
  reset()
  const response = await postCheckout({ importMode: 'dap' })
  const bodyText = await response.clone().text()
  assert.equal(response.status, 200, bodyText)
  assert.equal(state.sessions.length, 1, bodyText)
  const session = state.sessions[0]!
  assert.equal(session.metadata?.import_mode, 'dap')
  assert.equal(session.metadata?.shipping_source, 'live_quote')
  assert.equal(chargedShippingCents(session), 2102, 'addebitato diverso dal price_cents DAP')
})

test('DDP scelto: import_mode=ddp e si addebita il price_cents del DDP', async () => {
  reset()
  const response = await postCheckout({ importMode: 'ddp' })
  const bodyText = await response.clone().text()
  assert.equal(response.status, 200, bodyText)
  const session = state.sessions[0]!
  assert.equal(session.metadata?.import_mode, 'ddp')
  assert.equal(chargedShippingCents(session), 4729)
})

test('due modalita\' disponibili e nessuna scelta: 409, nessuna sessione Stripe', async () => {
  reset()
  const response = await postCheckout({})
  const bodyText = await response.clone().text()
  assert.equal(response.status, 409, bodyText)
  assert.deepEqual(JSON.parse(bodyText), {
    error: 'Scegli come pagare dazi e IVA all\'importazione',
    code: 'import_mode_required',
  })
  assert.equal(state.sessions.length, 0, 'una sessione di pagamento senza scelta')
})

test('una modalita\' non valida non apre nessuna sessione', async () => {
  reset()
  const response = await postCheckout({ importMode: 'DAP' })
  const bodyText = await response.clone().text()
  assert.equal(response.status, 400, bodyText)
  assert.equal((JSON.parse(bodyText) as { code?: string }).code, 'import_mode_unknown')
  assert.equal(state.sessions.length, 0)
})

test('DDP non quotabile su questa destinazione: 409, nessun metadata inventato', async () => {
  reset({ quoteBody: US_DAP_ONLY })
  const response = await postCheckout({ importMode: 'ddp', customer: customerFor('US') })
  const bodyText = await response.clone().text()
  assert.equal(response.status, 409, bodyText)
  assert.equal((JSON.parse(bodyText) as { code?: string }).code, 'import_mode_unavailable')
  assert.equal(state.sessions.length, 0)
})

test('UK sotto £135 di merce: rifiuto tipizzato, zero sessioni, zero quote', async () => {
  reset({ productPrice: 100 })
  const response = await postCheckout({ importMode: 'dap', customer: customerFor('GB') })
  const bodyText = await response.clone().text()
  assert.equal(response.status, 409, bodyText)
  assert.equal((JSON.parse(bodyText) as { code?: string }).code, 'uk_below_threshold')
  assert.equal(state.sessions.length, 0, 'una sessione Stripe per una destinazione che non si vende')
  // Il rifiuto e' fiscale: non serve nemmeno una quota doganale.
  assert.equal(state.quoteCalls, 0)
})

test('UK sopra £135 di merce: si vende', async () => {
  reset({ productPrice: 200 })
  const response = await postCheckout({ importMode: 'ddp', customer: customerFor('GB') })
  const bodyText = await response.clone().text()
  assert.equal(response.status, 200, bodyText)
  assert.equal(state.sessions.length, 1, bodyText)
  assert.equal(state.sessions[0]!.metadata?.import_mode, 'ddp')
})

test('UK senza cambio dichiarato: non si vende (uk_rate_unavailable)', async () => {
  reset({ productPrice: 200 })
  const saved = process.env.UK_GBP_EUR_RATE
  delete process.env.UK_GBP_EUR_RATE
  try {
    const response = await postCheckout({ importMode: 'dap', customer: customerFor('GB') })
    const bodyText = await response.clone().text()
    assert.equal(response.status, 503, bodyText)
    assert.equal((JSON.parse(bodyText) as { code?: string }).code, 'uk_rate_unavailable')
    assert.equal(state.sessions.length, 0)
  } finally {
    process.env.UK_GBP_EUR_RATE = saved
  }
})

test('webhook: una sessione extra-UE senza import_mode non crea nessun ordine', async () => {
  reset()
  const { createOrderInCMS, ImportModeMissingError } = await import('@/lib/stripe-orders')
  const session = {
    id: 'cs_synthetic_no_mode',
    mode: 'payment',
    payment_status: 'paid',
    amount_total: 12_099,
    currency: 'eur',
    customer_email: 'synthetic@example.invalid',
    metadata: {
      order_ref: 'TFC-SYNTH-1',
      shipping_source: 'live_quote',
      // `import_mode` assente: e' il caso da cui nasce la regola.
    },
    collected_information: { shipping_details: { address: { country: 'CH' } } },
  } as unknown as Stripe.Checkout.Session

  await assert.rejects(
    () => createOrderInCMS(session),
    (error: unknown) => error instanceof ImportModeMissingError && error.code === 'import_mode_missing',
  )
  assert.equal(state.cmsOrderPosts, 0, 'un ordine e\' stato scritto senza la modalita\' doganale')
})
