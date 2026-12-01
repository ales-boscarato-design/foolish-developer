import assert from 'node:assert/strict'
import test from 'node:test'
import {
  encodeCheckoutItemsMetadata,
  ITEMS_METADATA_CHUNK_COUNT_KEY,
  ITEMS_METADATA_CHUNK_PREFIX,
  ITEMS_METADATA_FORMAT_CHUNKED,
  ITEMS_METADATA_FORMAT_KEY,
  ITEMS_METADATA_LEGACY_KEY,
  MAX_STRIPE_METADATA_VALUE_LENGTH,
  readCheckoutItemsMetadata,
  type CheckoutItemsMetadataItem,
} from './checkout-items-metadata'

/**
 * Etichette e prezzi REALI di FOOLISH INFINITY (letti dal CMS il 01/12/2026,
 * prodotto 72): sono loro che facevano superare i 500 caratteri a quattro
 * righe. Una fixture con etichette inventate non riprodurrebbe il difetto.
 */
const NAME = 'FOOLISH INFINITY — Kit tela componibile'
const INFINITY_LINES: CheckoutItemsMetadataItem[] = [
  { sku: 'INF-3X2-LEG', qty: 1, name: NAME, variantLabel: '3×2 · Legno chiaro', price: 92 },
  { sku: 'INF-PELLA-BASE-AVO', qty: 1, name: NAME, variantLabel: 'Pelle Infinity con base · Bianco avorio', price: 14.5 },
  { sku: 'INF-BASE-RIC-AVO', qty: 1, name: NAME, variantLabel: 'Base di ricambio · Bianco avorio', price: 4 },
  { sku: 'INF-LATO-OGIVA-GRA', qty: 1, name: NAME, variantLabel: 'Lato Ogiva con fissaggi · Nero opaco', price: 2 },
  { sku: 'INF-ANGOLO-OGIVA-LEG', qty: 1, name: NAME, variantLabel: 'Angolo Ogiva · Legno chiaro', price: 2 },
]

function metadataOf(encoded: ReturnType<typeof encodeCheckoutItemsMetadata>): Record<string, string> {
  assert.ok(encoded, 'codifica attesa')
  const metadata: Record<string, string> = { items_json: encoded.itemsJson }
  if (encoded.chunks) {
    metadata.items_json_format = ITEMS_METADATA_FORMAT_CHUNKED
    metadata.items_json_chunks = String(encoded.chunks.length)
    encoded.chunks.forEach((chunk, index) => {
      metadata[`${ITEMS_METADATA_CHUNK_PREFIX}${index + 1}`] = chunk
    })
  }
  return metadata
}

/** Il lettore della versione in produzione fino al 01/12/2026. */
function previousReleaseReader(metadata: Record<string, string | undefined>): Array<Record<string, unknown>> {
  return JSON.parse(metadata.items_json ?? '[]') as Array<Record<string, unknown>>
}

test('i nomi delle chiavi sono un contratto: il writer li scrive in chiaro', () => {
  // promo.ts scrive queste chiavi come proprietà letterali (il gate pre-deploy le
  // estrae dal testo): se cambiano qui, il gate non le vede più e il contratto
  // metadata -> percorsi soldi resta verde mentre il webhook legge il vuoto.
  assert.equal(ITEMS_METADATA_LEGACY_KEY, 'items_json')
  assert.equal(ITEMS_METADATA_FORMAT_KEY, 'items_json_format')
  assert.equal(ITEMS_METADATA_CHUNK_COUNT_KEY, 'items_json_chunks')
  assert.equal(ITEMS_METADATA_CHUNK_PREFIX, 'items_json_')
  assert.equal(ITEMS_METADATA_FORMAT_CHUNKED, 'chunks_v1')
  assert.equal(MAX_STRIPE_METADATA_VALUE_LENGTH, 500)
})

test('carrello corto: un solo valore, byte per byte come il formato storico', () => {
  const metadata = metadataOf(encodeCheckoutItemsMetadata([INFINITY_LINES[0]!]))
  assert.equal(
    metadata.items_json,
    '[{"sku":"INF-3X2-LEG","qty":1,"name":"FOOLISH INFINITY — Kit tela componibile",'
      + '"variantLabel":"3×2 · Legno chiaro","price":92}]',
  )
  // 127 caratteri: il valore misurato prima di questa modifica.
  assert.equal(metadata.items_json.length, 127)
  assert.equal(ITEMS_METADATA_FORMAT_KEY in metadata, false)
  assert.equal(ITEMS_METADATA_CHUNK_COUNT_KEY in metadata, false)
  const read = readCheckoutItemsMetadata({ metadata })
  assert.deepEqual(read, { status: 'ok', items: [INFINITY_LINES[0]] })
})

