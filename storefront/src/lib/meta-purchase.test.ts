/**
 * Test del ponte sessione Stripe -> evento Purchase.
 *
 * Il rischio vero qui non e' la sintassi: e' che il webhook mandi a Meta un
 * valore o un consenso sbagliati. Tre casi che questi test bloccano:
 *
 * - il consenso letto da un campo che non esiste (o con un valore diverso da
 *   `granted`) fa partire un evento per chi non ha accettato;
 * - l'importo in centesimi finisce in `value` (un acquisto da 49,90 EUR
 *   diventa 4990 EUR e falsa il ROAS di due ordini di grandezza);
 * - il nome completo finisce in `fn` e `ln` non viene mai compilato.
 */

import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import { test } from 'node:test'

import { encodeCheckoutItemsMetadata } from './checkout-items-metadata'
import { sha256Hex, type MetaCapiConfig } from './meta-capi'
import {
  metaUserDataFromSession,
  preferredAddress,
  purchaseLinesFromSession,
  purchaseSourceUrl,
  sendPurchaseForSession,
  splitCustomerName,
  type PurchaseSessionLike,
} from './meta-purchase'

const CONFIG: MetaCapiConfig = {
  pixelId: '1197188622445284',
  accessToken: 'EAAB-test-token',
  testEventCode: null,
}

const silentLogger = { error: () => {} }

interface CapturedCall {
  url: string
  init: RequestInit
}

function makeFetch(): { fetch: typeof fetch; calls: CapturedCall[] } {
  const calls: CapturedCall[] = []
  const fake = async (url: string | URL | Request, init?: RequestInit): Promise<Response> => {
    calls.push({ url: String(url), init: init ?? {} })
    return new Response(JSON.stringify({ events_received: 1 }), { status: 200 })
  }
  return { fetch: fake as unknown as typeof fetch, calls }
}

function chunkedMetadata(): Record<string, string> {
  const encoded = encodeCheckoutItemsMetadata([
    {
      sku: 'FOOLISH-INFINITY-KIT-01',
      qty: 1,
      name: 'FOOLISH INFINITY — Kit completo',
      variantLabel: 'Fine linea media, colore avorio',
      price: 89.9,
    },
    { sku: 'T-SHEET-DBL', qty: 2, name: 'T-Sheet DBL', variantLabel: 'Doppio strato', price: 12.5 },
  // 170 caratteri per valore: le righe complete ci stanno una per blocco, ma
  // tutte insieme no — quindi la codifica deve passare al formato a blocchi.
  ], 170)
  assert.ok(encoded, 'la codifica a blocchi deve riuscire con 170 caratteri per valore')
  assert.ok(encoded.chunks, 'con 170 caratteri per valore le righe devono finire a blocchi')

  const metadata: Record<string, string> = {
    items_json: encoded.itemsJson,
    items_json_format: 'chunks_v1',
    items_json_chunks: String(encoded.chunks.length),
  }
  encoded.chunks.forEach((chunk, index) => {
    metadata[`items_json_${index + 1}`] = chunk
  })
  return metadata
}

function sessionWith(overrides: Partial<PurchaseSessionLike> = {}): PurchaseSessionLike {
  return {
    metadata: { order_ref: 'FOOLISH-abc123', customer_name: 'Mario Rossi', meta_consent: 'granted' },
    amount_total: 4990,
    currency: 'eur',
    customer_email: 'mario.rossi@example.com',
    customer_details: {
      name: 'Mario Rossi',
      email: 'Mario.Rossi@Example.com',
      phone: '+39 333 123 4567',
      address: { city: 'Chieri', postal_code: '10023', country: 'IT' },
    },
    collected_information: null,
    ...overrides,
  }
}

