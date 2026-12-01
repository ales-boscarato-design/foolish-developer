/**
 * Test della rotta che serve il prezzo extra-UE al carrello.
 *
 * Perche' esiste: e' l'unico punto in cui il negozio parla con la Pi di Alfred e
 * con il catalogo, e l'unico che puo' far uscire un prezzo sbagliato verso il
 * browser. Il test copre i casi che contano per i soldi: quota reale, fallback
 * quando la Pi non risponde, carrello con pack, destinazione UE, limite di
 * richieste, catalogo giu', e nessuna fuga di segreti nella risposta.
 */

import assert from 'node:assert/strict'
import test from 'node:test'

import { NextRequest } from 'next/server'

const SHARED_SECRET = 'test-shared-secret-do-not-log'
const QUOTE_URL = 'https://quote.test/landed-cost/v1/quote'
process.env.LANDED_COST_URL = QUOTE_URL
process.env.LANDED_COST_SHARED_SECRET = SHARED_SECRET
process.env.SHIPPING_QUOTE_TOKEN_SECRET = 'test-token-secret'

import { POST } from './route'
import { cartFingerprint, resolveExtraEuShipping, resolveExtraEuShippingOutcome, verifyQuoteToken } from '@/lib/landed-cost'
import { parseQuoteModes } from '@/lib/import-mode'

const PRICES: Record<string, number> = {
  'T-3D-WMN-BCK': 99,
  'TS-A4': 23.9,
  'TS-A5': 12.5,
}

/** Risposta del servizio di quota con la forma reale (CH, Basel, merce 99),
 * copiata dalla quota dell'11/11/2026 (fattura TFC-WEB-01642): copertura
 * `goods_plus_shipping` dichiarata e stima == quota. */
function quoteBody() {
  return {
    status: 'ok',
    goods_value: 99,
    parcel: { weight: 2, width: 40, height: 10, length: 40, packages: 1 },
    services: [
      {
        service_id: 22131,
        carrier: 'UPS',
        service_name: 'Standard Access Point',
        transport: 23,
        management_fee: 0.99,
        insurance: 3.57,
        import_charges: 14.93,
        ddp_fee: 5.0,
        shipping_and_import: 47.49,
        landed_cost_estimate: 47.49,
        insurance_coverage: {
          policy: 'goods_plus_shipping',
          base: 142.92,
          declared_goods_value: 99,
          shipping_cost_excluding_premium: 43.92,
          rate: 0.025,
          premium: 3.57,
          premium_quoted: 3.57,
          premium_agrees: true,
          minimum_premium: 0.99,
          extra_cost: 0,
          base_set_at: 'purchase',
        },
        checkout_invoice_number: 'TFC-WEB-01642',
        expires_at: 1_800_000_000,
      },
    ],
  }
}

/** La stessa risposta, con il campo `modes` del contratto a due quote (card
 * t_53cd34a8): CH dichiara Fedex DAP 21,02 e UPS DDP 47,29. */
function quoteBodyWithModes() {
  return {
    ...quoteBody(),
    modes: [
      {
        mode: 'dap',
        available: true,
        price_cents: 2102,
        carrier: 'Fedex',
        components: { transport_cents: 1809, insurance_cents: 293 },
        reason: null,
      },
      {
        mode: 'ddp',
        available: true,
        price_cents: 4729,
        carrier: 'UPS',
        components: {
          transport_cents: 2300,
          insurance_cents: 357,
          import_charges_cents: 1477,
          ddp_fee_cents: 496,
          management_fee_cents: 99,
        },
        reason: null,
      },
    ],
  }
}

let quoteBehaviour: 'ok' | 'down' | 'error' | 'modes' = 'ok'
let cmsBehaviour: 'ok' | 'down' = 'ok'
let quoteCalls = 0

const realFetch = globalThis.fetch
globalThis.fetch = (async (input: RequestInfo | URL) => {
  const url = String(typeof input === 'string' ? input : input instanceof URL ? input.href : input.url)
  // L'URL base del CMS e' letto al caricamento del modulo: si stuba per
  // percorso, non per host.
  if (url.includes('/api/products')) {
    if (cmsBehaviour === 'down') {
      return new Response(JSON.stringify({ error: 'down' }), { status: 500 })
    }
    const sku = new URL(url).searchParams.get('where[variants.sku][equals]') ?? ''
    const price = PRICES[sku]
    return new Response(
      JSON.stringify({
        docs: price === undefined ? [] : [
          {
            id: 1,
            active: true,
            name: 'Prodotto ' + sku,
            variants: [{ sku, label: 'Standard', price, stockStatus: 'available' }],
            packs: [{ id: '2', quantity: 2, discountPercent: 10, name: 'Pack 2' }],
          },
        ],
      }),
      { status: 200, headers: { 'Content-Type': 'application/json' } },
    )
  }
  if (url === QUOTE_URL) {
    quoteCalls += 1
    if (quoteBehaviour === 'down') throw new TypeError('network down')
    if (quoteBehaviour === 'error') return new Response('{}', { status: 503 })
    const body = quoteBehaviour === 'modes' ? quoteBodyWithModes() : quoteBody()
    return new Response(JSON.stringify(body), { status: 200, headers: { 'Content-Type': 'application/json' } })
  }
  throw new Error(`fetch non previsto nel test: ${url}`)
}) as typeof fetch

