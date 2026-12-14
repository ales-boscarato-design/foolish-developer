'use client'

import Script from 'next/script'
import { useEffect, useSyncExternalStore } from 'react'

import { CONSENT_CHANGED_EVENT, CONSENT_COOKIE_NAME, hasMarketingConsent, readCookieValue } from '@/lib/meta-consent'
import {
  META_PIXEL_SCRIPT_ID,
  flushMetaQueueWhenReady,
  metaPixelInitScript,
  setMetaTrackingEnabled,
} from '@/lib/meta-pixel-client'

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
 * Pixel Meta del browser. Senza consenso marketing non viene emesso nemmeno il
 * tag `<script>`, quindi `connect.facebook.net` non e' mai contattato.
 *
 * Il componente resta montato anche senza consenso (e senza pixel id) per un
 * motivo preciso: deve poter **spegnere** gli eventi quando il visitatore
 * revoca il consenso. `fbevents.js`, una volta eseguito, resta in pagina e non
 * si puo' scaricare; senza questo interruttore la revoca fermerebbe il pixel
 * solo al reload successivo.
 *
 * `onReady` NON basta a svuotare la coda: con `dangerouslySetInnerHTML` next
 * chiama `onReady` prima di inserire lo script nel documento, quindi dentro
 * quel callback `window.fbq` non esiste ancora. Per questo si usa
 * `flushMetaQueueWhenReady`, che riprova finche' il pixel compare.
 */
export function MetaPixel({ pixelId }: { pixelId?: string | null }) {
  const consent = useSyncExternalStore(subscribeConsent, readConsentRaw, noConsentYet)
  const script = metaPixelInitScript(pixelId)
  const active = hasMarketingConsent(consent) && script !== ''

  useEffect(() => {
    setMetaTrackingEnabled(active)
    if (active) flushMetaQueueWhenReady()
  }, [active])

  if (!active) return null

  return (
    <Script
      id={META_PIXEL_SCRIPT_ID}
      strategy="afterInteractive"
      onReady={() => flushMetaQueueWhenReady()}
      dangerouslySetInnerHTML={{ __html: script }}
    />
  )
}