test('purchaseLinesFromSession legge il formato a blocchi', () => {
  const lines = purchaseLinesFromSession({ metadata: chunkedMetadata() })
  assert.deepEqual(lines, [
    { sku: 'FOOLISH-INFINITY-KIT-01', quantity: 1, unitPriceEuros: 89.9 },
    { sku: 'T-SHEET-DBL', quantity: 2, unitPriceEuros: 12.5 },
  ])
})

test('purchaseLinesFromSession: metadata assenti o rotti non inventano righe', () => {
  assert.deepEqual(purchaseLinesFromSession({ metadata: {} }), [])
  assert.deepEqual(purchaseLinesFromSession({ metadata: { items_json: 'non-json' } }), [])
  assert.deepEqual(purchaseLinesFromSession({ metadata: null }), [])
})

test('splitCustomerName divide nome e cognome, e non inventa un cognome', () => {
  assert.deepEqual(splitCustomerName('Mario Rossi'), { firstName: 'Mario', lastName: 'Rossi' })
  assert.deepEqual(splitCustomerName('  Anna  Maria   Bianchi '), { firstName: 'Anna', lastName: 'Maria Bianchi' })
  assert.deepEqual(splitCustomerName('Mario'), { firstName: 'Mario', lastName: null })
  assert.deepEqual(splitCustomerName(''), { firstName: null, lastName: null })
  assert.deepEqual(splitCustomerName(null), { firstName: null, lastName: null })
})

test('l\'indirizzo di spedizione vince su quello di fatturazione', () => {
  const session = sessionWith({
    customer_details: {
      name: 'Mario Rossi',
      email: 'mario@example.com',
      address: { city: 'Torino', postal_code: '10100', country: 'IT' },
    },
    collected_information: {
      shipping_details: { address: { city: 'Chieri', postal_code: '10023', country: 'IT' } },
    },
  })
  assert.equal(preferredAddress(session)?.city, 'Chieri')
})

test('metaUserDataFromSession: email hashata, fbp/fbc dai metadata della sessione', () => {
  const userData = metaUserDataFromSession(sessionWith({
    metadata: {
      order_ref: 'FOOLISH-abc123',
      meta_consent: 'granted',
      meta_fbp: 'fb.1.1700000000000.1234567890',
      meta_fbc: 'fb.1.1700000000000.IwAR123',
    },
  }))

  assert.equal(userData.email, 'Mario.Rossi@Example.com') // il valore viene hashato dopo, in meta-capi
  assert.equal(userData.fbp, 'fb.1.1700000000000.1234567890')
  assert.equal(userData.fbc, 'fb.1.1700000000000.IwAR123')
  assert.equal(userData.countryCode, 'IT')
  assert.equal(userData.city, 'Chieri')

  // Nessun IP dall'oggetto sessione: il webhook non ha l'IP del cliente.
  assert.equal(userData.clientIp, undefined)
  assert.equal(userData.userAgent, undefined)
})

test('purchaseSourceUrl usa la pagina di ringraziamento e non lascia doppie barre', () => {
  assert.equal(purchaseSourceUrl('https://thefoolishbutcher.com'), 'https://thefoolishbutcher.com/it/grazie')
  assert.equal(purchaseSourceUrl('https://thefoolishbutcher.com/'), 'https://thefoolishbutcher.com/it/grazie')
})

test('sendPurchaseForSession: senza meta_consent granted NESSUNA chiamata', async () => {
  for (const metadata of [
    { order_ref: 'FOOLISH-abc123' },
    { order_ref: 'FOOLISH-abc123', meta_consent: 'denied' },
    { order_ref: 'FOOLISH-abc123', meta_consent: 'true' },
  ]) {
    const { fetch, calls } = makeFetch()
    const result = await sendPurchaseForSession({
      session: sessionWith({ metadata }),
      orderRef: 'FOOLISH-abc123',
      config: CONFIG,
      fetchImpl: fetch,
      logger: silentLogger,
    })
    assert.deepEqual(result, { status: 'skipped', reason: 'consent_denied' })
    assert.equal(calls.length, 0)
  }
})

