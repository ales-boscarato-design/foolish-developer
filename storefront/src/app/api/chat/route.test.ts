/**
 * Test della rotta chat al confine HTTP.
 *
 * I due difetti che questa prova chiude: un caso che parte senza recapito, e
 * un fallimento del receiver senza un ripiego utilizzabile. Il fetch e'
 * iniettato: nessuna rete vera, ma la forma del POST (body, timestamp, firma)
 * e' quella che il receiver riceve davvero.
 */

import assert from 'node:assert/strict'
import { after, beforeEach, test } from 'node:test'

const ESCALATION_URL = 'https://receiver.test/hooks/foolish-chat-escalation'
const PROVIDER_URL = 'https://provider.test'
const SECRET = 'test-storefront-wh-secret'
const EMAIL = 'cliente@example.com'

process.env.DEEPSEEK_API_KEY = 'test-deepseek-key'
process.env.FOOLISH_CHAT_ESCALATION_URL = ESCALATION_URL
process.env.FOOLISH_STOREFRONT_WH_SECRET = SECRET
process.env.FOOLISH_CHAT_BASE_URL = PROVIDER_URL
delete process.env.NANOBOT_WEBHOOK_SECRET

import { POST, __resetKbCacheForTests } from './route'
import { CHAT_SIGNATURE, chatStringsFor, SUPPORT_EMAIL } from '@/lib/chat-i18n'
import { signEscalation } from '@/lib/chat-policy'

const STRINGS = chatStringsFor('it')
const realFetch = globalThis.fetch

interface FetchCall {
  url: string
  init?: RequestInit
  body: string | null
}

let calls: FetchCall[] = []
let fetchMode: 'normal' | 'forbid' = 'normal'
let receiverStatus = 200
let providerStatus = 200
let providerText = 'Il T-Sheet Skin -DBL- e\' disponibile.'
let cmsDocs: unknown[] = []

const CMS_PRODUCTS = [{
  id: 'product-tsheet',
  active: true,
  unlisted: false,
  order: 1,
  name: 'T-Sheet Skin -DBL-',
  slug: 't-sheet-dbl',
  shortDescription: 'Due facce: incarnato e bianco a contrasto.',
  madeToOrder: false,
  productionDays: null,
  shippingDays: 3,
  variants: [
    { sku: 'TS-A5', label: 'A5', price: 92, stockStatus: 'available', limitedQty: null },
  ],
}]

function providerSse(content: string): string {
  return `data: ${JSON.stringify({ choices: [{ delta: { content } }] })}\n\ndata: [DONE]\n\n`
}

function stubFetch(input: RequestInfo | URL, init?: RequestInit): Promise<Response> {
  const url = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url
  calls.push({
    url,
    init,
    body: typeof init?.body === 'string' ? init.body : null,
  })
  if (fetchMode === 'forbid') {
    return Promise.reject(new Error(`fetch inatteso: ${url}`))
  }
  if (url.includes('/api/products')) {
    return Promise.resolve(new Response(JSON.stringify({ docs: cmsDocs }), {
      status: 200,
      headers: { 'content-type': 'application/json' },
    }))
  }
  if (url.startsWith(PROVIDER_URL)) {
    return Promise.resolve(new Response(
      providerStatus === 200 ? providerSse(providerText) : 'provider down',
      { status: providerStatus },
    ))
  }
  if (url === ESCALATION_URL) {
    return Promise.resolve(new Response('receiver', { status: receiverStatus }))
  }
  return Promise.reject(new Error(`fetch inatteso: ${url}`))
}

globalThis.fetch = stubFetch as typeof fetch

beforeEach(() => {
  calls = []
  fetchMode = 'normal'
  receiverStatus = 200
  providerStatus = 200
  providerText = 'Il T-Sheet Skin -DBL- e\' disponibile.'
  cmsDocs = CMS_PRODUCTS
  __resetKbCacheForTests()
})

after(() => {
  globalThis.fetch = realFetch
})

function chatRequest(body: Record<string, unknown>, ip: string): Request {
  return new Request('http://localhost/api/chat', {
    method: 'POST',
    headers: { 'content-type': 'application/json', 'x-forwarded-for': ip },
    body: JSON.stringify(body),
  })
}