test('tre righe Infinity restano in un valore; quattro no', () => {
  const three = encodeCheckoutItemsMetadata(INFINITY_LINES.slice(0, 3))
  assert.ok(three)
  assert.equal(three.chunks, null)
  assert.equal(three.itemsJson.length, 427)

  const four = encodeCheckoutItemsMetadata(INFINITY_LINES.slice(0, 4))
  assert.ok(four)
  assert.ok(four.chunks)
  assert.equal(JSON.stringify(INFINITY_LINES.slice(0, 4).map((item) => ({
    sku: item.sku, qty: item.qty, name: item.name, variantLabel: item.variantLabel, price: item.price,
  }))).length, 577) // il valore che Stripe rifiutava
})

test('cinque righe Infinity: sessione a blocchi, ordine ricostruito riga per riga', () => {
  const encoded = encodeCheckoutItemsMetadata(INFINITY_LINES)
  assert.ok(encoded)
  assert.ok(encoded.chunks)
  const metadata = metadataOf(encoded)

  // Ogni valore scritto sta nel tetto Stripe e nessuna chiave lo supera.
  for (const [key, value] of Object.entries(metadata)) {
    assert.ok(value.length <= MAX_STRIPE_METADATA_VALUE_LENGTH, `${key}: ${value.length} caratteri`)
    assert.ok(key.length <= 40, `${key}: chiave troppo lunga`)
  }
  assert.ok(Object.keys(metadata).length <= 50)

  // Il lettore nuovo ricostruisce tutte e cinque le righe, con le descrizioni.
  const read = readCheckoutItemsMetadata({ metadata })
  assert.deepEqual(read, { status: 'ok', items: INFINITY_LINES })
})

test('il lettore della release precedente vede tutte le righe con gli importi esatti', () => {
  // Direzione opposta durante un deploy graduale: una sessione scritta dal codice
  // NUOVO letta dal codice VECCHIO. Non deve mai nascere un ordine con righe
  // mancanti o importi sbagliati: solo le descrizioni non ci sono.
  const metadata = metadataOf(encodeCheckoutItemsMetadata(INFINITY_LINES))
  const previous = previousReleaseReader(metadata)
  assert.equal(previous.length, INFINITY_LINES.length)
  assert.deepEqual(
    previous.map((item) => [item.sku, item.qty, item.price]),
    INFINITY_LINES.map((item) => [item.sku, item.qty, item.price]),
  )
  const previousTotal = previous.reduce((sum, item) => sum + Number(item.price) * Number(item.qty), 0)
  assert.equal(previousTotal, 92 + 14.5 + 4 + 2 + 2)
})

test('una sessione scritta dal codice vecchio resta leggibile dal nuovo', () => {
  const legacy = JSON.stringify(INFINITY_LINES.map((item) => ({
    sku: item.sku, qty: item.qty, name: item.name, variantLabel: item.variantLabel, price: item.price,
  })))
  assert.deepEqual(readCheckoutItemsMetadata({ metadata: { items_json: legacy } }), {
    status: 'ok',
    items: INFINITY_LINES,
  })
  // Sessione senza righe (abbonamenti e test storici): lista vuota, non errore.
  assert.deepEqual(readCheckoutItemsMetadata({ metadata: { items_json: '[]' } }), { status: 'ok', items: [] })
  assert.deepEqual(readCheckoutItemsMetadata({ metadata: {} }), { status: 'ok', items: [] })
})

test('sei righe distinte: due blocchi, tutte le righe conservate', () => {
  const six: CheckoutItemsMetadataItem[] = [...INFINITY_LINES, {
    sku: 'INF-1X1-AVO',
    qty: 2,
    name: NAME,
    variantLabel: '1×1 · Bianco avorio',
    price: 21.95,
  }]
  const encoded = encodeCheckoutItemsMetadata(six)
  assert.ok(encoded)
  assert.ok(encoded.chunks && encoded.chunks.length >= 2)
  const read = readCheckoutItemsMetadata({ metadata: metadataOf(encoded) })
  assert.deepEqual(read, { status: 'ok', items: six })
  assert.equal((read as { items: CheckoutItemsMetadataItem[] }).items.reduce((n, item) => n + item.qty * item.price, 0), 92 + 14.5 + 4 + 2 + 2 + 43.9)
})

