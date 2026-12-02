/**
 * Due modalita' doganali per l'extra-UE: contratto, prezzi, gettoni, soglia UK.
 *
 * Perche' questi test esistono. La scelta DAP/DDP decide CHI paga dazi e IVA
 * all'importazione. Il costo dell'errore e' asimmetrico e misurato: una pratica
 * DDP creata per un ordine DAP ci fa pagare i dazi al posto del cliente (ordine
 * 31, Basilea: 47,72 EUR di costo contro 14,99 incassati). Quindi:
 *
 *   - il prezzo addebitato e' il `price_cents` della modalita' scelta, in
 *     centesimi interi, mai ricalcolato;
 *   - una modalita' non disponibile non porta un prezzo e non si seleziona;
 *   - senza una scelta, quando ce n'e' piu' di una, NON si indovina;
 *   - il gettone del prezzo vale per la modalita' che l'ha congelato;
 *   - il Regno Unito sotto £135 non si vende, in nessuna modalita'.
 */

import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import test from 'node:test'
import {
  checkSessionImportMode,
  checkUkImportRule,
  decideImportMode,
  parseImportMode,
  parseQuoteModes,
  purchasableModes,
  UK_VAT_THRESHOLD_GBP_CENTS,
  type ImportModeQuote,
} from './import-mode'
import {
  cartFingerprint,
  resolveExtraEuShipping,
  resolveExtraEuShippingOutcome,
  signQuoteToken,
  verifyQuoteToken,
} from './landed-cost'
import { buildExtraEuShippingMetadata } from './checkout-session'

const FIXTURES = join(process.cwd(), 'src', 'lib', '__fixtures__', 'import-modes')

/**
 * Le fixture sono RIGHE REALI del contratto del servizio (card t_53cd34a8):
 * CH con entrambe le modalita' (Fedex DAP 2102, UPS DDP 4729) e US con il solo
 * DAP (Poste 5354, DDP non quotabile). Nessun importo e' inventato qui: vengono
 * dalle quotazioni registrate dal servizio.
 */
function fixture(name: string): unknown {
  return JSON.parse(readFileSync(join(FIXTURES, `${name}.json`), 'utf8'))
}

function jsonResponse(body: unknown): Response {
  return new Response(JSON.stringify(body), { status: 200, headers: { 'content-type': 'application/json' } })
}

const QUOTE_CONFIG = { url: 'http://quote.invalid/landed-cost/v1/quote', secret: 'synthetic', enabled: true }

async function resolveWith(body: unknown, args: Partial<Parameters<typeof resolveExtraEuShippingOutcome>[0]> = {}) {
  return resolveExtraEuShippingOutcome({
    countryCode: 'CH',
    goodsCents: 9900,
    items: [{ sku: 'TFC-SYNTH-1', quantity: 1 }],
    quoteConfig: QUOTE_CONFIG,
    fetchImpl: async () => jsonResponse(body),
    ...args,
  })
}

// --------------------------------------------------------------------------
// Contratto `modes`
// --------------------------------------------------------------------------

test('modes: la risposta reale CH porta due modalita\' con prezzi interi', () => {
  const modes = parseQuoteModes(fixture('ch-both'))
  assert.ok(modes, 'la fixture CH deve essere leggibile')
  assert.deepEqual(modes.map((block) => block.mode), ['dap', 'ddp'])
  const dap = modes.find((block) => block.mode === 'dap')!
  const ddp = modes.find((block) => block.mode === 'ddp')!
  assert.equal(dap.available, true)
  assert.equal(dap.priceCents, 2102)
  assert.equal(dap.carrier, 'Fedex')
  assert.equal(ddp.available, true)
  assert.equal(ddp.priceCents, 4729)
  assert.equal(ddp.carrier, 'UPS')
  assert.equal(dap.reason, null)
})

test('modes: la risposta reale US dichiara il DDP non disponibile, senza prezzo', () => {
  const modes = parseQuoteModes(fixture('us-dap-only'))
  assert.ok(modes)
  const ddp = modes.find((block) => block.mode === 'ddp')!
  assert.equal(ddp.available, false)
  assert.equal(ddp.priceCents, null)
  assert.equal(ddp.reason, 'quote_incomplete')
  assert.deepEqual(purchasableModes(modes).map((block) => block.mode), ['dap'])
})