function request(body: unknown, ip = '203.0.113.10'): NextRequest {
  return new NextRequest(new URL('https://shop.test/api/spedizione/quote'), {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', 'x-forwarded-for': ip },
    body: JSON.stringify(body),
  })
}

test.after(() => {
  globalThis.fetch = realFetch
})

test('destinazione extra-UE: risponde il prezzo della quota, senza segreti', async () => {
  quoteBehaviour = 'ok'
  const response = await POST(request({ country: 'CH', city: 'Basel', postalCode: '4058', items: [{ sku: 'T-3D-WMN-BCK', quantity: 1 }] }, '203.0.113.11'))
  assert.equal(response.status, 200)
  const body = await response.json()
  assert.equal(body.country, 'CH')
  assert.equal(body.costCents, 5224)
  assert.equal(body.source, 'live_quote')
  assert.equal(body.verified, true)
  assert.equal(body.checkoutInvoiceNumber, 'TFC-WEB-01642')
  // il browser riceve il prezzo, non la composizione del nostro margine
  assert.equal(body.basisCostCents, undefined)
  assert.equal(body.quoteFailure, undefined)
  const serialized = JSON.stringify(body)
  assert.ok(!serialized.includes(SHARED_SECRET))
  assert.ok(!serialized.includes('shared'))

  // il gettone congela ESATTAMENTE quel prezzo per quel carrello
  const fingerprint = cartFingerprint([{ sku: 'T-3D-WMN-BCK', quantity: 1 }], 'CH')
  // Dal 01/12/2026 il gettone e' legato alla MODALITA' doganale che ha
  // congelato: su questo percorso il servizio non espone `modes` e il prezzo
  // nasce da una base sdoganata, quindi la modalita' e' DDP.
  assert.equal(verifyQuoteToken(body.quoteToken, { countryCode: 'CH', fingerprint, mode: 'ddp' }), 5224)
  assert.equal(verifyQuoteToken(body.quoteToken, { countryCode: 'CH', fingerprint: 'altro', mode: 'ddp' }), null)

  // ACCETTAZIONE: quello che il carrello ha mostrato e' quello che il checkout
  // incassa riusando il gettone di QUESTA route. Il checkout chiama lo stesso
  // resolver con lo stesso carrello risolto dal catalogo e `goodsCents` = 9.900.
  const charged = await resolveExtraEuShipping({
    countryCode: 'CH',
    goodsCents: 9900,
    items: [{ sku: 'T-3D-WMN-BCK', quantity: 1 }],
    quoteToken: body.quoteToken,
  })
  assert.ok(charged)
  assert.equal(charged.costCents, body.costCents)
})

test('servizio con le due modalita\': il carrello le riceve, un gettone per modalita\', niente da incassare', async () => {
  // Il difetto che questo test chiude: la rotta chiamava il resolver senza una
  // modalita' scelta, riceveva `import_mode_required` e rispondeva 409 — quindi
  // il carrello non mostrava MAI le due opzioni e la pagina bloccava il
  // pagamento. La rotta deve solo MOSTRARE; il checkout resta severo.
  const items = [{ sku: 'T-3D-WMN-BCK', quantity: 2 }]
  quoteBehaviour = 'modes'
  const response = await POST(request({ country: 'CH', city: 'Basel', postalCode: '4058', items }, '203.0.113.30'))
  assert.equal(response.status, 200)
  const body = await response.json()

  // Il browser rilegge i blocchi con lo STESSO parser fail-closed del server:
  // se la rotta cambiasse forma (per esempio `priceCents`), il client
  // scarterebbe tutto e la scelta DAP/DDP non comparirebbe.
  const modes = parseQuoteModes(body)
  assert.ok(modes, 'il carrello deve poter leggere le due modalita')
  assert.deepEqual(modes.map((block) => block.mode), ['dap', 'ddp'])
  assert.equal(modes.find((block) => block.mode === 'dap')?.priceCents, 2102)
  assert.equal(modes.find((block) => block.mode === 'ddp')?.priceCents, 4729)
  // Il prezzo predefinito mostrato e' quello della prima modalita' acquistabile.
  assert.equal(body.costCents, 2102)

  const fingerprint = cartFingerprint(items, 'CH')
  // Un gettone per OGNI modalita', ognuno legato alla propria: il gettone DAP
  // non vale per il DDP (e viceversa).
  assert.equal(verifyQuoteToken(body.quoteTokens.dap, { countryCode: 'CH', fingerprint, mode: 'dap' }), 2102)
  assert.equal(verifyQuoteToken(body.quoteTokens.dap, { countryCode: 'CH', fingerprint, mode: 'ddp' }), null)
  assert.equal(verifyQuoteToken(body.quoteTokens.ddp, { countryCode: 'CH', fingerprint, mode: 'ddp' }), 4729)
  // Nessuna modalita' e' stata scelta: la risposta non dichiara `import_mode`
  // e non c'e' nessun prezzo "da incassare" senza scelta.
  assert.ok(!JSON.stringify(body).includes('import_mode'))

  // Il checkout NON passa il flag di anteprima: senza scelta non incassa.
  const strict = await resolveExtraEuShippingOutcome({
    countryCode: 'CH',
    goodsCents: 19800,
    items,
    quoteToken: body.quoteTokens.dap,
  })
  assert.equal(strict.status, 'import_mode_required')
  quoteBehaviour = 'ok'
})

