/**
 * Test della Conversions API di Meta.
 *
 * Cosa difendono, in ordine di gravita' se si rompessero:
 *
 * 1. **Il consenso.** Un evento che parte senza consenso e' una violazione, non
 *    un bug di statistica. Il primo test verifica che senza consenso non esista
 *    NESSUNA chiamata di rete.
 * 2. **La deduplica.** Browser e server devono mandare lo stesso `event_id`,
 *    altrimenti l'acquisto viene contato due volte.
 * 3. **I dati personali.** Email, telefono e nome devono uscire solo hashati:
 *    il test cerca il testo in chiaro nel corpo della richiesta e fallisce se
 *    lo trova.
 * 4. **Il silenzio quando mancano le credenziali.** Senza token la funzione
 *    salta e lo dichiara; non deve mai lanciare, perche' e' chiamata dentro il
 *    webhook di un pagamento gia' incassato.
 */

import assert from 'node:assert/strict'
import { test } from 'node:test'

import {
  META_DEFAULT_TIMEOUT_MS,
  META_GRAPH_ENDPOINT,
  META_PIXEL_ID_ENV,
  META_CAPI_TOKEN_ENV,
  META_TEST_EVENT_CODE_ENV,
  buildMetaUserData,
  buildPurchaseEvent,
  metaCapiConfigured,
  normalizeCity,
  normalizeCountryCode,
  normalizeEmail,
  normalizeName,
  normalizePhone,
  normalizePostalCode,
  readMetaCapiConfig,
  sendMetaEvents,
  sendPurchaseEvent,
  sha256Hex,
  type MetaCapiConfig,
} from './meta-capi'
import { buildBrowserPurchaseData, purchaseEventId } from './meta-events'

const CONFIG: MetaCapiConfig = {
  pixelId: '1197188622445284',
  accessToken: 'EAAB-test-token',
  testEventCode: null,
}

interface CapturedCall {
  url: string
  init: RequestInit
}

function makeFetch(response: { status?: number; body?: string } = {}): { fetch: typeof fetch; calls: CapturedCall[] } {
  const calls: CapturedCall[] = []
  const status = response.status ?? 200
  const body = response.body ?? JSON.stringify({ events_received: 1, fbtrace_id: 'trace' })

  const fake = async (url: string | URL | Request, init?: RequestInit): Promise<Response> => {
    calls.push({ url: String(url), init: init ?? {} })
    return new Response(body, { status })
  }

  return { fetch: fake as unknown as typeof fetch, calls }
}

const silentLogger = { error: () => {} }

test('sha256Hex produce l\'hash atteso (vettore noto)', () => {
  assert.equal(sha256Hex('abc'), 'ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad')
})

test('normalizzazione: i campi seguono la forma che Meta richiede', () => {
  assert.equal(normalizeEmail('  Mario.Rossi@Example.COM '), 'mario.rossi@example.com')
  assert.equal(normalizeEmail(''), null)
  assert.equal(normalizePhone('+39 333 123-4567'), '393331234567')
  assert.equal(normalizeName('  Mario '), 'mario')
  assert.equal(normalizeCity("Reggio Emilia"), 'reggioemilia')
  assert.equal(normalizePostalCode('10 100'), '10100')
  assert.equal(normalizeCountryCode('IT'), 'it')
  assert.equal(normalizeCountryCode('Italia'), null)
})

