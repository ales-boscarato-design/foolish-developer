/**
 * Lato browser del pixel Meta: iniezione dello snippet ufficiale e invio degli
 * eventi. Nessuna dipendenza da React e nessun accesso a `document` a livello
 * di modulo, cosi' il file si puo' testare in Node.
 *
 * Due problemi reali che questo modulo risolve, e che senza codice sembrano
 * invisibili:
 *
 * 1. **L'evento puo' arrivare prima del pixel.** Lo snippet e' iniettato con
 *    `next/script strategy="afterInteractive"`, quindi dopo l'idratazione,
 *    mentre un `useEffect` della pagina (la conferma d'ordine) puo' girare
 *    prima che `fbevents.js` sia stato eseguito. Senza coda l'evento verrebbe
 *    semplicemente perso. Qui l'evento viene messo in coda e consegnato appena
 *    `fbq` esiste.
 * 2. **La revoca del consenso deve fermare i NOSTRI eventi.** fbevents.js, una
 *    volta caricato, resta in pagina: non si puo' scaricare. Quindi l'invio e'
 *    governato da un interruttore che il componente chiude alla revoca, e la
 *    coda viene svuotata: nessun evento resta in attesa di partire.
 *
 * Nessuna decisione sul consenso vive qui: il componente che monta il pixel
 * chiede il consenso, e questo modulo obbedisce all'interruttore.
 */

export const META_PIXEL_SCRIPT_ID = 'foolish-meta-pixel'

/** L'id finisce dentro un tag `<script>`: solo cifre, o non si inietta niente. */
export function isValidPixelId(pixelId: string | null | undefined): boolean {
  return typeof pixelId === 'string' && /^\d{6,20}$/.test(pixelId.trim())
}

interface QueuedMetaEvent {
  eventName: string
  customData?: Record<string, unknown>
  eventId?: string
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
    __foolishMetaQueue?: QueuedMetaEvent[]
  }
}

/**
 * Interruttore dei NOSTRI eventi. Parte acceso perche' chi chiama
 * `trackMetaEvent` ha gia' verificato il consenso (e il pixel esiste solo con
 * consenso): il suo compito e' un altro — spegnere gli eventi quando il
 * visitatore REVOCA il consenso nella stessa sessione, dove `fbevents.js` e'
 * gia' in pagina e non si puo' scaricare.
 */
let trackingEnabled = true

export function setMetaTrackingEnabled(enabled: boolean): void {
  trackingEnabled = enabled
  if (!enabled) {
    cancelMetaQueueFlush()
    clearMetaQueue()
  }
}

export function isMetaTrackingEnabled(): boolean {
  return trackingEnabled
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

/** `true` quando `fbq` esiste (lo snippet e' stato eseguito). */
export function isMetaPixelReady(): boolean {
  if (typeof window === 'undefined') return false
  return typeof window.fbq === 'function'
}

function deliver(event: QueuedMetaEvent): void {
  const fbq = window.fbq
  if (!fbq) return
  if (event.eventId) {
    fbq('track', event.eventName, event.customData ?? {}, { eventID: event.eventId })
  } else {
    fbq('track', event.eventName, event.customData ?? {})
  }
}

export function clearMetaQueue(): void {
  if (typeof window === 'undefined') return
  window.__foolishMetaQueue = []
}

/**
 * Consegna la coda. Il componente la chiama quando lo script e' pronto.
 * Restituisce quanti eventi sono stati consegnati. A interruttore spento non
 * consegna niente (e non svuota): revoca del consenso = nessun evento.
 */
export function flushMetaQueue(): number {
  if (typeof window === 'undefined') return 0
  if (!trackingEnabled) return 0
  const pending = window.__foolishMetaQueue ?? []
  if (pending.length === 0) return 0
  if (!isMetaPixelReady()) return 0

  window.__foolishMetaQueue = []
  for (const event of pending) deliver(event)
  return pending.length
}

export interface FlushOptions {
  /** Quanti tentativi (oltre al primo). */
  attempts?: number
  delayMs?: number
}

let flushTimer: ReturnType<typeof setTimeout> | null = null

/**
 * Svuota la coda appena il pixel e' pronto, riprovando per qualche secondo.
 *
 * Serve perche' `onReady` di `next/script` con `dangerouslySetInnerHTML` scatta
 * PRIMA che lo script inline sia inserito nel documento (next 16: `afterLoad()`
 * precede `appendChild`): dentro `onReady` `window.fbq` non esiste ancora.
 * Un flush singolo in quel punto lascerebbe la coda piena per sempre, e
 * l'evento sparirebbe al reload. Qui si riprova finche' `fbq` compare.
 */
export function flushMetaQueueWhenReady(options: FlushOptions = {}): void {
  if (typeof window === 'undefined') return
  const attempts = options.attempts ?? 20
  const delayMs = options.delayMs ?? 250

  const attempt = (remaining: number): void => {
    flushMetaQueue()
    if (pendingMetaEvents() === 0) return
    if (remaining <= 0) {
      // Il pixel non e' mai diventato pronto (bloccato, rete giu', script non
      // eseguito): la meta' browser dell'evento e' persa, la Conversions API la
      // copre. Meglio dirlo che lasciar credere che sia passato.
      console.warn(`[meta-pixel] pixel non pronto: ${pendingMetaEvents()} evento/i non consegnato/i`)
      return
    }
    if (flushTimer !== null) return
    flushTimer = setTimeout(() => {
      flushTimer = null
      attempt(remaining - 1)
    }, delayMs)
  }

  attempt(attempts)
}

/** Ferma i tentativi in corso (usato dai test e dalla revoca del consenso). */
export function cancelMetaQueueFlush(): void {
  if (flushTimer === null) return
  clearTimeout(flushTimer)
  flushTimer = null
}

/**
 * Invia un evento standard o custom. `eventId` e' l'identificatore condiviso
 * con la Conversions API: senza, Meta non puo' deduplicare e l'acquisto viene
 * contato due volte.
 *
 * Ritorna `true` quando l'evento e' stato consegnato **o accodato** (sara'
 * consegnato appena il pixel e' pronto). Ritorna `false` quando il tracciamento
 * e' spento: nessun evento esiste senza consenso.
 */
export function trackMetaEvent(
  eventName: string,
  customData?: Record<string, unknown>,
  eventId?: string,
): boolean {
  if (typeof window === 'undefined') return false
  if (!trackingEnabled) return false

  const event: QueuedMetaEvent = { eventName, customData, eventId }
  if (isMetaPixelReady()) {
    deliver(event)
    return true
  }

  window.__foolishMetaQueue = [...(window.__foolishMetaQueue ?? []), event]
  // Il pixel puo' arrivare dopo questo evento: si riprova finche' non c'e'.
  flushMetaQueueWhenReady()
  return true
}

/** Numero di eventi in attesa: usato dai test e utile nei log di diagnosi. */
export function pendingMetaEvents(): number {
  if (typeof window === 'undefined') return 0
  return (window.__foolishMetaQueue ?? []).length
}
