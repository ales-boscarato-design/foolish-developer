const PROMO_START = Date.parse('2026-12-11T00:00:00+01:00')
const CHRISTMAS_CUTOFF = Date.parse('2026-12-13T00:00:00+01:00')
const PROMO_END = Date.parse('2027-01-03T00:00:00+01:00')

type PromoBarPhase = 'before-cutoff' | 'after-cutoff' | 'ended' | null

export function nextPromoBarBoundary(now: Date): number | null {
  const time = now.getTime()
  return [PROMO_START, CHRISTMAS_CUTOFF, PROMO_END].find((boundary) => boundary > time) ?? null
}

export function getPromoBarPhase(now: Date): PromoBarPhase {
  const time = now.getTime()
  if (!Number.isFinite(time) || time < PROMO_START) return null
  if (time >= PROMO_END) return 'ended'
  return time >= CHRISTMAS_CUTOFF ? 'after-cutoff' : 'before-cutoff'
}

export function isPromoBarActive(now: Date): boolean {
  const phase = getPromoBarPhase(now)
  return phase === 'before-cutoff' || phase === 'after-cutoff'
}

export function isChristmasDeliveryWindow(now: Date): boolean {
  const time = now.getTime()
  return Number.isFinite(time) && time >= CHRISTMAS_CUTOFF && time < PROMO_END
}

export const promoBarCopy = {
  it: [
    'Ordini di Natale: ordina entro il 12 dicembre incluso e controlla la data di consegna nel carrello.',
    'Gli ordini effettuati dal 13 dicembre saranno consegnati dopo il 2 gennaio 2027.',
  ],
  en: [
    'Christmas orders: order by 12 December (inclusive) and check your delivery date at checkout.',
    'Orders placed from 13 December will be delivered after 2 January 2027.',
  ],
  de: [
    'Weihnachtsbestellungen: Bestelle bis einschließlich 12. Dezember und prüfe deinen Liefertermin im Warenkorb.',
    'Bestellungen ab dem 13. Dezember werden nach dem 2. Januar 2027 zugestellt.',
  ],
  fr: [
    'Commandes de Noël : commandez au plus tard le 12 décembre et vérifiez la date de livraison dans votre panier.',
    'Les commandes passées à partir du 13 décembre seront livrées après le 2 janvier 2027.',
  ],
  es: [
    'Pedidos de Navidad: haz tu pedido hasta el 12 de diciembre inclusive y consulta la fecha de entrega en el carrito.',
    'Los pedidos realizados a partir del 13 de diciembre se entregarán después del 2 de enero de 2027.',
  ],
} as const