test('buildMetaUserData: hasha i dati personali e omette i campi assenti', () => {
  const data = buildMetaUserData({
    email: 'Mario@Example.com',
    phone: '+393331234567',
    firstName: 'Mario',
    lastName: 'Rossi',
    city: 'Chieri',
    postalCode: '10023',
    countryCode: 'IT',
    fbp: 'fb.1.1700000000000.1234567890',
    fbc: 'fb.1.1700000000000.IwAR123',
  })

  assert.equal(data.em, sha256Hex('mario@example.com'))
  assert.equal(data.ph, sha256Hex('393331234567'))
  assert.equal(data.fn, sha256Hex('mario'))
  assert.equal(data.ln, sha256Hex('rossi'))
  assert.equal(data.ct, sha256Hex('chieri'))
  assert.equal(data.zp, sha256Hex('10023'))
  assert.equal(data.country, sha256Hex('it'))
  // fbp/fbc non si hashat.
  assert.equal(data.fbp, 'fb.1.1700000000000.1234567890')
  assert.equal(data.fbc, 'fb.1.1700000000000.IwAR123')

  // Un cliente senza email non produce l'hash della stringa vuota: quel valore
  // sarebbe identico per tutti e peggiorerebbe il match.
  const anonymous = buildMetaUserData({ email: null, city: null })
  assert.deepEqual(anonymous, {})
})

test('purchaseEventId e\' deterministico e leggibile', () => {
  const first = purchaseEventId('FOOLISH-abc123')
  const second = purchaseEventId('FOOLISH-abc123')
  assert.equal(first, second)
  assert.equal(first, 'purchase_FOOLISH-abc123')
  assert.notEqual(first, purchaseEventId('FOOLISH-def456'))
})

test('buildPurchaseEvent: valore in valuta, valuta maiuscola, righe e conteggio', () => {
  const event = buildPurchaseEvent({
    orderRef: 'FOOLISH-abc123',
    valueCents: 4990,
    currency: 'eur',
    lines: [
      { sku: 'SKU-A', quantity: 2, unitPriceEuros: 19.95 },
      { sku: 'SKU-B', quantity: 1, unitPriceEuros: 10 },
    ],
    sourceUrl: 'https://thefoolishbutcher.com/it/grazie',
    userData: { em: sha256Hex('mario@example.com') },
    eventTime: 1_760_000_000,
  })

  assert.equal(event.event_name, 'Purchase')
  assert.equal(event.event_id, 'purchase_FOOLISH-abc123')
  assert.equal(event.action_source, 'website')
  assert.equal(event.event_time, 1_760_000_000)
  assert.equal(event.event_source_url, 'https://thefoolishbutcher.com/it/grazie')
  assert.deepEqual(event.custom_data, {
    currency: 'EUR',
    value: 49.9,
    order_id: 'FOOLISH-abc123',
    content_type: 'product',
    content_ids: ['SKU-A', 'SKU-B'],
    contents: [
      { id: 'SKU-A', quantity: 2, item_price: 19.95 },
      { id: 'SKU-B', quantity: 1, item_price: 10 },
    ],
    num_items: 3,
  })
})

/* -------------------------------------------------------------------------- */
/* Consenso: il gate che deve venire prima di tutto                           */
/* -------------------------------------------------------------------------- */

test('sendPurchaseEvent senza consenso: nessuna chiamata di rete', async () => {
  const { fetch, calls } = makeFetch()

  const result = await sendPurchaseEvent({
    orderRef: 'FOOLISH-noconsent',
    valueCents: 1000,
    currency: 'eur',
    lines: [{ sku: 'SKU-A', quantity: 1, unitPriceEuros: 10 }],
    sourceUrl: 'https://thefoolishbutcher.com/it/grazie',
    userData: { email: 'mario@example.com' },
    marketingConsent: false,
    config: CONFIG,
    fetchImpl: fetch,
    logger: silentLogger,
  })

  assert.deepEqual(result, { status: 'skipped', reason: 'consent_denied' })
  assert.equal(calls.length, 0)
})

test('sendPurchaseEvent: senza credenziali salta senza lanciare', async () => {
  const { fetch, calls } = makeFetch()

  const result = await sendPurchaseEvent({
    orderRef: 'FOOLISH-nokeys',
    valueCents: 1000,
    currency: 'eur',
    lines: [],
    sourceUrl: 'https://thefoolishbutcher.com/it/grazie',
    userData: {},
    marketingConsent: true,
    config: { pixelId: null, accessToken: null, testEventCode: null },
    fetchImpl: fetch,
    logger: silentLogger,
  })

  assert.deepEqual(result, { status: 'skipped', reason: 'not_configured' })
  assert.equal(calls.length, 0)
})

