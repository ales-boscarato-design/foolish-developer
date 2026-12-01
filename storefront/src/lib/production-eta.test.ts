/**
 * Promessa di produzione: calendario, snapshot, resa a schermo.
 *
 * Casi che contano per il cliente:
 * - la data promessa salta sabato, domenica e le festivita' italiane (nessuna
 *   data che cade in un giorno in cui il laboratorio non consegna);
 * - lo snapshot si congela solo con una stima completa, e resta quello che era
 *   anche quando il contatore cambia dopo il pagamento;
 * - una risposta inattesa della rotta non diventa una data.
 */
import assert from 'node:assert/strict'
import test from 'node:test'
import {
  PRODUCTION_ETA_SNAPSHOT_VERSION,
  buildProductionEtaSnapshot,
  buildProductionEtaView,
  formatPromisedDate,
  parseProductionEtaResponse,
  type ProductionEtaViewInput,
} from './production-eta'
import {
  addWorkingDays,
  easterMondayDayKey,
  isItalianWorkingDay,
} from './production-queue'
import type { ProductionQueueReadResult } from './production-queue-service'

function readResult(overrides: Record<string, unknown> = {}): ProductionQueueReadResult {
  return {
    state: 'ok',
    dayKey: '2026-11-20',
    computedAt: '2026-11-20T09:00:00.000Z',
    batchSize: 20,
    loads: { a4: 21 },
    extraDaysByFormat: { a4: 1 },
    extraDays: 1,
    requestedPiecesByFormat: { a4: 1 },
    requested: [{ sku: 'DBL-A4', format: 'a4', quantity: 1, extraDays: 1 }],
    unknownSkus: [],
    unknownPieces: 0,
    excludedOrders: [],
    catalogState: 'ok',
    ordersWindowHours: 96,
    ordersRead: 2,
    lines: [
      {
        sku: 'DBL-A4',
        format: 'a4',
        quantity: 1,
        productionDays: 2,
        extraDays: 1,
        days: 3,
      },
    ],
    totalDays: 3,
    promisedProductionDate: '2026-11-25',
    productionDaysAssumedZero: [],
    ...overrides,
  } as ProductionQueueReadResult
}

// ── Calendario ───────────────────────────────────────────────────────────────

test('calendario: sabato e domenica non sono giorni lavorativi', () => {
  // 21/11/2026 e' un sabato, 22/11 una domenica.
  assert.equal(isItalianWorkingDay('2026-11-21'), false)
  assert.equal(isItalianWorkingDay('2026-11-22'), false)
  assert.equal(isItalianWorkingDay('2026-11-20'), true)
})

test('calendario: le festivita\' italiane e il Lunedi\' dell\'Angelo non lo sono', () => {
  assert.equal(isItalianWorkingDay('2026-12-25'), false)
  assert.equal(isItalianWorkingDay('2026-01-01'), false)
  assert.equal(isItalianWorkingDay('2026-04-06'), false) // Lunedi' dell'Angelo 2026
  assert.equal(easterMondayDayKey(2026), '2026-04-06')
  assert.equal(easterMondayDayKey(2027), '2027-03-29')
})

test('calendario: 0 giorni resta la giornata di produzione, gia\' lavorativa', () => {
  // Venerdi' 20/11 + 0 = venerdi' stesso.
  assert.equal(addWorkingDays('2026-11-20', 0), '2026-11-20')
})

test('calendario: i giorni si contano solo sui giorni lavorativi', () => {
  // Venerdi' + 1 = lunedi'; + 3 = mercoledi'.
  assert.equal(addWorkingDays('2026-11-20', 1), '2026-11-23')
  assert.equal(addWorkingDays('2026-11-20', 3), '2026-11-25')
  // Una giornata di partenza festiva slitta al primo giorno lavorativo.
  assert.equal(addWorkingDays('2026-12-25', 0), '2026-12-28')
  // Ponte di Natale: 24/12 + 1 = lunedi' 28 (25 e 26 festivi, 27 domenica),
  // +2 = martedi' 29.
  assert.equal(addWorkingDays('2026-12-24', 1), '2026-12-28')
  assert.equal(addWorkingDays('2026-12-24', 2), '2026-12-29')
})

