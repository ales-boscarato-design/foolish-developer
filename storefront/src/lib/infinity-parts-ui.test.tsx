import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import test from 'node:test'
import { renderToStaticMarkup } from 'react-dom/server'
import { NextIntlClientProvider } from 'next-intl'
import { infinityParts } from './infinity-kit'
import { infinityPartsFixture } from './infinity-kit.fixture'
import { InfinityParts } from '@/app/[locale]/infinity/InfinityParts'

const messages = JSON.parse(readFileSync(new URL('../../messages/it.json', import.meta.url), 'utf8'))

/** Il componente è client: le etichette arrivano da `infinity.*`, non da stringhe nel file. */
const render = (product: typeof infinityPartsFixture) =>
  renderToStaticMarkup(
    <NextIntlClientProvider locale="it" messages={messages}>
      <InfinityParts product={product} parts={infinityParts(product)} locale="it" />
    </NextIntlClientProvider>,
  )

/**
 * La riga di listino non è una vetrina: ogni pezzo deve avere il suo pulsante d'acquisto,
 * il prezzo letto dal catalogo e la finitura attiva scritta in chiaro.
 */
test('pelle e ricambi hanno il percorso al carrello, con la finitura in chiaro', () => {
  const product = structuredClone(infinityPartsFixture)
  const html = render(product)

  for (const label of ['Pelle Infinity con base', 'Base di ricambio', 'Lato Ogiva con fissaggi', 'Angolo Ogiva']) {
    assert.match(html, new RegExp(label.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')), label)
  }
  assert.match(html, /Finitura selezionata: <strong>Nero opaco<\/strong>/)
  assert.match(html, /14,50€/)
  assert.match(html, /4,00€/)
  assert.equal((html.match(/Aggiungi al carrello/g) ?? []).length, 4)
  // Prima dell'idratazione i pulsanti restano disabilitati: nessun acquisto senza JS.
  assert.equal((html.match(/disabled/g) ?? []).length >= 4, true)
})

test('un pezzo senza una delle tre finiture non compare nel listino', () => {
  const product = structuredClone(infinityPartsFixture)
  product.variants = product.variants.filter(variant => variant.sku !== 'INF-ANGOLO-OGIVA-LEG')
  const html = render(product)
  assert.doesNotMatch(html, /Angolo Ogiva/)
  assert.match(html, /Base di ricambio/)
})