test('sendPurchaseEvent con consenso: un POST, dati personali solo hashati', async () => {
  const { fetch, calls } = makeFetch()

  const result = await sendPurchaseEvent({
    orderRef: 'FOOLISH-consent',
    valueCents: 2500,
    currency: 'eur',
    lines: [{ sku: 'SKU-A', quantity: 1, unitPriceEuros: 25 }],
    sourceUrl: 'https://thefoolishbutcher.com/it/grazie',
    userData: {
      email: 'Mario.Rossi@Example.com',
      phone: '+39 333 123 4567',
      firstName: 'Mario',
      lastName: 'Rossi',
      city: 'Chieri',
    },
    marketingConsent: true,
    config: CONFIG,
    fetchImpl: fetch,
    logger: silentLogger,
  })

  assert.equal(result.status, 'sent')
  assert.equal(result.eventsReceived, 1)
  assert.equal(calls.length, 1)

  const call = calls[0]!
  assert.equal(call.url, `${META_GRAPH_ENDPOINT}/${CONFIG.pixelId}/events`)
  const body = JSON.parse(String(call.init.body)) as {
    data: Array<Record<string, unknown>>
    access_token: string
  }
  assert.equal(body.access_token, CONFIG.accessToken)
  assert.equal(body.data.length, 1)

  const event = body.data[0]!
  assert.equal(event.event_name, 'Purchase')
  assert.equal(event.event_id, purchaseEventId('FOOLISH-consent'))
  assert.equal((event.custom_data as Record<string, unknown>).value, 25)

  // Il cuore del test: nessun dato personale in chiaro nel corpo inviato.
  const serialized = String(call.init.body)
  for (const plain of ['Mario', 'Rossi', 'mario.rossi@example.com', '3331234567', 'Chieri']) {
    assert.equal(
      serialized.toLowerCase().includes(plain.toLowerCase()),
      false,
      `dato personale in chiaro nel payload: ${plain}`,
    )
  }
})

test('sendMetaEvents: test_event_code viaggia solo quando e\' impostato', async () => {
  const event = buildPurchaseEvent({
    orderRef: 'FOOLISH-test-code',
    valueCents: 100,
    currency: 'eur',
    lines: [],
    sourceUrl: 'https://thefoolishbutcher.com/it/grazie',
    userData: {},
    eventTime: 1_760_000_000,
  })

  const withoutCode = makeFetch()
  await sendMetaEvents({ events: [event], config: CONFIG, fetchImpl: withoutCode.fetch, logger: silentLogger })
  const bodyWithout = JSON.parse(String(withoutCode.calls[0]!.init.body)) as Record<string, unknown>
  assert.equal('test_event_code' in bodyWithout, false)

  const withCode = makeFetch()
  await sendMetaEvents({
    events: [event],
    config: { ...CONFIG, testEventCode: 'TEST12345' },
    fetchImpl: withCode.fetch,
    logger: silentLogger,
  })
  const bodyWith = JSON.parse(String(withCode.calls[0]!.init.body)) as Record<string, unknown>
  assert.equal(bodyWith.test_event_code, 'TEST12345')
})

test('sendMetaEvents: un guasto HTTP e\' un risultato, non un\'eccezione', async () => {
  const { fetch } = makeFetch({ status: 400, body: '{"error":{"message":"invalid"}}' })

  const event = buildPurchaseEvent({
    orderRef: 'FOOLISH-bad',
    valueCents: 100,
    currency: 'eur',
    lines: [],
    sourceUrl: 'https://thefoolishbutcher.com/it/grazie',
    userData: {},
  })

  const result = await sendMetaEvents({ events: [event], config: CONFIG, fetchImpl: fetch, logger: silentLogger })
  assert.equal(result.status, 'failed')
  assert.equal(result.error, 'http_400')
})