test('modes: un servizio che non le espone non inventa una scelta (`null`)', () => {
  assert.equal(parseQuoteModes({ status: 'ok', services: [] }), null)
  assert.equal(parseQuoteModes(null), null)
  assert.equal(parseQuoteModes({ modes: [] }), null)
})

test('modes: le forme che il contratto vieta vengono scartate per intero', () => {
  const dap = { mode: 'dap', available: true, price_cents: 2102, carrier: 'Fedex', components: {}, reason: null }
  const ddp = { mode: 'ddp', available: true, price_cents: 4729, carrier: 'UPS', components: {}, reason: null }

  // Una modalita' sola non e' il contratto.
  assert.equal(parseQuoteModes({ modes: [dap] }), null)
  // Doppione della stessa modalita'.
  assert.equal(parseQuoteModes({ modes: [dap, { ...dap }] }), null)
  // Non disponibile CON un prezzo: il contratto lo vieta.
  assert.equal(parseQuoteModes({ modes: [dap, { ...ddp, available: false, reason: 'quote_incomplete' }] }), null)
  // Disponibile SENZA prezzo o senza corriere.
  assert.equal(parseQuoteModes({ modes: [dap, { ...ddp, price_cents: null }] }), null)
  assert.equal(parseQuoteModes({ modes: [dap, { ...ddp, carrier: '' }] }), null)
  // Prezzo non intero (float) o negativo.
  assert.equal(parseQuoteModes({ modes: [dap, { ...ddp, price_cents: 47.29 }] }), null)
  assert.equal(parseQuoteModes({ modes: [dap, { ...ddp, price_cents: -1 }] }), null)
  // Disponibile con una ragione: incoerente.
  assert.equal(parseQuoteModes({ modes: [dap, { ...ddp, reason: 'quote_incomplete' }] }), null)
  // Non disponibile senza ragione.
  assert.equal(parseQuoteModes({ modes: [dap, { mode: 'ddp', available: false, price_cents: null, reason: null }] }), null)
})

test('decideImportMode: nessun default quando c\'e\' una scelta da fare', () => {
  const modes = parseQuoteModes(fixture('ch-both'))!
  assert.deepEqual(decideImportMode(undefined, modes), { status: 'required' })
  assert.deepEqual(decideImportMode('', modes), { status: 'required' })
  assert.equal(decideImportMode('DAP', modes).status, 'unknown')
  assert.equal(decideImportMode('dap,dap', modes).status, 'unknown')
  assert.equal(decideImportMode(42, modes).status, 'unknown')

  const dap = decideImportMode('dap', modes)
  assert.equal(dap.status, 'ok')
  assert.equal(dap.status === 'ok' && dap.mode, 'dap')
  assert.equal(dap.status === 'ok' && dap.autoSelected, false)

  // Una sola modalita' acquistabile: non c'e' alternativa, e il prezzo esiste
  // solo per quella. E' l'unica selezione automatica ammessa.
  const us = parseQuoteModes(fixture('us-dap-only'))!
  const auto = decideImportMode(undefined, us)
  assert.equal(auto.status, 'ok')
  assert.equal(auto.status === 'ok' && auto.mode, 'dap')
  assert.equal(auto.status === 'ok' && auto.autoSelected, true)
  // ... ma chiedere il DDP non e' lecito.
  const requestedDdp = decideImportMode('ddp', us)
  assert.equal(requestedDdp.status, 'unavailable')
})

test('decideImportMode: nessuna delle due quotabile non si vende', () => {
  const modes: ImportModeQuote[] = [
    { mode: 'dap', available: false, priceCents: null, carrier: null, reason: 'missing_profile' },
    { mode: 'ddp', available: false, priceCents: null, carrier: null, reason: 'carrier_without_ddp' },
  ]
  assert.equal(decideImportMode('dap', modes).status, 'none_available')
  assert.equal(decideImportMode(undefined, modes).status, 'none_available')
})

// --------------------------------------------------------------------------
// Prezzo addebitato
// --------------------------------------------------------------------------

test('DAP scelto: si addebita il price_cents del DAP, in centesimi interi', async () => {
  const outcome = await resolveWith(fixture('ch-both'), { importMode: 'dap' })
  assert.equal(outcome.status, 'ok')
  if (outcome.status !== 'ok') return
  assert.equal(outcome.resolution.mode, 'dap')
  assert.equal(outcome.resolution.costCents, 2102)
  assert.equal(outcome.resolution.basisCostCents, 2102)
  // Le modalita' misurate non si maggiorano e non si portano al pavimento: il
  // pavimento di 48,00 renderebbe il DAP piu' caro del DDP (47,29).
  assert.equal(outcome.resolution.marginCents, 0)
  assert.equal(outcome.resolution.minimumChargeApplied, false)
  assert.equal(outcome.resolution.source, 'live_quote')
  assert.equal(outcome.resolution.verified, true)
})