test('calendario: un numero di giorni non valido e\' un errore, non una data', () => {
  assert.throws(() => addWorkingDays('2026-11-20', -1))
  assert.throws(() => addWorkingDays('2026-11-20', 1.5))
  assert.throws(() => addWorkingDays('20/11/2026', 1))
})

// ── Snapshot ────────────────────────────────────────────────────────────────

test('snapshot: stima completa -> giorni, data promessa e righe', () => {
  const snapshot = buildProductionEtaSnapshot({ estimate: readResult() })
  assert.equal(snapshot.version, PRODUCTION_ETA_SNAPSHOT_VERSION)
  assert.equal(snapshot.state, 'frozen')
  assert.equal(snapshot.days, 3)
  assert.equal(snapshot.promisedDate, '2026-11-25')
  assert.equal(snapshot.dayKey, '2026-11-20')
  assert.equal(snapshot.batchSize, 20)
  assert.deepEqual(snapshot.lines, [
    { sku: 'DBL-A4', format: 'a4', quantity: 1, productionDays: 2, extraDays: 1, days: 3 },
  ])
  assert.equal(snapshot.computedAt, '2026-11-20T09:00:00.000Z')
  assert.equal(snapshot.reason, null)
})

test('snapshot: senza stima non si congela nessun numero', () => {
  const snapshot = buildProductionEtaSnapshot({ estimate: null })
  assert.equal(snapshot.state, 'unavailable')
  assert.equal(snapshot.days, null)
  assert.equal(snapshot.promisedDate, null)
  assert.equal(snapshot.reason, 'estimate_missing')
})

test('snapshot: CMS giu\' -> unavailable con il motivo, non extraDays 0', () => {
  const snapshot = buildProductionEtaSnapshot({
    estimate: { state: 'unavailable', reason: 'cms_unavailable', detail: 'orders_http_500' },
  })
  assert.equal(snapshot.state, 'unavailable')
  assert.equal(snapshot.days, null)
  assert.equal(snapshot.reason, 'estimate_cms_unavailable')
  assert.equal(snapshot.catalogState, 'unknown')
})

test('snapshot: catalogo giu\' -> nessuna promessa, i tempi base non sono verificati', () => {
  const snapshot = buildProductionEtaSnapshot({
    estimate: readResult({ catalogState: 'unavailable' }),
  })
  assert.equal(snapshot.state, 'unavailable')
  assert.equal(snapshot.days, null)
  assert.equal(snapshot.reason, 'catalog_unavailable')
  assert.equal(snapshot.catalogState, 'unavailable')
  // L'extra della coda resta registrato: e' un dato letto, non una promessa.
  assert.equal(snapshot.extraDays, 1)
})

test('snapshot: productionDays mancante vale 0, e l\'assunzione resta scritta', () => {
  const snapshot = buildProductionEtaSnapshot({
    estimate: readResult({
      lines: [{ sku: 'DBL-A4', format: 'a4', quantity: 1, productionDays: null, extraDays: 1, days: 1 }],
      totalDays: 1,
      promisedProductionDate: '2026-11-23',
      productionDaysAssumedZero: ['DBL-A4'],
    }),
  })
  assert.equal(snapshot.state, 'frozen')
  assert.equal(snapshot.days, 1)
  assert.deepEqual(snapshot.productionDaysAssumedZero, ['DBL-A4'])
})

test('snapshot: dopo il pagamento un contatore diverso non riscrive la promessa', () => {
  // Il caso della card: la coda cambia, ma la promessa fatta al cliente resta.
  const atPayment = buildProductionEtaSnapshot({ estimate: readResult() })
  const laterRecalculation = buildProductionEtaSnapshot({
    estimate: readResult({
      lines: [{ sku: 'DBL-A4', format: 'a4', quantity: 1, productionDays: 2, extraDays: 3, days: 5 }],
      totalDays: 5,
      promisedProductionDate: '2026-11-27',
      loads: { a4: 80 },
      extraDays: 3,
    }),
  })

  assert.equal(laterRecalculation.days, 5)
  // Lo snapshot salvato e' un altro oggetto e non e' cambiato.
  assert.equal(atPayment.days, 3)
  assert.equal(atPayment.promisedDate, '2026-11-25')
})

