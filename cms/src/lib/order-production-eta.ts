/**
 * Snapshot della promessa di produzione: write-once.
 *
 * PERCHE' ESISTE. Al pagamento lo storefront ricalcola la stima della coda e
 * scrive sull'ordine i giorni promessi, la data promessa e le righe che li hanno
 * determinati. Quella promessa e' stata fatta a un cliente che ha pagato: nessun
 * evento successivo — un nuovo ordine che riempie la coda, un rimborso, un
 * ricalcolo notturno — deve poterla spostare.
 *
 * COSA PROTEGGE DAVVERO. Il difetto che questo modulo chiude non e' un attacco:
 * e' una riscrittura. Payload, un import, un PATCH manuale o un job futuro
 * possono inviare il campo nello stesso documento con un valore nuovo. Qui il
 * valore gia' salvato vince, sempre.
 *
 * COSA NON PROTEGGE. Il campo numerico storico `productionEtaDays` resta
 * modificabile: e' il canale con cui Alfred (endpoint `x-alfred-orders-secret`)
 * aggiorna l'ETA quando la produzione cambia idea, ed e' un comportamento
 * esistente. Lo snapshot dice cosa era stato promesso al pagamento; l'ETA dice
 * cosa si promette oggi. Confonderli cancellerebbe la prova.
 */

export const PRODUCTION_ETA_SNAPSHOT_FIELD = 'productionEtaSnapshot' as const

type PlainRecord = Record<string, unknown>

function isPlainRecord(value: unknown): value is PlainRecord {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

/**
 * Vero quando il valore e' uno snapshot realmente scritto: un oggetto con uno
 * `state` testuale. Un `{}` (default di un campo json) o `null` non sono una
 * promessa congelata, quindi possono ancora essere scritti una prima volta.
 */
export function isFrozenProductionEtaSnapshot(value: unknown): value is PlainRecord {
  return isPlainRecord(value) && typeof value.state === 'string' && value.state.length > 0
}

/**
 * Applica l'immutabilità: se il documento salvato ha gia' uno snapshot, i campi
 * in arrivo vengono riportati a quello. Funziona anche quando il payload in
 * arrivo non contiene il campo (nessuna rimozione possibile).
 *
 * `data` non viene mutato: si restituisce una copia, come gli altri hook della
 * collection.
 */
export function freezeProductionEtaSnapshot<T extends PlainRecord>(
  data: T,
  originalDoc: PlainRecord | null | undefined,
): T {
  const original = isPlainRecord(originalDoc) ? originalDoc[PRODUCTION_ETA_SNAPSHOT_FIELD] : null
  if (!isFrozenProductionEtaSnapshot(original)) return data

  const incoming = data[PRODUCTION_ETA_SNAPSHOT_FIELD]
  if (incoming === original) return data
  return { ...data, [PRODUCTION_ETA_SNAPSHOT_FIELD]: original }
}
