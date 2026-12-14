'use client'

import { useEffect } from 'react'
import { track } from '@/lib/analytics'
import {
  CONSENT_COOKIE_NAME,
  hasMarketingConsent,
  readCookieValue,
} from '@/lib/meta-consent'
import { buildBrowserPurchaseData, purchaseEventId } from '@/lib/meta-events'
import { trackMetaEvent } from '@/lib/meta-pixel-client'

interface OrderCompletedTrackerProps {
  orderRef: string | null
  total: number
  itemCount: number
  /**
   * Pezzi totali (somma delle quantita'). `num_items` deve coincidere con
   * quello che manda la Conversions API: se il browser dicesse «2 righe» e il
   * server «5 pezzi», lo stesso evento deduplicato avrebbe due contenuti
   * diversi a seconda di chi arriva prima.
   */
  itemQuantity: number
}

/**
 * Eventi di acquisto lato browser. L'`eventID` e' lo stesso che manda la
 * Conversions API dal webhook (`purchase_<order_ref>`): se i due id divergono
 * Meta conta l'acquisto due volte e il ROAS della campagna diventa finto.
 *
 * Il consenso si ricontrolla qui e non si eredita dal fatto che il pixel sia
 * stato caricato prima: se il visitatore revoca il consenso in questa stessa
 * sessione, `window.fbq` resta definito (fbevents.js e' gia' in pagina) ma gli
 * eventi non devono piu' partire.
 */
export function OrderCompletedTracker({ orderRef, total, itemCount, itemQuantity }: OrderCompletedTrackerProps) {
  useEffect(() => {
    track('order_completed', {
      ...(orderRef ? { order_ref: orderRef } : {}),
      total,
      items: itemCount,
    })

    if (!orderRef) return
    const consented = hasMarketingConsent(readCookieValue(document.cookie, CONSENT_COOKIE_NAME))
    if (!consented) return

    trackMetaEvent(
      'Purchase',
      buildBrowserPurchaseData({
        totalEuros: total,
        orderRef,
        itemQuantity,
      }),
      purchaseEventId(orderRef),
    )
  }, []) // eslint-disable-line react-hooks/exhaustive-deps

  return null
}