async function eventsOf(response: Response): Promise<Record<string, unknown>[]> {
  const text = await response.text()
  return text
    .split('\n\n')
    .map((block) => block.trim())
    .filter((block) => block !== '')
    .map((block) => {
      const line = block.split('\n').find((entry) => entry.startsWith('data:'))
      assert.ok(line, 'blocco SSE senza data:')
      return JSON.parse(line.slice(5).trim()) as Record<string, unknown>
    })
}

test('order senza email: needs_contact, zero fetch', async () => {
  fetchMode = 'forbid'
  const response = await POST(chatRequest({
    session_id: 'session-order-no-email',
    locale: 'it',
    message: 'dov\'e\' il mio ordine?',
  }, '10.0.0.1'))

  const events = await eventsOf(response)
  assert.equal(events.length, 1, 'un solo evento')
  assert.equal(events[0].type, 'needs_contact')
  assert.equal(events[0].intent, 'order')
  assert.equal(events[0].text, STRINGS.needsContact)
  assert.equal(calls.length, 0, 'nessun POST e nessuna chiamata al provider')
})

test('order con email: POST firmato con contact e delivered true', async () => {
  const response = await POST(chatRequest({
    session_id: 'session-order-email',
    locale: 'it',
    message: 'dov\'e\' il mio ordine?',
    contact: { email: EMAIL, name: 'Mario Rossi' },
  }, '10.0.0.2'))

  const events = await eventsOf(response)
  assert.equal(events.length, 1)
  assert.equal(events[0].type, 'escalation')
  assert.equal(events[0].intent, 'order')
  assert.equal(events[0].delivered, true)
  assert.equal(events[0].text, STRINGS.escalationDelivered)
  assert.equal(events[0].mailto, undefined, 'consegnato: nessun ripiego mailto')

  assert.equal(calls.length, 1, 'solo il POST al receiver')
  const call = calls[0]
  assert.equal(call.url, ESCALATION_URL)
  const payload = JSON.parse(call.body ?? '{}') as Record<string, unknown>
  assert.deepEqual(payload.contact, { email: EMAIL, name: 'Mario Rossi' })
  assert.equal(typeof payload.at, 'string')
  assert.ok(!Number.isNaN(Date.parse(payload.at as string)), 'at e\' un ISO valido')

  const headers = new Headers(call.init?.headers)
  const timestamp = Number(headers.get('x-foolish-timestamp'))
  assert.ok(Number.isInteger(timestamp) && timestamp > 0, 'timestamp in secondi')
  assert.equal(
    headers.get('x-foolish-signature'),
    signEscalation(call.body ?? '', SECRET, timestamp),
  )
})

test('receiver 500: escalation delivered false con mailto ben formato', async () => {
  receiverStatus = 500
  const response = await POST(chatRequest({
    session_id: 'session-order-receiver-down',
    locale: 'it',
    message: 'dov\'e\' il mio ordine?',
    contact: { email: EMAIL },
  }, '10.0.0.3'))

  const events = await eventsOf(response)
  assert.equal(events.length, 1)
  assert.equal(events[0].type, 'escalation')
  assert.equal(events[0].delivered, false)
  assert.equal(events[0].text, STRINGS.escalation)
  assert.equal(events[0].mailtoTruncated, false)

  const mailto = events[0].mailto
  assert.equal(typeof mailto, 'string')
  const href = mailto as string
  assert.ok(href.startsWith(`mailto:${SUPPORT_EMAIL}?subject=`), 'prefisso mailto')
  assert.ok(href.length <= 2000, 'href entro il limite')
  const params = new URLSearchParams(new URL(href).search)
  assert.equal(params.get('subject'), '[chat sito] order - it')
  const body = params.get('body') ?? ''
  assert.ok(body.includes('cliente:'), 'il corpo contiene il turno del cliente')
  assert.ok(!/<[^>]+>/.test(body), 'nessun HTML nel corpo')
})

