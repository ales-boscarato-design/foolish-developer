import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { readFile } from 'node:fs/promises'
import { join } from 'node:path'
import test from 'node:test'
import { fileURLToPath } from 'node:url'

/**
 * I due media della ripresa reale sono gli stessi byte approvati nell'anteprima privata
 * (commit stampa3d `d5be9ce`): l'hash è la prova che non è stato ricodificato o sostituito.
 */
const APPROVED_SHA256: Record<string, string> = {
  'pelle-dal-vivo-v1.mp4': '63bc28df758b973a3ccd309bc40012a9abc6a0a6f87ec35f6cc168b8523e5f95',
  'pelle-dal-vivo-v1.webp': 'bd5a2458f362b85c5bbb81aefb9184cf1f222903cf25f39fb88d1fd053d846a4',
}

const STOREFRONT = fileURLToPath(new URL('../..', import.meta.url))
const media = (name: string) => readFile(join(STOREFRONT, 'public', 'infinity', name))
const route = () => readFile(join(STOREFRONT, 'src', 'app', '[locale]', 'infinity', 'page.tsx'), 'utf8')

test('i due media del video sono byte-identici al take approvato', async () => {
  for (const [name, expected] of Object.entries(APPROVED_SHA256)) {
    const buffer = await media(name)
    assert.ok(buffer.byteLength > 0, `${name} vuoto`)
    assert.equal(createHash('sha256').update(buffer).digest('hex'), expected, `hash di ${name}`)
  }
})

test('il video è H.264, verticale 720×1280 e senza traccia audio', async () => {
  const buffer = await media('pelle-dal-vivo-v1.mp4')
  assert.equal(buffer.subarray(4, 8).toString('latin1'), 'ftyp', 'non è un contenitore MP4')
  assert.ok(buffer.includes(Buffer.from('avc1')), 'traccia video non H.264')
  assert.equal(buffer.includes(Buffer.from('mp4a')), false, 'il take deve restare senza audio')
  assert.equal(buffer.includes(Buffer.from('soun')), false, 'il take deve restare senza audio')

  // tkhd: dimensioni dichiarate della traccia (16.16 fixed point).
  const tkhd = buffer.indexOf(Buffer.from('tkhd')) - 4
  assert.ok(tkhd > 0, 'tkhd assente')
  const version = buffer[tkhd + 8]
  const width = buffer.readUInt32BE(tkhd + (version === 1 ? 96 : 84)) / 65536
  const height = buffer.readUInt32BE(tkhd + (version === 1 ? 100 : 88)) / 65536
  assert.deepEqual([width, height], [720, 1280], 'il video deve restare verticale')

  // mvhd: durata che la didascalia dichiara («16 s»).
  const mvhd = buffer.indexOf(Buffer.from('mvhd')) - 4
  const seconds = buffer.readUInt32BE(mvhd + 24) / buffer.readUInt32BE(mvhd + 20)
  assert.equal(Math.round(seconds), 16)

  const webp = await media('pelle-dal-vivo-v1.webp')
  assert.equal(webp.subarray(0, 4).toString('latin1'), 'RIFF')
  assert.equal(webp.subarray(8, 12).toString('latin1'), 'WEBP')
  assert.ok(webp.byteLength > 10_000, 'poster sospettosamente piccolo')
})

test('la pagina mostra il video inline, con poster, senza autoplay né precaricamento', async () => {
  const page = await route()
  const start = page.indexOf('skin-matter')
  const end = page.indexOf('skin-details')
  assert.ok(start > 0 && end > start, 'blocco video non trovato')
  const block = page.slice(start, end)
  assert.match(block, /pelle-dal-vivo-v1\.mp4/)
  assert.match(block, /poster=\{`\$\{A\}\/pelle-dal-vivo-v1\.webp`\}/)
  assert.match(block, /\bcontrols\b/)
  assert.match(block, /\bplaysInline\b/)
  assert.match(block, /preload="none"/)
  assert.equal(/autoPlay/i.test(block), false, 'il video non deve partire da solo')
  assert.equal(/<track/i.test(block), false, 'nessun sottotitolo inventato')
})

test('la route non scrive importi del listino nel codice', async () => {
  const page = await route()
  for (const cents of ['2195', '5738', '6560', '9200', '12188', '1450', '400', '200']) {
    assert.equal(page.includes(cents), false, `importo ${cents} scritto a mano nella route`)
  }
})

test('la route non espone il rosso ossido e non inventa una ripresa per Legno chiaro', async () => {
  const page = await route()
  assert.equal(/ossido/i.test(page), false, 'il rosso ossido non deve comparire nella pagina')
  assert.equal(/legno-[a-z]+\.webp/.test(page), false, 'nessun asset inventato per Legno chiaro')
  const start = page.indexOf('finish-pending')
  assert.ok(start > 0, 'fallback della finitura assente')
  const fallback = page.slice(start - 120, start + 240)
  assert.match(fallback, /Immagine della finitura non ancora disponibile/)
  assert.match(fallback, /\{finish\.label\}/)
  assert.match(fallback, /role="img"/)
})

test('la pagina offre solo le tre finiture di lancio, con la ripresa dichiarata indicativa', async () => {
  const page = await route()
  assert.match(page, /INFINITY_FINISHES/)
  assert.equal(page.includes('INFINITY_COLORS'), false, 'le finiture non passano più dal vecchio elenco colori')
  assert.match(page, /assetIndicative \? ', immagine indicativa'/)
  assert.equal(page.match(/name="frame-color"/g)?.length, 1, 'un solo gruppo di radio per la finitura')
  assert.equal(page.includes('frame-ossido'), false)
})
