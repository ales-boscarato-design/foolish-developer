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
 * t_53cd34a8): CH dichiara Fedex DAP 21,02 e UPS DDP 47,29. Il prezzo dipende
 * dal CAP come nella realta' (8001 = Zurigo costa piu' di 4058 = Basilea):
 * cosi' un test puo' vedere se la quota di un CAP viene servita per un altro. */
function quoteBodyWithModes(zip = '') {
  const zurich = zip === '8001'
  const dapCents = zurich ? 2200 : 2102
  const ddpCents = zurich ? 4800 : 4729
  return {
    ...quoteBody(),
    modes: [
      {
        mode: 'dap',
        available: true,
        price_cents: dapCents,
        carrier: 'Fedex',
        components: { transport_cents: 1809, insurance_cents: 293 },
        reason: null,
      },
      {
        mode: 'ddp',
        available: true,
        price_cents: ddpCents,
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

let quoteBehaviour: 'ok' | 'down' | 'error' | 'modes' | 'slow_modes' = 'ok'
let cmsBehaviour: 'ok' | 'down' = 'ok'
let quoteCalls = 0

/**
 * Quanto ci mette il servizio di quota a freddo: 4,5-10 s misurati il
 * 02/12/2026 (fattura doganale + tre quotazioni Packlink in parallelo). Nel
 * test 2,5 s bastano: e' piu' del timeout del primo totale (1,5 s) e meno del
 * tetto. Il test che pinna l'attesa del secondo passaggio lo alza a 3,4 s.
 */
let slowQuoteMs = 2_500

/** Il CAP che il negozio manda al servizio, letto dal corpo della richiesta. */
function quoteZip(init?: RequestInit): string {
  if (!init?.body) return ''
  try {
    const parsed = JSON.parse(String(init.body)) as { destination?: { zip?: string } }
    return typeof parsed.destination?.zip === 'string' ? parsed.destination.zip : ''
  } catch {
    return ''
  }
}

const realFetch = globalThis.fetch
globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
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
    const zip = quoteZip(init)
    if (quoteBehaviour === 'down') throw new TypeError('network down')
    if (quoteBehaviour === 'error') return new Response('{}', { status: 503 })
    if (quoteBehaviour === 'slow_modes') {
      // La quota a freddo: la risposta arriva quando il negozio ha gia' smesso
      // di aspettarla (1,5 s). Il servizio continua il lavoro anche se il
      // negozio chiude la connessione (ThreadingHTTPServer, misurato).
      await new Promise((resolve) => setTimeout(resolve, slowQuoteMs))
      return new Response(JSON.stringify(quoteBodyWithModes(zip)), {
        status: 200,
        headers: { 'Content-Type': 'application/json' },
      })
    }
    const body = quoteBehaviour === 'modes' ? quoteBodyWithModes(zip) : quoteBody()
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

test('il ripiego non resta in cache: la chiamata successiva richiede di nuovo la quota', async () => {
  // Il difetto chiuso qui (misurato il 02/12/2026): dopo un timeout a 1,5 s la
  // rotta metteva in cache la TABELLA per 60 s, quindi il secondo passaggio del
  // carrello riceveva ancora `modes:null` anche col servizio ormai caldo.
  const items = [{ sku: 'TS-A4', quantity: 2 }]
  const ip = '203.0.113.41'
  quoteBehaviour = 'down'
  const before = quoteCalls

  const first = await POST(request({ country: 'CH', city: 'Bern', postalCode: '3000', items }, ip))
  const firstBody = await first.json()
  assert.equal(first.status, 200)
  assert.equal(firstBody.modes, null)
  assert.equal(firstBody.source, 'price_table')

  const second = await POST(request({ country: 'CH', city: 'Bern', postalCode: '3000', items }, ip))
  assert.equal(second.status, 200)
  assert.equal(quoteCalls - before, 2, 'il ripiego non deve essere riusato: la quota si richiede')

  // E quando il servizio torna su, la stessa chiave porta la quota viva: il
  // ripiego non e' "appiccicato".
  quoteBehaviour = 'modes'
  const third = await POST(request({ country: 'CH', city: 'Bern', postalCode: '3000', items }, ip))
  const thirdBody = await third.json()
  assert.equal(thirdBody.source, 'live_quote')
  assert.deepEqual(parseQuoteModes(thirdBody)?.map((block) => block.mode), ['dap', 'ddp'])
  quoteBehaviour = 'ok'
})

test('la quota viva resta in cache breve: due richieste, una sola chiamata al servizio', async () => {
  // L'altra meta' della regola: non si butta via la quota viva a ogni giro.
  const items = [{ sku: 'TS-A5', quantity: 3 }]
  const ip = '203.0.113.42'
  quoteBehaviour = 'modes'
  const before = quoteCalls
  const first = await POST(request({ country: 'CH', city: 'Lugano', postalCode: '6900', items }, ip))
  const second = await POST(request({ country: 'CH', city: 'Lugano', postalCode: '6900', items }, ip))
  assert.equal((await first.json()).source, 'live_quote')
  assert.equal((await second.json()).source, 'live_quote')
  assert.equal(quoteCalls - before, 1, 'la quota viva si riusa (cache breve)')
  quoteBehaviour = 'ok'
})

test('quota a freddo: il primo totale non aspetta, il secondo passaggio trova le due modalita\' senza una seconda quotazione', async () => {
  // Il cuore della correzione. Il servizio impiega 2,5 s (misurati 4,5-6,5 s in
  // produzione: qui bastano a superare il timeout di 1,5 s). Il primo passaggio
  // risponde con la tabella entro il timeout; il secondo aspetta la STESSA
  // chiamata al servizio e porta le due modalita'. Nessuna seconda fattura.
  const items = [{ sku: 'T-3D-WMN-BCK', quantity: 4 }]
  const ip = '203.0.113.43'
  quoteBehaviour = 'slow_modes'
  const before = quoteCalls

  const firstStarted = Date.now()
  const first = await POST(request({ country: 'CH', city: 'Zurich', postalCode: '8001', items }, ip))
  const firstMs = Date.now() - firstStarted
  const firstBody = await first.json()
  assert.equal(first.status, 200)
  assert.equal(firstBody.source !== 'live_quote', true)
  assert.equal(firstBody.modes, null)
  assert.ok(firstMs < 2_000, `il primo totale non deve aspettare la quota (${firstMs} ms)`)

  const secondStarted = Date.now()
  const second = await POST(
    request({ country: 'CH', city: 'Zurich', postalCode: '8001', items, followUp: true }, ip),
  )
  const secondMs = Date.now() - secondStarted
  const secondBody = await second.json()
  assert.equal(second.status, 200)
  assert.equal(secondBody.source, 'live_quote')
  const modes = parseQuoteModes(secondBody)
  assert.ok(modes, 'il secondo passaggio deve portare le due modalita\'')
  assert.deepEqual(modes.map((block) => block.mode), ['dap', 'ddp'])
  // Lo stub fa dipendere il prezzo dal CAP (Zurigo 8001): il prezzo che arriva
  // e' quello di QUESTA destinazione, non uno qualunque.
  assert.deepEqual(modes.map((block) => block.priceCents), [2200, 4800])
  assert.ok(secondMs < 5_000, `il secondo passaggio sta dentro il tetto (${secondMs} ms)`)
  assert.equal(quoteCalls - before, 1, 'una sola quotazione: il secondo passaggio aspetta quella in corso')
  quoteBehaviour = 'ok'
})

test('secondo passaggio senza quota: si resta sulla tabella, nessuna modalita\' mostrata', async () => {
  const items = [{ sku: 'TS-A5', quantity: 4 }]
  const ip = '203.0.113.44'
  quoteBehaviour = 'down'
  const before = quoteCalls

  const first = await POST(request({ country: 'CH', city: 'Sion', postalCode: '1950', items }, ip))
  assert.equal((await first.json()).modes, null)
  const second = await POST(
    request({ country: 'CH', city: 'Sion', postalCode: '1950', items, followUp: true }, ip),
  )
  const secondBody = await second.json()
  assert.equal(second.status, 200)
  assert.equal(secondBody.modes, null)
  assert.equal(secondBody.source, 'price_table')
  // Nessuna promessa senza quota: nessuna modalita', e il prezzo e' la tabella.
  assert.equal(quoteCalls - before, 2, 'ogni passaggio che non trova una quotazione la richiede')
  quoteBehaviour = 'ok'
})

test('la quota di un CAP non si serve per un altro CAP', async () => {
  // La quota dipende dalla destinazione: se la chiave di cache (e della
  // chiamata in volo) non portasse CAP e citta', il secondo indirizzo
  // riceverebbe il prezzo del primo — mostrato e firmato come se fosse suo.
  const items = [{ sku: 'T-3D-WMN-BCK', quantity: 3 }]
  const ip = '203.0.113.46'
  quoteBehaviour = 'modes'
  const before = quoteCalls

  const zurich = await POST(request({ country: 'CH', city: 'Zurich', postalCode: '8001', items }, ip))
  const zurichBody = await zurich.json()
  const basel = await POST(request({ country: 'CH', city: 'Basel', postalCode: '4058', items }, ip))
  const baselBody = await basel.json()

  assert.equal(quoteCalls - before, 2, 'due destinazioni diverse = due quotazioni')
  assert.equal(zurichBody.costCents, 2200, 'il prezzo del CAP 8001')
  assert.equal(baselBody.costCents, 2102, 'il prezzo del CAP 4058, non quello di 8001')
  quoteBehaviour = 'ok'
})

test('il secondo passaggio aspetta la quota oltre il timeout del primo totale', async () => {
  // Con il servizio che risponde a 3,4 s: il primo passaggio molla a 1,5 s, il
  // secondo (che parte subito dopo) deve aspettare ~1,9 s per ricevere la
  // quota. Se l'attesa del secondo passaggio scendesse al timeout del primo,
  // il test diventerebbe rosso: e' il pin di FOLLOW_UP_WAIT_MS.
  const items = [{ sku: 'TS-A5', quantity: 6 }]
  const ip = '203.0.113.47'
  slowQuoteMs = 3_400
  quoteBehaviour = 'slow_modes'
  const before = quoteCalls

  const first = await POST(request({ country: 'CH', city: 'Bern', postalCode: '3011', items }, ip))
  assert.equal((await first.json()).modes, null)

  const second = await POST(
    request({ country: 'CH', city: 'Bern', postalCode: '3011', items, followUp: true }, ip),
  )
  const secondBody = await second.json()
  assert.equal(secondBody.source, 'live_quote')
  assert.deepEqual(parseQuoteModes(secondBody)?.map((block) => block.mode), ['dap', 'ddp'])
  assert.equal(quoteCalls - before, 1, 'la stessa quotazione, non una seconda')

  slowQuoteMs = 2_500
  quoteBehaviour = 'ok'
})
