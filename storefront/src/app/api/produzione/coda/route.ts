import { NextRequest, NextResponse } from 'next/server'
import {
  parseQueuePieces,
  parseQueueSkus,
  readProductionQueueEstimate,
  sumPiecesBySku,
  toPublicProductionQueueEstimate,
} from '@/lib/production-queue-service'

/**
 * GET /api/produzione/coda?sku=<sku>&pieces=<n>[&sku=...&pieces=...]
 *
 * Contratto unico per scheda prodotto, carrello e checkout: uno o piu' SKU (per
 * il carrello tutte le righe, righe pack comprese) con i pezzi che il cliente
 * sta ordinando, allineati per posizione. `pieces` assente vale 1 per riga: e'
 * il minimo che un cliente puo' comprare, non zero, quindi non produce una
 * promessa piu' corta della realta'.
 *
 * Regola di lettura per il chiamante: `state: 'ok'` e' l'unico caso in cui si
 * puo' mostrare una data derivata dalla coda. `state: 'unavailable'` NON
 * significa "coda vuota": significa "stima non disponibile", e mostrare la data
 * base in quel caso e' piu' ottimistico della realta'.
 *
 * Lo stato HTTP e' 200 anche per `unavailable`: l'errore del CMS e' un valore
 * del contratto, non un guasto della rotta. Il 400 e' riservato a una richiesta
 * sintatticamente sbagliata (nessuno SKU, troppi SKU distinti, SKU vuoto,
 * quantita' mancante o fuori scala, elenchi disallineati).
 */
export const dynamic = 'force-dynamic'
export const runtime = 'nodejs'

const NO_STORE = { 'Cache-Control': 'no-store' } as const

function badRequest(detail: string) {
  return NextResponse.json(
    { state: 'unavailable', reason: 'invalid_payload', detail },
    { status: 400, headers: NO_STORE },
  )
}

export async function GET(req: NextRequest) {
  // Validazione prima di qualunque lettura: una richiesta malformata non deve
  // toccare il CMS.
  const rawSkus = req.nextUrl.searchParams.getAll('sku')
  const parsed = parseQueueSkus(rawSkus)
  if (!parsed.ok) return badRequest(parsed.detail)

  // Due righe dello stesso SKU (stesso SKU, attributi selezionati diversi) sono
  // un unico carico sullo stesso formato: i pezzi si sommano PRIMA di
  // confrontarli con gli SKU distinti. Prima un carrello legittimo finiva in
  // 400 `pieces_invalid` solo perche' lo stesso SKU compariva due volte.
  const rawPieces = req.nextUrl.searchParams.getAll('pieces')
  if (rawPieces.length > 0 && rawPieces.length !== rawSkus.length) {
    return badRequest('pieces_invalid')
  }
  const requested = rawPieces.length > 0
    ? sumPiecesBySku(rawSkus, rawPieces.map((value) => Number(value)))
    // Senza `pieces` vale 1 per SKU distinto: il minimo acquistabile, non il
    // numero di parametri ripetuti.
    : { skus: parsed.skus, pieces: parsed.skus.map(() => 1) }
  const parsedPieces = parseQueuePieces(requested.pieces, requested.skus.length)
  if (!parsedPieces.ok) return badRequest(parsedPieces.detail)

  const estimate = await readProductionQueueEstimate({ skus: requested.skus, pieces: parsedPieces.pieces })
  // Proiezione pubblica: la rotta e' raggiungibile da chiunque, quindi non esce
  // il dettaglio operativo (pezzi per formato, SKU fuori catalogo, ordini
  // esclusi con i loro numeri).
  return NextResponse.json(toPublicProductionQueueEstimate(estimate), { headers: NO_STORE })
}