test('sendMetaEvents: un errore di rete diventa failed, senza credenziali nel messaggio', async () => {
  const failing = (async () => {
    throw new Error('network down')
  }) as unknown as typeof fetch

  const event = buildPurchaseEvent({
    orderRef: 'FOOLISH-net',
    valueCents: 100,
    currency: 'eur',
    lines: [],
    sourceUrl: 'https://thefoolishbutcher.com/it/grazie',
    userData: {},
  })

  const result = await sendMetaEvents({ events: [event], config: CONFIG, fetchImpl: failing, logger: silentLogger })
  assert.equal(result.status, 'failed')
  assert.equal(result.error, 'network down')
  assert.equal(JSON.stringify(result).includes(CONFIG.accessToken ?? ''), false)
})

test('sendMetaEvents: nessun evento da mandare -> skipped, nessuna chiamata', async () => {
  const { fetch, calls } = makeFetch()
  const result = await sendMetaEvents({ events: [], config: CONFIG, fetchImpl: fetch, logger: silentLogger })
  assert.deepEqual(result, { status: 'skipped', reason: 'no_events' })
  assert.equal(calls.length, 0)
})

test('readMetaCapiConfig: legge i nomi documentati e ignora i valori vuoti', () => {
  const config = readMetaCapiConfig({
    [META_PIXEL_ID_ENV]: ' 1197188622445284 ',
    [META_CAPI_TOKEN_ENV]: '',
    [META_TEST_EVENT_CODE_ENV]: ' TEST1 ',
  })
  assert.equal(config.pixelId, '1197188622445284')
  assert.equal(config.accessToken, null)
  assert.equal(config.testEventCode, 'TEST1')
  assert.equal(metaCapiConfigured(config), false)
  assert.equal(
    metaCapiConfigured({ pixelId: '1197188622445284', accessToken: 'tok', testEventCode: null }),
    true,
  )
})

test('il timeout predefinito resta corto: il webhook non puo\' restare appeso a Meta', () => {
  assert.ok(META_DEFAULT_TIMEOUT_MS <= 5000)
})

/**
 * I due lati dello stesso evento devono dire la stessa cosa: se `value` o
 * `num_items` divergono, l'evento deduplicato cambia contenuto a seconda di chi
 * arriva per primo (browser o server).
 */
test('browser e Conversions API descrivono lo stesso acquisto con gli stessi numeri', () => {
  const orderRef = 'FOOLISH-dedup01'
  const lines = [
    { sku: 'SKU-A', quantity: 2, unitPriceEuros: 19.95 },
    { sku: 'SKU-B', quantity: 3, unitPriceEuros: 3.3 },
  ]
  // 2 * 19.95 + 3 * 3.30 = 49.80, che e' anche amount_total in centesimi / 100.
  const totalCents = 4980

  const serverEvent = buildPurchaseEvent({
    orderRef,
    valueCents: totalCents,
    currency: 'eur',
    lines,
    sourceUrl: 'https://thefoolishbutcher.com/it/grazie',
    userData: {},
  })

  const browserData = buildBrowserPurchaseData({
    totalEuros: totalCents / 100,
    orderRef,
    itemQuantity: lines.reduce((sum, line) => sum + line.quantity, 0),
  })

  assert.equal(serverEvent.event_id, purchaseEventId(orderRef))
  assert.equal(serverEvent.custom_data?.value, browserData.value)
  assert.equal(serverEvent.custom_data?.currency, browserData.currency)
  assert.equal(serverEvent.custom_data?.order_id, browserData.order_id)
  assert.equal(serverEvent.custom_data?.num_items, browserData.num_items)
  assert.equal(browserData.num_items, 5, 'num_items sono i pezzi, non le righe')
})