test('un blocco mancante rende il metadata illeggibile, non parziale', () => {
  const metadata = metadataOf(encodeCheckoutItemsMetadata(INFINITY_LINES))
  const chunkKeys = Object.keys(metadata).filter((key) => /^items_json_[0-9]+$/.test(key))
  assert.ok(chunkKeys.length >= 2)

  const withoutLast = { ...metadata }
  delete withoutLast[chunkKeys[chunkKeys.length - 1]!]
  // Mai "le righe che si leggono": la lettura fallisce chiusa.
  assert.deepEqual(readCheckoutItemsMetadata({ metadata: withoutLast }), {
    status: 'invalid',
    reason: 'incomplete_chunks',
  })

  // Conteggio che dichiara più blocchi di quelli scritti: stesso esito.
  assert.deepEqual(
    readCheckoutItemsMetadata({ metadata: { ...metadata, items_json_chunks: String(chunkKeys.length + 1) } }),
    { status: 'invalid', reason: 'incomplete_chunks' },
  )
  // Conteggio non numerico o fuori range: fail-closed.
  for (const broken of ['0', '999', 'due', '', '01']) {
    assert.deepEqual(
      readCheckoutItemsMetadata({ metadata: { ...metadata, items_json_chunks: broken } }),
      { status: 'invalid', reason: 'incomplete_chunks' },
    )
  }
})

test('la copia ridotta fa da controprova: conteggio corto, blocchi in più o righe alterate falliscono chiusi', () => {
  const metadata = metadataOf(encodeCheckoutItemsMetadata(INFINITY_LINES))
  const chunkKeys = Object.keys(metadata).filter((key) => /^items_json_[0-9]+$/.test(key))
  assert.ok(chunkKeys.length >= 2)

  // Conteggio DICHIARATO più corto dei blocchi scritti: senza la controprova si
  // leggerebbero solo i primi blocchi e l'ordine uscirebbe con meno righe (e uno
  // shipping sbagliato), pur dichiarando uno stato valido.
  assert.deepEqual(
    readCheckoutItemsMetadata({ metadata: { ...metadata, items_json_chunks: '1' } }),
    { status: 'invalid', reason: 'incomplete_chunks' },
  )

  // Blocco scritto oltre il conteggio annunciato: è una sessione incoerente, non
  // "un blocco in più da ignorare" (potrebbe essere la coda di una lista tagliata).
  assert.deepEqual(
    readCheckoutItemsMetadata({
      metadata: { ...metadata, items_json_99: JSON.stringify([{ sku: 'INF-9X9-X', qty: 1, price: 1 }]) },
    }),
    { status: 'invalid', reason: 'incomplete_chunks' },
  )

  // Riga in più dentro un blocco: la copia ridotta ha cinque righe, i blocchi sei.
  const extraRow = JSON.parse(metadata[chunkKeys[chunkKeys.length - 1]!]!) as Array<Record<string, unknown>>
  extraRow.push({ sku: 'INF-INVENTATO', qty: 1, name: 'Inventato', variantLabel: 'X', price: 1 })
  assert.deepEqual(
    readCheckoutItemsMetadata({
      metadata: { ...metadata, [chunkKeys[chunkKeys.length - 1]!]: JSON.stringify(extraRow) },
    }),
    { status: 'invalid', reason: 'chunk_mismatch' },
  )

  // Prezzo alterato in un blocco (la somma cambierebbe lo shipping ricostruito).
  const alteredRow = JSON.parse(metadata[chunkKeys[0]!]!) as Array<Record<string, unknown>>
  alteredRow[0] = { ...alteredRow[0], price: 9.2 }
  assert.deepEqual(
    readCheckoutItemsMetadata({ metadata: { ...metadata, [chunkKeys[0]!]: JSON.stringify(alteredRow) } }),
    { status: 'invalid', reason: 'chunk_mismatch' },
  )

  // Copia ridotta assente: il formato a blocchi la dichiara sempre, quindi la
  // sessione non è leggibile per intero da un lettore che conosce un solo valore.
  const withoutMirror: Record<string, string> = { ...metadata }
  delete withoutMirror.items_json
  assert.deepEqual(
    readCheckoutItemsMetadata({ metadata: withoutMirror }),
    { status: 'invalid', reason: 'incomplete_chunks' },
  )
})

