/**
 * Test dello snippet del pixel browser.
 *
 * L'id del pixel finisce dentro un tag `<script>`: qui si verifica che un
 * valore che non sia solo cifre non produca NESSUNO snippet. E' l'unico punto
 * in cui un valore d'ambiente potrebbe diventare codice eseguito.
 */

import assert from 'node:assert/strict'
import { test } from 'node:test'

import { META_PIXEL_SCRIPT_ID, isValidPixelId, isMetaPixelReady, metaPixelInitScript, trackMetaEvent } from './meta-pixel-client'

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
