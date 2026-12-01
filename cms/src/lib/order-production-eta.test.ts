/**
 * Immutabilita' dello snapshot della promessa di produzione.
 *
 * Il caso che conta: dopo il pagamento la coda cambia (nuovi ordini, rimborsi,
 * ricalcoli) e qualcuno prova a scrivere sull'ordine uno snapshot nuovo. La
 * promessa fatta al cliente non si sposta.
 */

import assert from 'node:assert/strict'
import test from 'node:test'
import {
  PRODUCTION_ETA_SNAPSHOT_FIELD,
  freezeProductionEtaSnapshot,
  isFrozenProductionEtaSnapshot,
} from './order-production-eta'

const FROZEN = {
  version: 1,
  state: 'frozen',
  days: 3,
  promisedDate: '2026-11-25',
  dayKey: '2026-11-20',
  batchSize: 20,
  extraDays: 1,
  computedAt: '2026-11-20T10:00:00.000Z',
  catalogState: 'ok',
  lines: [{ sku: 'DBL-A4', format: 'a4', quantity: 2, productionDays: 2, extraDays: 1, days: 3 }],
  reason: null,
}

test('snapshot: solo un oggetto con `state` e\' una promessa congelata', () => {
  assert.equal(isFrozenProductionEtaSnapshot(FROZEN), true)
  assert.equal(isFrozenProductionEtaSnapshot({ state: 'unavailable', days: null }), true)
  assert.equal(isFrozenProductionEtaSnapshot(null), false)
  assert.equal(isFrozenProductionEtaSnapshot({}), false)
  assert.equal(isFrozenProductionEtaSnapshot([]), false)
  assert.equal(isFrozenProductionEtaSnapshot({ days: 3 }), false)
  assert.equal(isFrozenProductionEtaSnapshot('frozen'), false)
})

test('snapshot: un valore nuovo non riscrive quello gia\' salvato', () => {
  const rewritten = { ...FROZEN, days: 9, promisedDate: '2026-12-24', extraDays: 7 }
  const data = freezeProductionEtaSnapshot(
    { orderNumber: 'FOOLISH-1', productionEtaSnapshot: rewritten },
    { orderNumber: 'FOOLISH-1', productionEtaSnapshot: FROZEN },
  )

  assert.deepEqual(data.productionEtaSnapshot, FROZEN)
  assert.equal(data.orderNumber, 'FOOLISH-1')
})

test('snapshot: un update che non lo contiene non lo cancella', () => {
  const data = freezeProductionEtaSnapshot(
    { orderNumber: 'FOOLISH-1', pipelineState: 'shipped' } as Record<string, unknown>,
    { orderNumber: 'FOOLISH-1', productionEtaSnapshot: FROZEN },
  )

  assert.deepEqual(data.productionEtaSnapshot, FROZEN)
  assert.equal(data.pipelineState, 'shipped')
})

test('snapshot: la rimozione esplicita (null) viene annullata', () => {
  const data = freezeProductionEtaSnapshot(
    { orderNumber: 'FOOLISH-1', productionEtaSnapshot: null },
    { orderNumber: 'FOOLISH-1', productionEtaSnapshot: FROZEN },
  )

  assert.deepEqual(data.productionEtaSnapshot, FROZEN)
})

test('snapshot: la prima scrittura e\' permessa (ordine nato senza promessa)', () => {
  // Ordine creato mentre il CMS era giu': nessuno snapshot. Un backfill
  // esplicito resta possibile; da li' in poi e' congelato.
  const first = freezeProductionEtaSnapshot(
    { orderNumber: 'FOOLISH-2', productionEtaSnapshot: FROZEN } as Record<string, unknown>,
    { orderNumber: 'FOOLISH-2', productionEtaSnapshot: null },
  )
  assert.deepEqual(first.productionEtaSnapshot, FROZEN)

  const second = freezeProductionEtaSnapshot(
    { orderNumber: 'FOOLISH-2', productionEtaSnapshot: { ...FROZEN, days: 1 } },
    { orderNumber: 'FOOLISH-2', productionEtaSnapshot: FROZEN },
  )
  assert.equal((second.productionEtaSnapshot as { days: number }).days, 3)
})

test('snapshot: un campo json vuoto non blocca la prima scrittura', () => {
  const data = freezeProductionEtaSnapshot(
    { productionEtaSnapshot: FROZEN },
    { productionEtaSnapshot: {} },
  )
  assert.deepEqual(data.productionEtaSnapshot, FROZEN)
})

test('snapshot: il nome del campo e\' quello della collection', () => {
  assert.equal(PRODUCTION_ETA_SNAPSHOT_FIELD, 'productionEtaSnapshot')
})