test('Pi di Alfred giu: si risponde con la base prudenziale in casa, non con un errore', async () => {
  quoteBehaviour = 'down'
  const response = await POST(request({ country: 'US', city: 'New York', postalCode: '10001', items: [{ sku: 'TS-A4', quantity: 1 }] }, '203.0.113.12'))
  quoteBehaviour = 'ok'
  assert.equal(response.status, 200)
  const body = await response.json()
  assert.equal(body.verified, false)
  assert.ok(['price_table', 'profile'].includes(body.source))
  assert.ok(Number.isSafeInteger(body.costCents) && body.costCents >= 4800)
})

test('servizio di quota in errore: 503 dal servizio, prezzo prudenziale al cliente', async () => {
  quoteBehaviour = 'error'
  const response = await POST(request({ country: 'NO', city: 'Oslo', postalCode: '0150', items: [{ sku: 'TS-A5', quantity: 1 }] }, '203.0.113.13'))
  quoteBehaviour = 'ok'
  assert.equal(response.status, 200)
  const body = await response.json()
  assert.equal(body.verified, false)
  assert.ok(body.costCents >= 4800)
})

test('destinazione UE o non ammessa: nessuna quota, nessuna chiamata', async () => {
  const before = quoteCalls
  const italy = await POST(request({ country: 'IT', items: [{ sku: 'TS-A4', quantity: 1 }] }, '203.0.113.14'))
  assert.equal(italy.status, 400)
  // La Grecia e' una destinazione nuova (30/11/2026) ma resta UE: tariffa
  // piatta del carrello, nessuno sdoganamento da quotare alla Pi.
  const greece = await POST(request({ country: 'GR', city: 'Atene', postalCode: '104-31', items: [{ sku: 'TS-A4', quantity: 1 }] }, '203.0.113.19'))
  assert.equal(greece.status, 400)
  const unknown = await POST(request({ country: 'ZZ', items: [{ sku: 'TS-A4', quantity: 1 }] }, '203.0.113.15'))
  assert.equal(unknown.status, 400)
  // Islanda e' extra-UE ma NON e' fra le destinazioni servite: il rifiuto
  // arriva prima del catalogo e prima della Pi, non un preventivo inventato.
  const iceland = await POST(request({ country: 'IS', city: 'Reykjavik', postalCode: '101', items: [{ sku: 'TS-A4', quantity: 1 }] }, '203.0.113.20'))
  assert.equal(iceland.status, 400)
  assert.equal(quoteCalls, before)
})

test('carrello non valido o con pack: la quota non si inventa un prezzo piu piccolo', async () => {
  const empty = await POST(request({ country: 'CH', items: [] }, '203.0.113.16'))
  assert.equal(empty.status, 400)
  const pack = await POST(request({ country: 'CH', items: [{ sku: 'T-3D-WMN-BCK-pack-2', quantity: 2 }] }, '203.0.113.17'))
  assert.equal(pack.status, 409)
})

test('catalogo giu: 503, mai un prezzo calcolato su un carrello sconosciuto', async () => {
  cmsBehaviour = 'down'
  const response = await POST(request({ country: 'CH', items: [{ sku: 'TS-A4', quantity: 1 }] }, '203.0.113.18'))
  cmsBehaviour = 'ok'
  assert.equal(response.status, 503)
})

test('limite di richieste: il servizio di quota non e spammabile dal negozio', async () => {
  const ip = '203.0.113.19'
  let limited = 0
  for (let index = 0; index < 45; index += 1) {
    const response = await POST(request({ country: 'CH', items: [{ sku: 'TS-A4', quantity: 1 }] }, ip))
    if (response.status === 429) limited += 1
  }
  assert.ok(limited > 0, 'attesa almeno una risposta 429')
})
