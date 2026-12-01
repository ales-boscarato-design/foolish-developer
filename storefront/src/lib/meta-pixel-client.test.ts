/**
 * Test dello snippet del pixel browser.
 *
 * L'id del pixel finisce dentro un tag `<script>`: qui si verifica che un
 * valore che non sia solo cifre non produca NESSUNO snippet. E' l'unico punto
 * in cui un valore d'ambiente potrebbe diventare codice eseguito.
 */

import assert from 'node:assert/strict'
import { test } from 'node:test'

import {
  META_PIXEL_SCRIPT_ID,
  clearMetaQueue,
  flushMetaQueue,
  isMetaPixelReady,
  isValidPixelId,
  metaPixelInitScript,
  pendingMetaEvents,
  setMetaTrackingEnabled,
  trackMetaEvent,
} from './meta-pixel-client'

test('un pixel id valido produce lo snippet ufficiale con PageView', () => {
  const script = metaPixelInitScript('1197188622445284')
  assert.ok(script.includes("fbq('init', '1197188622445284')"))
  assert.ok(script.includes("fbq('track', 'PageView')"))
  assert.ok(script.includes('https://connect.facebook.net/en_US/fbevents.js'))
})

test('un pixel id non valido non produce codice', () => {
  for (const bad of [null, undefined, '', 'abc', "119718862244528';alert(1)//", '12345', '1197188622445284\nfbq("track","Lead")']) {
    assert.equal(metaPixelInitScript(bad as string | null | undefined), '', `id non valido accettato: ${String(bad)}`)
  }
})

test('isValidPixelId accetta solo cifre in un intervallo plausibile', () => {
  assert.equal(isValidPixelId('1197188622445284'), true)
  assert.equal(isValidPixelId(' 1197188622445284 '), true)
  assert.equal(isValidPixelId('12345'), false)
  assert.equal(isValidPixelId('1197188622445284x'), false)
})

test('senza browser non si manda niente e non si lancia', () => {
  assert.equal(isMetaPixelReady(), false)
  assert.equal(trackMetaEvent('Purchase', { value: 10 }, 'purchase_TEST'), false)
})

test('l\'id dello script e\' stabile: il componente lo usa per il dedupe di React', () => {
  assert.equal(META_PIXEL_SCRIPT_ID, 'foolish-meta-pixel')
})

/* -------------------------------------------------------------------------- */
/* Coda degli eventi e revoca del consenso                                    */
/* -------------------------------------------------------------------------- */

interface FakeWindow {
  fbq?: ((...args: unknown[]) => void) & { queue?: unknown[] }
  __foolishMetaQueue?: unknown[]
}

const globalWithWindow = globalThis as unknown as { window?: FakeWindow }

function withFakeWindow<T>(body: () => T): T {
  const previous = globalWithWindow.window
  globalWithWindow.window = {}
  setMetaTrackingEnabled(true)
  try {
    return body()
  } finally {
    clearMetaQueue()
    setMetaTrackingEnabled(true)
    globalWithWindow.window = previous
  }
}

/**
 * La conferma d'ordine puo' girare prima che `fbevents.js` sia stato eseguito
 * (lo snippet e' `afterInteractive`). Senza coda l'evento sparirebbe in
 * silenzio: e' il caso che questo test blocca.
 */
test('un evento che arriva prima del pixel viene accodato e consegnato dopo', () => {
  withFakeWindow(() => {
    assert.equal(trackMetaEvent('Purchase', { value: 10 }, 'purchase_X'), true)
    assert.equal(pendingMetaEvents(), 1)

    const sent: unknown[][] = []
    const fbq = (...args: unknown[]) => { sent.push(args) }
    globalWithWindow.window!.fbq = fbq

    assert.equal(flushMetaQueue(), 1)
    assert.equal(pendingMetaEvents(), 0)
    assert.deepEqual(sent[0], ['track', 'Purchase', { value: 10 }, { eventID: 'purchase_X' }])
  })
})

test('senza consenso (interruttore spento) nessun evento viene accodato o inviato', () => {
  withFakeWindow(() => {
    const sent: unknown[][] = []
    globalWithWindow.window!.fbq = (...args: unknown[]) => { sent.push(args) }

    setMetaTrackingEnabled(false)
    assert.equal(trackMetaEvent('Purchase', { value: 10 }, 'purchase_Y'), false)
    assert.equal(pendingMetaEvents(), 0)
    assert.equal(sent.length, 0)
  })
})

test('spegnere l\'interruttore svuota la coda: niente resta in attesa di partire', () => {
  withFakeWindow(() => {
    assert.equal(trackMetaEvent('Purchase', { value: 7 }, 'purchase_Z'), true)
    assert.equal(pendingMetaEvents(), 1)

    setMetaTrackingEnabled(false)
    assert.equal(pendingMetaEvents(), 0)
  })
})
