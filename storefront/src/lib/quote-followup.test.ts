/**
 * Secondo passaggio della quota extra-UE: le regole, e il cablaggio che le usa.
 *
 * Perche' esiste: la scelta DAP/DDP c'era nel codice ma non compariva in
 * produzione, perche' la quota a freddo (4,5-6,5 s misurati il 02/12/2026)
 * arriva dopo il timeout di 1,5 s che protegge il primo totale. La correzione
 * ha due meta': la rotta non mette piu' in cache il ripiego e fa aspettare al
 * secondo passaggio la quotazione gia' in corso; il carrello chiede la quota una
 * sola seconda volta e mostra le due modalita' solo quando arrivano davvero.
 *
 * I test qui sono offline (niente rete): provano le decisioni pure e pinnano il
 * cablaggio nella pagina e nella rotta, che non sono importabili in un test di
 * node (client component con next-intl; route con NextRequest). Un test che
 * passasse anche col cablaggio vecchio non proteggerebbe niente, quindi i pin
 * ancorano le righe che emettono il comportamento.
 */

import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import { test } from 'node:test'

import { purchasableModes } from './import-mode'
import {
  planQuoteFollowUp,
  readQuoteResponse,
  QUOTE_FOLLOWUP_CAP_MS,
  QUOTE_FOLLOWUP_DELAY_MS,
} from './quote-followup'

const PAGE = path.join('src', 'app', '[locale]', 'checkout', 'page.tsx')
const ROUTE = path.join('src', 'app', 'api', 'spedizione', 'quote', 'route.ts')

function read(relative: string): string {
  return fs.readFileSync(path.join(process.cwd(), relative), 'utf8')
}

/** Risposta della rotta quando la quota e' arrivata, con le due modalita'. */
function liveResponseWithModes() {
  return {
    country: 'CH',
    costCents: 2102,
    source: 'live_quote',
    verified: true,
    minimumChargeApplied: false,
    modes: [
      { mode: 'dap', available: true, price_cents: 2102, carrier: 'Fedex', reason: null },
      { mode: 'ddp', available: true, price_cents: 4729, carrier: 'UPS', reason: null },
    ],
    quoteToken: 'token-dap',
    quoteTokens: { dap: 'token-dap', ddp: 'token-ddp' },
  }
}

/** Risposta della rotta quando la quota a freddo non e' arrivata in tempo. */
function fallbackResponse() {
  return {
    country: 'CH',
    costCents: 5224,
    source: 'price_table',
    verified: false,
    minimumChargeApplied: false,
    modes: null,
    quoteToken: 'token-ddp',
    quoteTokens: { ddp: 'token-ddp' },
  }
}

// --------------------------------------------------------------------------- //
// readQuoteResponse: cosa si puo' mostrare
// --------------------------------------------------------------------------- //

test('la quota viva porta le due modalita\', con i prezzi in centesimi interi', () => {
  const view = readQuoteResponse(liveResponseWithModes())
  assert.ok(view)
  assert.equal(view.costCents, 2102)
  assert.equal(view.verified, true)
  assert.ok(view.modes)
  const modes = purchasableModes(view.modes)
  assert.deepEqual(modes.map((block) => block.mode), ['dap', 'ddp'])
  assert.deepEqual(modes.map((block) => block.priceCents), [2102, 4729])
  // Ognuno con il gettone della PROPRIA modalita'.
  assert.equal(view.tokens.dap, 'token-dap')
  assert.equal(view.tokens.ddp, 'token-ddp')
})

test('il ripiego non porta modalita\': la scelta non si mostra (una sola opzione)', () => {
  const view = readQuoteResponse(fallbackResponse())
  assert.ok(view)
  assert.equal(view.costCents, 5224)
  assert.equal(view.modes, null)
  assert.deepEqual(purchasableModes(view.modes), [])
})

test('modalita\' con un prezzo non intero: nessuna scelta, non un prezzo inventato', () => {
  // Gli stessi blocchi, ma con il prezzo in una forma che il contratto vieta:
  // una stringa, un decimale, zero. `parseQuoteModes` scarta TUTTO, e senza
  // modalita' non si mostra nessuna scelta (meglio una sola opzione che un
  // prezzo dedotto).
  for (const broken of ['2102', 2102.5, 0, -1, null]) {
    const data = liveResponseWithModes()
    ;(data.modes[0] as { price_cents: unknown }).price_cents = broken
    const view = readQuoteResponse(data)
    assert.ok(view, `la quota resta leggibile (${String(broken)})`)
    assert.equal(view.modes, null, `modalita' scartate con price_cents=${String(broken)}`)
    assert.deepEqual(purchasableModes(view.modes), [])
  }
})