test('DDP scelto: si addebita il price_cents del DDP', async () => {
  const outcome = await resolveWith(fixture('ch-both'), { importMode: 'ddp' })
  assert.equal(outcome.status, 'ok')
  if (outcome.status !== 'ok') return
  assert.equal(outcome.resolution.mode, 'ddp')
  assert.equal(outcome.resolution.costCents, 4729)
})

test('due modalita\' disponibili e nessuna scelta: il server chiede, non indovina', async () => {
  const outcome = await resolveWith(fixture('ch-both'))
  assert.equal(outcome.status, 'import_mode_required')
})

test('modalita\' chiesta ma non quotabile: rifiuto tipizzato, nessun prezzo ripiegato', async () => {
  const outcome = await resolveWith(fixture('us-dap-only'), { countryCode: 'US', importMode: 'ddp' })
  assert.equal(outcome.status, 'import_mode_unavailable')
})

test('una sola modalita\' quotabile: si addebita quella, senza chiedere', async () => {
  const outcome = await resolveWith(fixture('us-dap-only'), { countryCode: 'US' })
  assert.equal(outcome.status, 'ok')
  if (outcome.status !== 'ok') return
  assert.equal(outcome.resolution.mode, 'dap')
  assert.equal(outcome.resolution.costCents, 5354)
})

test('nessuna modalita\' quotabile: non si spedisce «come prima»', async () => {
  const outcome = await resolveWith({
    status: 'ok',
    modes: [
      { mode: 'dap', available: false, price_cents: null, carrier: null, components: null, reason: 'missing_profile' },
      { mode: 'ddp', available: false, price_cents: null, carrier: null, components: null, reason: 'carrier_without_ddp' },
    ],
  })
  assert.equal(outcome.status, 'import_mode_none_available')
})

test('una modalita\' sconosciuta non diventa una modalita\' valida', async () => {
  const outcome = await resolveWith(fixture('ch-both'), { importMode: 'ddu' })
  assert.equal(outcome.status, 'import_mode_unknown')
})

// --------------------------------------------------------------------------
// Anteprima di sola visualizzazione (rotta del carrello)
// --------------------------------------------------------------------------

test('anteprima: due modalita\' e nessuna scelta, il carrello riceve il prezzo della prima', async () => {
  // La rotta della quota deve MOSTRARE le due opzioni prima che il cliente
  // scelga: senza questo percorso il carrello non le vedrebbe mai (409).
  const outcome = await resolveWith(fixture('ch-both'), { allowUnselectedModePreview: true })
  assert.equal(outcome.status, 'ok')
  if (outcome.status !== 'ok') return
  assert.equal(outcome.resolution.mode, 'dap')
  assert.equal(outcome.resolution.modeChosen, false)
  assert.equal(outcome.resolution.costCents, 2102)
  assert.deepEqual(purchasableModes(outcome.resolution.modes).map((block) => block.mode), ['dap', 'ddp'])
})

test('anteprima: il wrapper di compatibilita\' del checkout non la produce mai', async () => {
  // `resolveExtraEuShipping` risponde a «c'e' un prezzo?»: un'anteprima non e'
  // un prezzo da incassare, quindi resta `null` anche se il flag e' passato.
  const resolution = await resolveExtraEuShipping({
    countryCode: 'CH',
    goodsCents: 9900,
    items: [{ sku: 'TFC-SYNTH-1', quantity: 1 }],
    quoteConfig: QUOTE_CONFIG,
    fetchImpl: async () => jsonResponse(fixture('ch-both')),
    allowUnselectedModePreview: true,
  })
  assert.equal(resolution, null)
})

test('un\'anteprima non produce i metadata dell\'ordine (mai una pratica senza scelta)', async () => {
  const preview = await resolveWith(fixture('ch-both'), { allowUnselectedModePreview: true })
  assert.equal(preview.status, 'ok')
  if (preview.status !== 'ok') return
  assert.throws(
    () => buildExtraEuShippingMetadata(preview.resolution),
    /scelta del cliente/,
    'un\'anteprima non deve poter scrivere import_mode',
  )

  // Con una scelta vera, il metadata c'e' ed e' quello scelto.
  const chosen = await resolveWith(fixture('ch-both'), { importMode: 'dap' })
  assert.equal(chosen.status, 'ok')
  if (chosen.status !== 'ok') return
  assert.equal(chosen.resolution.modeChosen, true)
  assert.equal(buildExtraEuShippingMetadata(chosen.resolution).import_mode, 'dap')
})

