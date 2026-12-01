'use client'

import Script from 'next/script'
import { useSyncExternalStore } from 'react'

import { CONSENT_CHANGED_EVENT, CONSENT_COOKIE_NAME, hasMarketingConsent, readCookieValue } from '@/lib/meta-consent'
import { META_PIXEL_SCRIPT_ID, metaPixelInitScript } from '@/lib/meta-pixel-client'

/** Il consenso e' un cookie: stato esterno, letto senza ricopiarlo in un effetto. */
function readConsentRaw(): string {
  return readCookieValue(document.cookie, CONSENT_COOKIE_NAME) ?? ''
}

function subscribeConsent(onChange: () => void): () => void {
  window.addEventListener(CONSENT_CHANGED_EVENT, onChange)
  return () => window.removeEventListener(CONSENT_CHANGED_EVENT, onChange)
}

function noConsentYet(): string {
  return ''
}

/**
 * Pixel Meta del browser. Il componente NON decide quando caricare: aspetta che
 * il visitatore abbia accettato i cookie di marketing. Senza consenso non viene
 * emesso nemmeno il tag `<script>`, quindi `connect.facebook.net` non e' mai
 * contattato (e la CSP non ha modo di lasciarlo passare per errore).
 *
 * Il consenso si rilegge dall'evento `foolish:consent-changed`, cosi' chi
 * accetta dal banner mentre e' gia' sulla pagina vede il pixel partire subito,
 * senza ricaricare.
 */
export function MetaPixel({ pixelId }: { pixelId?: string | null }) {
  const consent = useSyncExternalStore(subscribeConsent, readConsentRaw, noConsentYet)

  const script = metaPixelInitScript(pixelId)
  if (!hasMarketingConsent(consent) || script === '') return null

  return <Script id={META_PIXEL_SCRIPT_ID} strategy="afterInteractive" dangerouslySetInnerHTML={{ __html: script }} />
}