test('una modalita\' sola o un doppione non e\' una scelta', () => {
  const single = liveResponseWithModes()
  single.modes = [single.modes[0]!]
  assert.equal(readQuoteResponse(single)?.modes, null)

  const duplicated = liveResponseWithModes()
  duplicated.modes = [duplicated.modes[0]!, duplicated.modes[0]!]
  assert.equal(readQuoteResponse(duplicated)?.modes, null)
})

test('una risposta senza prezzo intero e positivo non si mostra', () => {
  for (const cost of [undefined, '2102', 2102.5, 0, -5, Number.NaN]) {
    const data = { ...fallbackResponse(), costCents: cost }
    assert.equal(readQuoteResponse(data), null, `costCents=${String(cost)}`)
  }
  assert.equal(readQuoteResponse(null), null)
  assert.equal(readQuoteResponse('{}'), null)
})

test('un gettone di forma sbagliata non entra nella scelta', () => {
  const data = liveResponseWithModes()
  ;(data.quoteTokens as Record<string, unknown>).dap = 2102
  const view = readQuoteResponse(data)
  assert.ok(view)
  assert.equal(view.tokens.dap, undefined)
  assert.equal(view.tokens.ddp, 'token-ddp')
})

// --------------------------------------------------------------------------- //
// planQuoteFollowUp: se e quando chiedere di nuovo
// --------------------------------------------------------------------------- //

test('ripiego senza modalita\': un secondo passaggio, dopo ~2,5 s', () => {
  const plan = planQuoteFollowUp({
    attempt: { status: 'quote', modes: false },
    alreadyRetried: false,
    elapsedMs: 2_100,
  })
  assert.deepEqual(plan, { action: 'retry', delayMs: QUOTE_FOLLOWUP_DELAY_MS })
  assert.equal(QUOTE_FOLLOWUP_DELAY_MS, 2_500)
})

test('quota gia\' completa: niente secondo passaggio', () => {
  const plan = planQuoteFollowUp({
    attempt: { status: 'quote', modes: true },
    alreadyRetried: false,
    elapsedMs: 300,
  })
  assert.deepEqual(plan, { action: 'stop', reason: 'modes_present' })
})

test('destinazione che non si vende, o rate limit, o 400: niente secondo passaggio', () => {
  const base = { alreadyRetried: false, elapsedMs: 1_000 }
  assert.deepEqual(
    planQuoteFollowUp({ ...base, attempt: { status: 'blocked', code: 'uk_below_threshold' } }),
    { action: 'stop', reason: 'destination_blocked' },
  )
  assert.deepEqual(
    planQuoteFollowUp({ ...base, attempt: { status: 'rate_limited' } }),
    { action: 'stop', reason: 'rate_limited' },
  )
  assert.deepEqual(
    planQuoteFollowUp({ ...base, attempt: { status: 'rejected' } }),
    { action: 'stop', reason: 'rejected' },
  )
})

test('errore di rete o 5xx: vale un secondo tentativo', () => {
  const plan = planQuoteFollowUp({
    attempt: { status: 'unavailable' },
    alreadyRetried: false,
    elapsedMs: 1_800,
  })
  assert.equal(plan.action, 'retry')
})

test('una sola richiesta di secondo passaggio per indirizzo: mai un polling', () => {
  const plan = planQuoteFollowUp({
    attempt: { status: 'quote', modes: false },
    alreadyRetried: true,
    elapsedMs: 2_100,
  })
  assert.deepEqual(plan, { action: 'stop', reason: 'already_retried' })
})

test('oltre il tetto non si chiede piu\' niente: si resta sulla tabella', () => {
  // Con il tetto di 8 s e il ritardo di 2,5 s, una prima risposta a 6 s
  // lascerebbe meno di un secondo per la risposta: non vale la pena chiedere.
  const tooLate = planQuoteFollowUp({
    attempt: { status: 'quote', modes: false },
    alreadyRetried: false,
    elapsedMs: QUOTE_FOLLOWUP_CAP_MS - QUOTE_FOLLOWUP_DELAY_MS - 500,
  })
  assert.deepEqual(tooLate, { action: 'stop', reason: 'budget_exhausted' })

  // Il tempo del ciclo non e' finito ma e' gia' oltre il tetto (orologio
  // sfasato o primo tentativo lunghissimo): stesso esito, mai un'attesa assurda.
  const past = planQuoteFollowUp({
    attempt: { status: 'unavailable' },
    alreadyRetried: false,
    elapsedMs: 60_000,
  })
  assert.deepEqual(past, { action: 'stop', reason: 'budget_exhausted' })
})