// --------------------------------------------------------------------------
// Gettone del prezzo: legato alla modalita'
// --------------------------------------------------------------------------

test('il gettone DDP non alza il prezzo di un ordine DAP', async () => {
  process.env.SHIPPING_QUOTE_TOKEN_SECRET = 'synthetic-quote-token-secret'
  try {
    const items = [{ sku: 'TFC-SYNTH-1', quantity: 1 }]
    const fingerprint = cartFingerprint(items, 'CH')
    const ddpToken = signQuoteToken({ countryCode: 'CH', fingerprint, costCents: 4729, mode: 'ddp' })
    assert.ok(ddpToken)
    // Il gettone di un'altra modalita' non verifica per il DAP.
    assert.equal(verifyQuoteToken(ddpToken, { countryCode: 'CH', fingerprint, mode: 'dap' }), null)

    const outcome = await resolveWith(fixture('ch-both'), {
      importMode: 'dap',
      items,
      quoteToken: ddpToken,
    })
    assert.equal(outcome.status, 'ok')
    if (outcome.status !== 'ok') return
    assert.equal(outcome.resolution.costCents, 2102, 'il gettone DDP ha alzato il prezzo DAP')
  } finally {
    delete process.env.SHIPPING_QUOTE_TOKEN_SECRET
  }
})

test('il gettone della stessa modalita\' resta un pavimento, mai uno sconto', async () => {
  process.env.SHIPPING_QUOTE_TOKEN_SECRET = 'synthetic-quote-token-secret'
  try {
    const items = [{ sku: 'TFC-SYNTH-1', quantity: 1 }]
    const fingerprint = cartFingerprint(items, 'CH')
    // Il cliente ha visto 23,00: la quota adesso dice 21,02? Si addebita quello
    // che ha visto (23,00) — il gettone non abbassa.
    const token = signQuoteToken({ countryCode: 'CH', fingerprint, costCents: 2300, mode: 'dap' })
    const outcome = await resolveWith(fixture('ch-both'), { importMode: 'dap', items, quoteToken: token })
    assert.equal(outcome.status, 'ok')
    if (outcome.status !== 'ok') return
    assert.equal(outcome.resolution.costCents, 2300)
  } finally {
    delete process.env.SHIPPING_QUOTE_TOKEN_SECRET
  }
})

test('un gettone senza modalita\' non vale per un prezzo con modalita\'', () => {
  process.env.SHIPPING_QUOTE_TOKEN_SECRET = 'synthetic-quote-token-secret'
  try {
    const fingerprint = cartFingerprint([{ sku: 'TFC-SYNTH-1', quantity: 1 }], 'CH')
    const legacyToken = signQuoteToken({ countryCode: 'CH', fingerprint, costCents: 5000 })
    assert.equal(verifyQuoteToken(legacyToken, { countryCode: 'CH', fingerprint, mode: 'dap' }), null)
    assert.equal(verifyQuoteToken(legacyToken, { countryCode: 'CH', fingerprint }), 5000)
  } finally {
    delete process.env.SHIPPING_QUOTE_TOKEN_SECRET
  }
})

// --------------------------------------------------------------------------
// Servizio senza `modes`: una sola opzione, che e' DDP
// --------------------------------------------------------------------------

test('servizio senza modes: resta una sola opzione, e il prezzo che la descrive e\' DDP', async () => {
  // Il prezzo prudenziale nasce da una base SDOGANATA (tabella/profilo con
  // dazi, IVA e fee DDP): la pratica che gli corrisponde e' DDP. Etichettarlo
  // DAP significherebbe incassare i dazi e chiederli di nuovo al cliente.
  const outcome = await resolveExtraEuShippingOutcome({
    countryCode: 'CH',
    goodsCents: 9900,
    items: [{ sku: 'TFC-SYNTH-1', quantity: 1 }],
    quoteConfig: { url: '', secret: '', enabled: false },
  })
  assert.equal(outcome.status, 'ok')
  if (outcome.status !== 'ok') return
  assert.equal(outcome.resolution.mode, 'ddp')
  assert.equal(outcome.resolution.modes, null)
  assert.ok(outcome.resolution.costCents > 0)
})