test('formato sconosciuto e valori manomessi non creano righe inventate', () => {
  const metadata = metadataOf(encodeCheckoutItemsMetadata(INFINITY_LINES))

  assert.deepEqual(
    readCheckoutItemsMetadata({ metadata: { ...metadata, items_json_format: 'chunks_v2' } }),
    { status: 'invalid', reason: 'unknown_format' },
  )
  assert.deepEqual(
    readCheckoutItemsMetadata({ metadata: { items_json: 'not-json' } }),
    { status: 'invalid', reason: 'malformed_items' },
  )
  assert.deepEqual(
    readCheckoutItemsMetadata({ metadata: { items_json: '{"sku":"X"}' } }),
    { status: 'invalid', reason: 'malformed_items' },
  )
  // Riga senza prezzo, quantita' frazionaria, prezzo con rumore di virgola
  // mobile: nessuna di queste forme diventa una riga d'ordine.
  const tampered = [
    '[{"sku":"INF-BASE-RIC-AVO","qty":1}]',
    '[{"sku":"INF-BASE-RIC-AVO","qty":1.5,"price":4}]',
    '[{"sku":"INF-BASE-RIC-AVO","qty":1,"price":4.0000001}]',
    '[{"sku":"","qty":1,"price":4}]',
    '[{"sku":"INF-BASE-RIC-AVO","qty":0,"price":4}]',
    '[{"sku":"INF-BASE-RIC-AVO","qty":1,"price":-4}]',
    '[{"sku":"INF-BASE-RIC-AVO","qty":1,"price":"4"}]',
    '[null]',
    '[[{"sku":"INF-BASE-RIC-AVO","qty":1,"price":4}]]',
  ]
  for (const raw of tampered) {
    assert.deepEqual(
      readCheckoutItemsMetadata({ metadata: { items_json: raw } }),
      { status: 'invalid', reason: 'malformed_items' },
      raw,
    )
  }
  // Un blocco che contiene righe non valide invalida l'intera lettura.
  const brokenChunk: Record<string, string> = { ...metadata, items_json_1: '[{"sku":"INF-3X2-LEG","qty":1,"price":92}]' }
  delete brokenChunk.items_json_2
  assert.deepEqual(readCheckoutItemsMetadata({ metadata: brokenChunk }), {
    status: 'invalid',
    reason: 'incomplete_chunks',
  })
})

test('la codifica rifiuta ciò che non sarebbe rileggibile per intero', () => {
  // Nessuna riga: il checkout non produce un carrello vuoto.
  assert.equal(encodeCheckoutItemsMetadata([]), null)
  // Prezzo non rappresentabile in centesimi esatti.
  assert.equal(encodeCheckoutItemsMetadata([{ ...INFINITY_LINES[0]!, price: 4.0000001 }]), null)
  // Descrizioni mancanti: il checkout le pretende, e il formato le porta sempre.
  assert.equal(encodeCheckoutItemsMetadata([{ ...INFINITY_LINES[0]!, name: '' }]), null)
  assert.equal(encodeCheckoutItemsMetadata([{ ...INFINITY_LINES[0]!, variantLabel: '' }]), null)
  // Quantita' fuori dai limiti di prodotto.
  assert.equal(encodeCheckoutItemsMetadata([{ ...INFINITY_LINES[0]!, qty: 0 }]), null)
  assert.equal(encodeCheckoutItemsMetadata([{ ...INFINITY_LINES[0]!, qty: 101 }]), null)

  // Carrello enorme: le righe complete stanno nei blocchi, ma la copia ridotta
  // non entra in un valore. Non esiste una forma leggibile da OGNI lettore vivo,
  // quindi si rifiuta invece di scrivere una sessione che qualcuno leggera' a meta'.
  const huge: CheckoutItemsMetadataItem[] = Array.from({ length: 20 }, (_, index) => ({
    sku: `INF-RICAMBIO-LUNGO-${String(index).padStart(3, '0')}-${'X'.repeat(40)}`,
    qty: 1,
    name: NAME,
    variantLabel: 'Base di ricambio · Bianco avorio',
    price: 4,
  }))
  assert.equal(encodeCheckoutItemsMetadata(huge), null)

  // Lo stesso carrello con SKU corti resta gestibile: il tetto non e' il numero
  // di righe del prodotto ma la dimensione della copia ridotta.
  const shortSkus: CheckoutItemsMetadataItem[] = Array.from({ length: 8 }, (_, index) => ({
    sku: `INF-${index}`,
    qty: 1,
    name: NAME,
    variantLabel: 'Base di ricambio · Bianco avorio',
    price: 4,
  }))
  const encoded = encodeCheckoutItemsMetadata(shortSkus)
  assert.ok(encoded)
  assert.deepEqual(readCheckoutItemsMetadata({ metadata: metadataOf(encoded) }), { status: 'ok', items: shortSkus })
})