test('sendPurchaseForSession: con consenso manda un Purchase con valore in euro', async () => {
  const { fetch, calls } = makeFetch()

  const result = await sendPurchaseForSession({
    session: sessionWith({ metadata: { ...chunkedMetadata(), meta_consent: 'granted' } }),
    orderRef: 'FOOLISH-abc123',
    storefrontUrl: 'https://thefoolishbutcher.com',
    config: CONFIG,
    fetchImpl: fetch,
    logger: silentLogger,
    now: new Date('2026-12-01T12:00:00.000Z'),
  })

  assert.equal(result.status, 'sent')
  assert.equal(calls.length, 1)

  const body = JSON.parse(String(calls[0]!.init.body)) as {
    data: Array<{
      event_name: string
      event_id: string
      event_time: number
      event_source_url: string
      user_data: Record<string, string>
      custom_data: Record<string, unknown>
    }>
  }
  const event = body.data[0]!

  assert.equal(event.event_name, 'Purchase')
  // Stesso id che manda il browser sulla pagina di ringraziamento.
  assert.equal(event.event_id, 'purchase_FOOLISH-abc123')
  assert.equal(event.event_time, Math.floor(Date.parse('2026-12-01T12:00:00.000Z') / 1000))
  assert.equal(event.event_source_url, 'https://thefoolishbutcher.com/it/grazie')

  // 4990 centesimi = 49,90 EUR, NON 4990.
  assert.equal(event.custom_data.value, 49.9)
  assert.equal(event.custom_data.currency, 'EUR')
  assert.equal(event.custom_data.order_id, 'FOOLISH-abc123')
  assert.equal(event.custom_data.num_items, 3)

  // Dati personali hashati, mai in chiaro.
  assert.equal(event.user_data.em, sha256Hex('mario.rossi@example.com'))
  assert.equal(event.user_data.fn, sha256Hex('mario'))
  assert.equal(event.user_data.ln, sha256Hex('rossi'))
  const serialized = String(calls[0]!.init.body)
  assert.equal(serialized.includes('mario.rossi@example.com'), false)
  assert.equal(serialized.includes('Mario Rossi'), false)
})

test('sendPurchaseForSession: un guasto di Meta non lancia (il webhook deve proseguire)', async () => {
  const failing = (async () => {
    throw new Error('graph down')
  }) as unknown as typeof fetch

  const result = await sendPurchaseForSession({
    session: sessionWith(),
    orderRef: 'FOOLISH-abc123',
    config: CONFIG,
    fetchImpl: failing,
    logger: silentLogger,
  })

  assert.equal(result.status, 'failed')
})

/* -------------------------------------------------------------------------- */
/* Cablaggio: il webhook deve continuare a chiamare il ponte                   */
/* -------------------------------------------------------------------------- */

/**
 * Guardia strutturale, non prova di comportamento: il comportamento (valore,
 * consenso, hashing) e' provato sopra sui dati veri della sessione. Questa
 * verifica serve a impedire che, in un refactor della rotta, la chiamata sparisca
 * o scivoli PRIMA della persistenza dell'ordine — dove l'`order_ref` non esiste
 * ancora e l'evento partirebbe con un identificatore inventato.
 */
test('il webhook chiama la CAPI dopo aver persistito l\'ordine', () => {
  const routePath = path.join(process.cwd(), 'src', 'app', 'api', 'webhook', 'stripe', 'route.ts')
  const source = fs.readFileSync(routePath, 'utf8')

  const persistence = source.indexOf('persistedOrderRef = persistence.orderRef')
  const call = source.indexOf('sendPurchaseForSession({')
  assert.ok(persistence > -1, 'la persistenza dell\'ordine non e\' piu\' riconoscibile nel webhook')
  assert.ok(call > -1, 'il webhook non chiama piu\' la Conversions API')
  assert.ok(call > persistence, 'l\'evento Purchase parte prima che l\'ordine sia persistito')
})