// ── Vista ───────────────────────────────────────────────────────────────────

function viewInput(overrides: Partial<ProductionEtaViewInput & { state: 'ok' }> = {}): ProductionEtaViewInput {
  return {
    state: 'ok',
    catalogState: 'ok',
    totalDays: 3,
    promisedProductionDate: '2026-11-25',
    productionDaysAssumedZero: [],
    ...overrides,
  } as ProductionEtaViewInput
}

test('vista: stima completa -> giorni e data', () => {
  const view = buildProductionEtaView({ estimate: viewInput() })
  assert.deepEqual(view, { kind: 'estimate', days: 3, promisedDate: '2026-11-25' })
})

test('vista: stima non disponibile -> tempo base e nessuna data', () => {
  const view = buildProductionEtaView({
    estimate: { state: 'unavailable', reason: 'cms_unavailable' },
    baseProductionDays: 2,
  })
  assert.deepEqual(view, { kind: 'fallback', baseDays: 2, reason: 'cms_unavailable' })
})

test('vista: catalogo non letto -> ripiego anche se la coda e\' stata letta', () => {
  const view = buildProductionEtaView({
    estimate: viewInput({ catalogState: 'unavailable' }),
    baseProductionDays: 2,
  })
  assert.equal(view.kind, 'fallback')
})

test('vista: nessuna risposta e nessun tempo base -> ripiego senza numero', () => {
  const view = buildProductionEtaView({ estimate: null })
  assert.deepEqual(view, { kind: 'fallback', baseDays: null, reason: 'estimate_missing' })
})

test('vista: il carrello non inventa un tempo base che non conosce', () => {
  const view = buildProductionEtaView({ estimate: { state: 'unavailable', reason: 'incomplete_orders' } })
  assert.deepEqual(view, { kind: 'fallback', baseDays: null, reason: 'incomplete_orders' })
})

// ── Risposta della rotta ────────────────────────────────────────────────────

test('rotta: una risposta valida viene letta', () => {
  assert.deepEqual(parseProductionEtaResponse({
    state: 'ok',
    catalogState: 'ok',
    totalDays: 3,
    promisedProductionDate: '2026-11-25',
    productionDaysAssumedZero: [],
  }), viewInput())
})

test('rotta: `unavailable` passa il motivo', () => {
  assert.deepEqual(
    parseProductionEtaResponse({ state: 'unavailable', reason: 'cms_unavailable', detail: 'x' }),
    { state: 'unavailable', reason: 'cms_unavailable' },
  )
})

test('rotta: un corpo inatteso non diventa una stima', () => {
  assert.equal(parseProductionEtaResponse(null), null)
  assert.equal(parseProductionEtaResponse({ state: 'ok' }), null)
  assert.equal(parseProductionEtaResponse({
    state: 'ok', catalogState: 'ok', totalDays: '3', promisedProductionDate: '2026-11-25',
    productionDaysAssumedZero: [],
  }), null)
  assert.equal(parseProductionEtaResponse({
    state: 'ok', catalogState: 'ok', totalDays: 3, promisedProductionDate: '25/11/2026',
    productionDaysAssumedZero: [],
  }), null)
  assert.equal(parseProductionEtaResponse({
    state: 'ok', catalogState: 'ok', totalDays: 3, promisedProductionDate: '2026-11-25',
  }), null)
})

test('rotta: la data promessa si formatta come giorno di calendario', () => {
  assert.equal(formatPromisedDate('it', '2026-11-25'), '25 novembre 2026')
  // Un fuso negativo non deve spostare la data al giorno prima.
  assert.equal(formatPromisedDate('en-GB', '2026-11-25'), '25 November 2026')
})