test('il wrapper di compatibilita\' restituisce la stessa risoluzione', async () => {
  const resolution = await resolveExtraEuShipping({
    countryCode: 'CH',
    goodsCents: 9900,
    items: [{ sku: 'TFC-SYNTH-1', quantity: 1 }],
    quoteConfig: QUOTE_CONFIG,
    fetchImpl: async () => jsonResponse(fixture('ch-both')),
    importMode: 'ddp',
  })
  assert.ok(resolution)
  assert.equal(resolution.costCents, 4729)
  assert.equal(resolution.mode, 'ddp')
})

// --------------------------------------------------------------------------
// Soglia fiscale britannica
// --------------------------------------------------------------------------

test('UK: sotto £135 di merce si rifiuta, in entrambe le modalita\'', () => {
  // 100,00 EUR al cambio dichiarato 0,8588 = 85,88 GBP: sotto la soglia.
  assert.deepEqual(
    checkUkImportRule({ countryCode: 'GB', goodsCents: 10_000, gbpPerEur: 0.8588 }),
    { status: 'refused', code: 'uk_below_threshold', goodsGbpCents: 8588 },
  )
  // Il confine: £135 esatti sono ancora sotto (la regola e' «non supera £135»).
  assert.equal(
    checkUkImportRule({ countryCode: 'GB', goodsCents: 13_500 / 0.8588, gbpPerEur: 0.8588 }).status,
    'refused',
  )
})

test('UK: sopra £135 di merce si vende', () => {
  // 200,00 EUR = 171,76 GBP.
  assert.deepEqual(
    checkUkImportRule({ countryCode: 'GB', goodsCents: 20_000, gbpPerEur: 0.8588 }),
    { status: 'ok', goodsGbpCents: 17_176 },
  )
})

test('UK e cambio non dichiarato: non si vende (mai un tasso a memoria)', () => {
  for (const rate of [null, Number.NaN, 0, -1, 11]) {
    assert.deepEqual(
      checkUkImportRule({ countryCode: 'GB', goodsCents: 20_000, gbpPerEur: rate as number | null }),
      { status: 'refused', code: 'uk_rate_unavailable' },
    )
  }
  assert.equal(UK_VAT_THRESHOLD_GBP_CENTS, 13_500)
})

test('la soglia UK vale solo per il Regno Unito', () => {
  assert.equal(checkUkImportRule({ countryCode: 'CH', goodsCents: 100, gbpPerEur: null }).status, 'not_uk')
  assert.equal(checkUkImportRule({ countryCode: 'IT', goodsCents: 100, gbpPerEur: 0.8588 }).status, 'not_uk')
})

// --------------------------------------------------------------------------
// `import_mode` su sessione e ordine
// --------------------------------------------------------------------------

test('import_mode: solo dap o ddp, e un valore assente non si interpreta', () => {
  assert.equal(parseImportMode('dap'), 'dap')
  assert.equal(parseImportMode('ddp'), 'ddp')
  for (const value of [undefined, null, '', 'DAP', 'dap,ddp', 'Dap', 1, true, {}]) {
    assert.equal(parseImportMode(value), null)
  }
})

test('webhook: una sessione extra-UE senza import_mode non crea un ordine', () => {
  // Sessione extra-UE (il negozio ha scritto la sorgente del prezzo) senza la
  // modalita': fail-closed, la sessione resta da riconciliare.
  assert.deepEqual(
    checkSessionImportMode({ shipping_source: 'live_quote' }),
    { status: 'missing' },
  )
  assert.deepEqual(
    checkSessionImportMode({ shipping_source: 'profile', import_mode: '' }),
    { status: 'missing' },
  )
  assert.deepEqual(
    checkSessionImportMode({ shipping_source: 'price_table', import_mode: 'DAP' }),
    { status: 'invalid', value: 'DAP' },
  )
  assert.deepEqual(
    checkSessionImportMode({ shipping_source: 'live_quote', import_mode: 'dap' }),
    { status: 'ok', mode: 'dap' },
  )
  // IT/UE: nessuna modalita' doganale da dichiarare.
  assert.deepEqual(checkSessionImportMode({ shipping_source: 'carrier_flat' }), { status: 'not_required' })
  assert.deepEqual(checkSessionImportMode({}), { status: 'not_required' })
  assert.deepEqual(checkSessionImportMode(null), { status: 'not_required' })
})
