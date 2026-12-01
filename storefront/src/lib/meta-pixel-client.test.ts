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
  cancelMetaQueueFlush,
  clearMetaQueue,
  flushMetaQueue,
  flushMetaQueueWhenReady,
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
    cancelMetaQueueFlush()
    clearMetaQueue()
    setMetaTrackingEnabled(true)
    globalWithWindow.window = previous
  }
}

async function withFakeWindowAsync(body: () => Promise<void>): Promise<void> {
  const previous = globalWithWindow.window
  globalWithWindow.window = {}
  setMetaTrackingEnabled(true)
  try {
    await body()
  } finally {
    cancelMetaQueueFlush()
    clearMetaQueue()
    setMetaTrackingEnabled(true)
    globalWithWindow.window = previous
  }
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms))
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

/**
 * Il caso che la prima versione sbagliava: `onReady` di next/script con
 * `dangerouslySetInnerHTML` scatta PRIMA che lo script inline sia inserito nel
 * documento, quindi in quel momento `window.fbq` non esiste. Un flush singolo
 * in `onReady` lascia la coda piena per sempre. Qui si riproduce quella
 * sequenza: flush a pixel assente, pixel che diventa pronto dopo, coda che si
 * svuota da sola senza nessun altro intervento.
 */
test('la coda si svuota da sola quando il pixel diventa pronto dopo onReady', async () => {
  await withFakeWindowAsync(async () => {
    const sent: unknown[][] = []

    assert.equal(trackMetaEvent('Purchase', { value: 3 }, 'purchase_W'), true)
    // Annulla il retry automatico per misurare quello esplicito sotto.
    cancelMetaQueueFlush()
    flushMetaQueueWhenReady({ attempts: 50, delayMs: 5 })
    assert.equal(pendingMetaEvents(), 1, 'in onReady non c\'e\' ancora nulla da consegnare')

    await sleep(12)
    globalWithWindow.window!.fbq = (...args: unknown[]) => { sent.push(args) }
    await sleep(80)

    assert.equal(pendingMetaEvents(), 0, 'la coda deve svuotarsi da sola')
    assert.equal(sent.length, 1)
    assert.deepEqual(sent[0], ['track', 'Purchase', { value: 3 }, { eventID: 'purchase_W' }])
  })
})

test('a interruttore spento il flush non consegna e non svuota la coda', () => {
  withFakeWindow(() => {
    assert.equal(trackMetaEvent('Purchase', { value: 9 }, 'purchase_Q'), true)
    assert.equal(pendingMetaEvents(), 1)

    const sent: unknown[][] = []
    globalWithWindow.window!.fbq = (...args: unknown[]) => { sent.push(args) }
    setMetaTrackingEnabled(false)
    // La revoca ha gia' svuotato la coda: qui si verifica che un flush
    // successivo non possa comunque inviare nulla.
    assert.equal(pendingMetaEvents(), 0)
    maybeQueueWithoutFlush()
    assert.equal(pendingMetaEvents(), 1)
    assert.equal(flushMetaQueue(), 0)
    assert.equal(sent.length, 0)
    assert.equal(pendingMetaEvents(), 1)
  })
})

/** Accoda un evento senza innescare il retry automatico. */
function maybeQueueWithoutFlush(): void {
  globalWithWindow.window!.__foolishMetaQueue = [{ eventName: 'Purchase', eventId: 'purchase_R' }]
}