test('email invalida: needs_contact, zero fetch', async () => {
  fetchMode = 'forbid'
  const invalidEmails = [
    'cliente.example.com',
    'cliente esempio@example.com',
    `${'a'.repeat(300 - '@example.com'.length)}@example.com`,
  ]
  for (const [index, email] of invalidEmails.entries()) {
    const response = await POST(chatRequest({
      session_id: `session-invalid-email-${index}`,
      locale: 'it',
      message: 'dov\'e\' il mio ordine?',
      contact: { email },
    }, `10.0.0.${10 + index}`))
    const events = await eventsOf(response)
    assert.equal(events.length, 1, email)
    assert.equal(events[0].type, 'needs_contact', email)
    assert.equal(events[0].intent, 'order', email)
  }
  assert.equal(calls.length, 0, 'nessun POST e nessuna chiamata al provider')
})

test('domanda di catalogo senza email: delta normale, nessun needs_contact', async () => {
  const response = await POST(chatRequest({
    session_id: 'session-catalog-question',
    locale: 'it',
    message: 'quanto costa T-Sheet DBL?',
  }, '10.0.0.4'))

  const events = await eventsOf(response)
  assert.deepEqual(events.map((event) => event.type), ['delta', 'done'])
  assert.ok(!events.some((event) => event.type === 'needs_contact'))
  const delta = events[0].text as string
  assert.ok(delta.includes(providerText), 'il delta contiene la risposta del provider')
  assert.ok(delta.endsWith(CHAT_SIGNATURE), 'la firma canonica chiude la risposta')

  assert.equal(calls.some((call) => call.url.includes('/api/products')), true, 'CMS letto')
  assert.equal(calls.some((call) => call.url.startsWith(PROVIDER_URL)), true, 'provider letto')
  assert.equal(calls.some((call) => call.url === ESCALATION_URL), false, 'nessun caso aperto')
})

test('escalate true su messaggio senza intento: POST con intent other', async () => {
  const response = await POST(chatRequest({
    session_id: 'session-escalate-other',
    locale: 'it',
    message: 'ciao',
    contact: { email: EMAIL },
    escalate: true,
  }, '10.0.0.5'))

  const events = await eventsOf(response)
  assert.equal(events.length, 1)
  assert.equal(events[0].type, 'escalation')
  assert.equal(events[0].intent, 'other')
  assert.equal(events[0].delivered, true)

  assert.equal(calls.length, 1, 'solo il POST al receiver')
  const payload = JSON.parse(calls[0].body ?? '{}') as Record<string, unknown>
  assert.equal(payload.intent, 'other')
  assert.deepEqual(payload.contact, { email: EMAIL, name: null })
})

test('guardia senza email: needs_contact con intent other, nessun POST', async () => {
  providerText = 'Costa 999,00€.'
  const response = await POST(chatRequest({
    session_id: 'session-guard-no-email',
    locale: 'it',
    message: 'quanto costa T-Sheet DBL?',
  }, '10.0.0.6'))

  const events = await eventsOf(response)
  assert.equal(events.length, 1)
  assert.equal(events[0].type, 'needs_contact')
  assert.equal(events[0].intent, 'other')
  assert.equal(events[0].text, STRINGS.needsContact)
  assert.equal(calls.some((call) => call.url === ESCALATION_URL), false, 'nessun caso aperto')
})

test('guardia con email: POST con contact e mailto se il receiver fallisce', async () => {
  providerText = 'Costa 999,00€.'
  receiverStatus = 500
  const response = await POST(chatRequest({
    session_id: 'session-guard-email',
    locale: 'it',
    message: 'quanto costa T-Sheet DBL?',
    contact: { email: EMAIL },
  }, '10.0.0.7'))

  const events = await eventsOf(response)
  assert.equal(events.length, 1)
  assert.equal(events[0].type, 'escalation')
  assert.equal(events[0].intent, 'other')
  assert.equal(events[0].delivered, false)
  assert.equal(typeof events[0].mailto, 'string')

  const escalation = calls.find((call) => call.url === ESCALATION_URL)
  assert.ok(escalation, 'POST al receiver presente')
  const payload = JSON.parse(escalation.body ?? '{}') as Record<string, unknown>
  assert.deepEqual(payload.contact, { email: EMAIL, name: null })
  assert.equal(payload.intent, 'other')
})
