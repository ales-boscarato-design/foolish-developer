/**
 * Lato browser del pixel Meta: iniezione dello snippet ufficiale e invio degli
 * eventi. Nessuna dipendenza da React e nessun accesso a `document` a livello
 * di modulo, cosi' il file si puo' testare in Node.
 *
 * Regola: qui non si decide nulla sul consenso. Il componente che monta il
 * pixel chiede il consenso e, solo se c'e', chiama `metaPixelInitScript`. Questo
 * modulo si limita a parlare con `window.fbq` quando esiste.
 */

export const META_PIXEL_SCRIPT_ID = 'foolish-meta-pixel'

/** L'id finisce dentro un tag `<script>`: solo cifre, o non si inietta niente. */
export function isValidPixelId(pixelId: string | null | undefined): boolean {
  return typeof pixelId === 'string' && /^\d{6,20}$/.test(pixelId.trim())
}

declare global {
  interface Window {
    fbq?: ((...args: unknown[]) => void) & {
      callMethod?: (...args: unknown[]) => void
      queue?: unknown[]
      loaded?: boolean
      version?: string
      push?: (...args: unknown[]) => void
    }
    _fbq?: Window['fbq']
  }
}

/**
 * Snippet ufficiale di Meta (fbevents.js) con `PageView` iniziale.
 *
 * Non contiene dati del visitatore: il pixel, una volta caricato, invia da se'
 * URL, referrer e user agent. Se l'id non e' valido la funzione restituisce
 * stringa vuota e il chiamante non monta nulla: meglio nessun pixel che uno
 * snippet costruito con un valore non fidato.
 */
export function metaPixelInitScript(pixelId: string | null | undefined): string {
  if (!pixelId || !isValidPixelId(pixelId)) return ''
  const id = pixelId.trim()

  return `
!function(f,b,e,v,n,t,s)
{if(f.fbq)return;n=f.fbq=function(){n.callMethod?
n.callMethod.apply(n,arguments):n.queue.push(arguments)};
if(!f._fbq)f._fbq=n;n.push=n;n.loaded=!0;n.version='2.0';
n.queue=[];t=b.createElement(e);t.async=!0;
t.src=v;s=b.getElementsByTagName(e)[0];
s.parentNode.insertBefore(t,s)}(window,document,'script',
'https://connect.facebook.net/en_US/fbevents.js');
fbq('init', '${id}');
fbq('track', 'PageView');
`.trim()
}

/** `true` quando fbevents.js ha finito di caricarsi e `fbq` accoda per davvero. */
export function isMetaPixelReady(): boolean {
  if (typeof window === 'undefined') return false
  return typeof window.fbq === 'function'
}

/**
 * Invia un evento standard o custom. `eventId` e' l'identificatore condiviso
 * con la Conversions API: senza, Meta non puo' deduplicare e l'acquisto viene
 * contato due volte.
 */
export function trackMetaEvent(
  eventName: string,
  customData?: Record<string, unknown>,
  eventId?: string,
): boolean {
  if (!isMetaPixelReady()) return false
  const fbq = window.fbq
  if (!fbq) return false

  if (eventId) {
    fbq('track', eventName, customData ?? {}, { eventID: eventId })
  } else {
    fbq('track', eventName, customData ?? {})
  }
  return true
}
