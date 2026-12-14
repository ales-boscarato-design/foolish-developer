/**
 * Contratto condiviso fra il pixel browser e la Conversions API di Meta.
 *
 * Il browser e il server devono parlare dello STESSO evento: Meta deduplica
 * confrontando `event_name` + `event_id`. Se i due lati generano un id diverso
 * (o uno dei due non lo manda) l'acquisto viene contato due volte, e il costo
 * lo paga chi ottimizza la campagna su un ROAS gonfiato. Per questo l'id vive
 * qui, in un modulo senza dipendenze Node: lo importano sia il componente
 * client sia il webhook server.
 */

/** Nome del campo `eventID` usato da fbq e della chiave `event_id` della CAPI. */
export const META_PURCHASE_EVENT_NAME = 'Purchase'

/** Prefisso che rende leggibile a occhio, nei log di Events Manager, l'origine. */
const PURCHASE_EVENT_ID_PREFIX = 'purchase'

/**
 * Id condiviso dell'evento `Purchase` di un ordine.
 *
 * Deterministico di proposito: il webhook puo' essere ritentato da Stripe e la
 * pagina di ringraziamento puo' essere ricaricata. Un id casuale produrrebbe
 * un evento nuovo a ogni tentativo; lo stesso `order_ref` produce sempre lo
 * stesso id, quindi le ripetizioni sono deduplicate da Meta.
 */
export function purchaseEventId(orderRef: string): string {
  return `${PURCHASE_EVENT_ID_PREFIX}_${orderRef.trim()}`
}

/**
 * Convertitore unico da centesimi a unita' di valuta: la CAPI vuole `value`
 * nella valuta (es. 49.90), non in centesimi. Un arrotondamento fatto a mano
 * in due punti diversi produce due valori diversi per lo stesso ordine.
 */
export function centsToCurrencyValue(cents: number): number {
  return Math.round(cents) / 100
}

/**
 * I campi che il browser manda per lo stesso `Purchase`. Vivono qui perche' la
 * deduplica confronta gli eventi: se il browser dicesse `num_items: 2` (righe)
 * e la Conversions API `num_items: 5` (pezzi), l'evento deduplicato avrebbe un
 * contenuto diverso a seconda di quale dei due arriva per primo. Il test
 * `meta-capi.test.ts` confronta i due lati su questi campi.
 */
export type BrowserPurchaseData = {
  value: number
  currency: string
  order_id: string
  num_items: number
}

export function buildBrowserPurchaseData(input: {
  totalEuros: number
  orderRef: string
  itemQuantity: number
  currency?: string
}): BrowserPurchaseData {
  return {
    value: Math.round(input.totalEuros * 100) / 100,
    currency: (input.currency ?? 'EUR').toUpperCase(),
    order_id: input.orderRef,
    num_items: input.itemQuantity,
  }
}