test('il confine del tetto e\' esatto: appena dentro si ritenta, appena fuori no', () => {
  const justInside = planQuoteFollowUp({
    attempt: { status: 'quote', modes: false },
    alreadyRetried: false,
    elapsedMs: QUOTE_FOLLOWUP_CAP_MS - QUOTE_FOLLOWUP_DELAY_MS - 1_000,
  })
  assert.equal(justInside.action, 'retry')

  const justOutside = planQuoteFollowUp({
    attempt: { status: 'quote', modes: false },
    alreadyRetried: false,
    elapsedMs: QUOTE_FOLLOWUP_CAP_MS - QUOTE_FOLLOWUP_DELAY_MS - 999,
  })
  assert.equal(justOutside.action, 'stop')
})

// --------------------------------------------------------------------------- //
// Il ciclo vero: due risposte, una sola seconda richiesta
// --------------------------------------------------------------------------- //

/** Riproduce la catena della pagina: risposta -> vista -> scelta mostrata. */
function decisionAfter(response: unknown, alreadyRetried: boolean, elapsedMs: number) {
  const view = readQuoteResponse(response)
  const plan = planQuoteFollowUp({
    attempt: view === null
      ? { status: 'unavailable' }
      : { status: 'quote', modes: view.modes !== null },
    alreadyRetried,
    elapsedMs,
  })
  const selectableModes = purchasableModes(view?.modes ?? null)
  return { view, plan, selectableModes }
}

test('primo totale sulla tabella, poi le due modalita\': il totale si aggiorna', () => {
  // 1) la quota a freddo non e' arrivata: tabella, una sola opzione, si ritenta
  const first = decisionAfter(fallbackResponse(), false, 2_100)
  assert.equal(first.view?.modes, null)
  assert.equal(first.selectableModes.length, 0)
  assert.equal(first.plan.action, 'retry')

  // 2) il secondo passaggio porta le due modalita': la scelta compare, e il
  // prezzo mostrato e' quello della modalita' scelta (DAP), non la tabella.
  const second = decisionAfter(liveResponseWithModes(), true, 4_600)
  assert.ok(second.view?.modes)
  assert.deepEqual(second.selectableModes.map((block) => block.mode), ['dap', 'ddp'])
  const cartCents = 9_900
  const displayedShipping = second.selectableModes[0]!.priceCents
  assert.equal(displayedShipping, 2_102)
  assert.equal(cartCents + displayedShipping!, 12_002)
  // 3) e non si ritenta una terza volta: con le modalita' a schermo il ciclo
  // e' chiuso (e comunque `alreadyRetried` impedirebbe un secondo ritentativo).
  assert.deepEqual(second.plan, { action: 'stop', reason: 'modes_present' })
  assert.deepEqual(
    planQuoteFollowUp({
      attempt: { status: 'quote', modes: false },
      alreadyRetried: true,
      elapsedMs: 4_600,
    }),
    { action: 'stop', reason: 'already_retried' },
  )
})

test('se le modalita\' non arrivano nemmeno al secondo passaggio, nessuna scelta', () => {
  const second = decisionAfter(fallbackResponse(), true, 4_600)
  assert.equal(second.view?.modes, null)
  assert.equal(second.selectableModes.length, 0)
  assert.deepEqual(second.plan, { action: 'stop', reason: 'already_retried' })
})

// --------------------------------------------------------------------------- //
// Cablaggio: la pagina e la rotta usano queste regole
// --------------------------------------------------------------------------- //

