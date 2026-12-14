import assert from 'node:assert/strict'
import test from 'node:test'
import { getPromoBarPhase, isChristmasDeliveryWindow, isPromoBarActive, nextPromoBarBoundary, promoBarCopy } from './promo-bar'

test('Christmas notice phases use the exact Europe/Rome cutoffs', () => {
  assert.equal(getPromoBarPhase(new Date('2026-12-10T22:59:59.999Z')), null)
  assert.equal(getPromoBarPhase(new Date('2026-12-10T23:00:00Z')), 'before-cutoff')
  assert.equal(getPromoBarPhase(new Date('2026-12-12T22:59:59.999Z')), 'before-cutoff')
  assert.equal(getPromoBarPhase(new Date('2026-12-12T23:00:00Z')), 'after-cutoff')
  assert.equal(getPromoBarPhase(new Date('2027-01-02T22:59:59.999Z')), 'after-cutoff')
  assert.equal(getPromoBarPhase(new Date('2027-01-02T23:00:00Z')), 'ended')
  assert.equal(getPromoBarPhase(new Date(Number.NaN)), null)
  assert.equal(isPromoBarActive(new Date('2026-12-10T22:59:59.999Z')), false)
  assert.equal(isPromoBarActive(new Date('2026-12-11T00:00:00+01:00')), true)
  assert.equal(isPromoBarActive(new Date('2027-01-03T00:00:00+01:00')), false)
  assert.equal(isChristmasDeliveryWindow(new Date('2026-12-13T00:00:00+01:00')), true)
  assert.equal(isChristmasDeliveryWindow(new Date('2027-01-03T00:00:00+01:00')), false)
  assert.equal(nextPromoBarBoundary(new Date('2026-12-10T00:00:00+01:00')), Date.parse('2026-12-11T00:00:00+01:00'))
  assert.equal(nextPromoBarBoundary(new Date('2027-01-03T00:00:00+01:00')), null)
})

test('the approved copy is exact in all five mounted locales', () => {
  assert.deepEqual(promoBarCopy, {
    it: ['Ordini di Natale: ordina entro il 12 dicembre incluso e controlla la data di consegna nel carrello.', 'Gli ordini effettuati dal 13 dicembre saranno consegnati dopo il 2 gennaio 2027.'],
    en: ['Christmas orders: order by 12 December (inclusive) and check your delivery date at checkout.', 'Orders placed from 13 December will be delivered after 2 January 2027.'],
    de: ['Weihnachtsbestellungen: Bestelle bis einschließlich 12. Dezember und prüfe deinen Liefertermin im Warenkorb.', 'Bestellungen ab dem 13. Dezember werden nach dem 2. Januar 2027 zugestellt.'],
    fr: ['Commandes de Noël : commandez au plus tard le 12 décembre et vérifiez la date de livraison dans votre panier.', 'Les commandes passées à partir du 13 décembre seront livrées après le 2 janvier 2027.'],
    es: ['Pedidos de Navidad: haz tu pedido hasta el 12 de diciembre inclusive y consulta la fecha de entrega en el carrito.', 'Los pedidos realizados a partir del 13 de diciembre se entregarán después del 2 de enero de 2027.'],
  })
})