test('la pagina chiede una sola seconda volta, tramite planQuoteFollowUp', () => {
  const source = read(PAGE)

  // Una sola rotta di quota: il secondo passaggio e' la STESSA chiamata.
  const endpoints = source.match(/'\/api\/spedizione\/quote'/g) ?? []
  assert.equal(endpoints.length, 1, 'la pagina deve avere una sola chiamata alla rotta della quota')

  // La decisione passa dal pianificatore, non da un timer scritto a mano.
  assert.ok(
    /planQuoteFollowUp\(\{/.test(source),
    'la pagina deve decidere il secondo passaggio con planQuoteFollowUp',
  )
  assert.ok(
    /alreadyRetried: retried,/.test(source),
    'il secondo passaggio deve sapere se e\' gia\' stato fatto (mai polling)',
  )
  assert.ok(
    /if \(cancelled \|\| plan\.action !== 'retry'\) return/.test(source),
    'il secondo passaggio parte solo se il piano lo autorizza',
  )
  assert.ok(
    /retried = true/.test(source),
    'una sola richiesta di secondo passaggio per indirizzo',
  )
  // La richiesta di secondo passaggio viaggia con il flag che fa aspettare la
  // quotazione gia' in corso alla rotta.
  assert.ok(/^\s+followUp,$/m.test(source), 'il corpo deve portare `followUp`')
  assert.ok(
    /void requestQuote\(true\)/.test(source),
    'il secondo passaggio deve essere la richiesta con followUp=true',
  )
  assert.ok(
    /if \(!followUp\) setQuotedShipping\(null\)/.test(source),
    'un secondo passaggio fallito non deve cancellare il prezzo a schermo',
  )

  // Il tetto del ciclo e' quello del pianificatore e SPEGNE le risposte tarde:
  // il pin prende il blocco intero, non solo la costante (un timer vuoto
  // lascerebbe passare una risposta arrivata dopo il tetto).
  assert.ok(
    /budgetTimer = setTimeout\(\(\) => \{\n\s+cancelled = true\n\s+controller\.abort\(\)\n\s+\}, QUOTE_FOLLOWUP_CAP_MS\)/.test(source),
    'il timer del tetto deve annullare il ciclo (cancelled + abort) a QUOTE_FOLLOWUP_CAP_MS',
  )

  // La risposta si legge con il lettore fail-closed, non con un parse inline.
  assert.ok(
    /const view = readQuoteResponse\(await res\.json\(\)\)/.test(source),
    'la risposta della rotta si legge con readQuoteResponse',
  )
  assert.ok(
    /modes: view\.modes,/.test(source),
    'le modalita\' mostrate sono quelle lette dal contratto',
  )

  // Nessun polling.
  assert.ok(!/setInterval\(/.test(source), 'la pagina non deve fare polling')
})

test('la pagina mostra il prezzo della modalita\' scelta, non la tabella, quando ci sono le modalita\'', () => {
  const source = read(PAGE)
  // Il prezzo della modalita' vince sul ripiego prudenziale: se qualcuno
  // invertise l'ordine, il cliente vedrebbe la tabella mentre il gettone fa
  // incassare il prezzo della modalita'.
  assert.ok(
    /selectedModeQuote\?\.priceCents \?\? extraEuDisplayedPriceCents\(\{/.test(source),
    'il prezzo mostrato deve partire da `selectedModeQuote.priceCents`',
  )
  // La scelta si disegna solo con modalita' acquistabili (o l'etichetta della
  // modalita' unica): `modes:null` non produce due opzioni.
  assert.ok(
    /selectableModes\.length > 1 && selectableModes\.map\(/.test(source),
    'le due opzioni si disegnano solo con due modalita\' acquistabili',
  )
})

test('la rotta non mette in cache il ripiego e fa aspettare il secondo passaggio', () => {
  const source = read(ROUTE)

  // 1) solo la quota viva entra in cache.
  assert.ok(
    /if \(resolution\.source !== 'live_quote'\) return/.test(source),
    'una risoluzione diversa dalla quota viva non deve essere messa in cache',
  )

  // 2) la chiamata al servizio e' condivisa fra primo e secondo passaggio.
  assert.ok(
    /sharedOutcome\(cacheKey, resolutionArgs\)/.test(source),
    'primo e secondo passaggio devono aspettare la STESSA chiamata al servizio',
  )
  assert.ok(
    /followUp \? FOLLOW_UP_WAIT_MS : firstTotalWaitMs\(\)/.test(source),
    'il secondo passaggio aspetta di piu\', il primo totale no',
  )
  assert.ok(
    /const followUp = request\.followUp === true/.test(source),
    'solo un booleano vero dichiara il secondo passaggio',
  )
  // La chiamata al servizio non viene abortita all\'attesa del primo totale.
  assert.ok(
    /timeoutMs: Math\.max\(firstTotalWaitMs\(\), SERVICE_HARD_TIMEOUT_MS\)/.test(source),
    'la chiamata al servizio deve continuare oltre l\'attesa del primo totale',
  )
  // 3) il ripiego si calcola senza rete, dalla stessa catena.
  assert.ok(
    /quoteConfig: \{ url: '', secret: '', enabled: false \}/.test(source),
    'il ripiego prudenziale deve usare la catena in casa, senza chiamare il servizio',
  )
})
