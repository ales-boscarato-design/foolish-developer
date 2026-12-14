import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { readFile } from 'node:fs/promises'
import { join } from 'node:path'
import test from 'node:test'
import { fileURLToPath } from 'node:url'
import { INFINITY_FINISHES, INFINITY_FORMATS } from './infinity-kit'

/**
 * I due media della ripresa reale sono gli stessi byte approvati nell'anteprima privata
 * (commit stampa3d `d5be9ce`): l'hash è la prova che non è stato ricodificato o sostituito.
 */
const APPROVED_SHA256: Record<string, string> = {
  'pelle-dal-vivo-v1.mp4': '63bc28df758b973a3ccd309bc40012a9abc6a0a6f87ec35f6cc168b8523e5f95',
  'pelle-dal-vivo-v1.webp': 'bd5a2458f362b85c5bbb81aefb9184cf1f222903cf25f39fb88d1fd053d846a4',
}

/**
 * I quindici render delle tre finiture di lancio e il viewer 3D sono gli stessi byte prodotti
 * nell'anteprima privata (commit stampa3d `10692e7`). L'hash fissa tre cose in un colpo: la
 * finitura è uniforme e senza venatura, la pelle è la stessa, le basi seguono il colore.
 */
const FINISH_ASSETS_SHA256: Record<string, string> = {
  'singola-avorio.webp': '9a5380d6e7f229d969dec08456f059a9d03c5717e06eda2ec0584218afa6a545',
  'singola-grafite.webp': 'ccbc31712512f618b1cca6584c84f0314accc3fbadb1dfc998495a6c4be3d549',
  'singola-legno.webp': '4d3c72cc1172bb9e73138a238c154aa82867aac712ca2d00869fc2c1ed130e9a',
  'rettangolo-avorio.webp': 'c4e52846d518e071cfbf0c9be6390bbd20891d155d2522c65c1d47bf55608cc5',
  'rettangolo-grafite.webp': '7a0baed02ffff156ea0029b7853415ed6c3e9629cabca5dd3d66502e343c4e19',
  'rettangolo-legno.webp': '34a0e627c86176027292540a5a19cb3ae469fb83d24de9d34e3e13780d84a62c',
  'quadrato-avorio.webp': '9a37d4251514b4bd07c118829669ddfcdc0d570a00df7e58cdd5b47242e286d3',
  'quadrato-grafite.webp': 'e621c9ceb4f77d5c2b861015787eb28d5b3eb5d2a28d32ee8c9194e9b8320796',
  'quadrato-legno.webp': '0c58f6e1e94a626387e8fb8f04b88310ad5b0210faf0f091bc6e54836d3c80e3',
  'estesa-avorio.webp': 'cad98ea31206fef9158da26f53a0331f699a4305f2468fb14235159e9ced3944',
  'estesa-grafite.webp': '509f7b64049ab9093d7a168b49c58bc6386792240159bde85c71961546992c72',
  'estesa-legno.webp': '1f47ba934841cd611843351c173df5b8baf1119fabef105d4348845314d72c46',
  'nove-avorio.webp': '0000ee1de4a699c1cd2ef0b4cd87eace83d0bab8e250a78ac48481bbd7ac0e32',
  'nove-grafite.webp': '3c47b727a9d56067a66f26a6dd2672974d5cbfef40bdec0e62439e6ea56c2a23',
  'nove-legno.webp': 'd6791cbbc680e6106ee383009a15b5415ff6c5280eacfda839ef1973194c9db7',
  'viewer.mjs': 'e9c1a373d30b54b4f298a504eba996efdec67d4a1aa0f0691efe4ac89d9e33b5',
}

const STOREFRONT = fileURLToPath(new URL('../..', import.meta.url))
const media = (name: string) => readFile(join(STOREFRONT, 'public', 'infinity', name))
const route = () => readFile(join(STOREFRONT, 'src', 'app', '[locale]', 'infinity', 'page.tsx'), 'utf8')
const styles = () => readFile(join(STOREFRONT, 'src', 'app', '[locale]', 'infinity', 'ogiva-preview.css'), 'utf8')

/** Le quindici combinazioni formato × finitura, nell'ordine in cui la pagina le rende. */
const finishAssets = Object.values(INFINITY_FORMATS).flatMap(form =>
  Object.values(INFINITY_FINISHES).map(finish => `${form.imageBase}-${finish.assetColor}.webp`),
)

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

test('i quindici render e il viewer 3D sono byte-identici al commit di riferimento', async () => {
  assert.equal(finishAssets.length, 15, 'una finitura di lancio senza render')
  assert.equal(new Set(finishAssets).size, 15, 'due combinazioni puntano allo stesso file')
  for (const name of [...finishAssets, 'viewer.mjs']) {
    const expected = FINISH_ASSETS_SHA256[name]
    assert.ok(expected, `hash di riferimento assente per ${name}`)
    const buffer = await media(name)
    assert.ok(buffer.byteLength > 0, `${name} vuoto`)
    assert.equal(createHash('sha256').update(buffer).digest('hex'), expected, `hash di ${name}`)
  }
  assert.deepEqual(Object.keys(FINISH_ASSETS_SHA256).sort(), [...finishAssets, 'viewer.mjs'].sort())
})

test('ogni render è un WebP 940×575 e la pagina ne usa uno per formato e finitura', async () => {
  for (const name of finishAssets) {
    const buffer = await media(name)
    assert.equal(buffer.subarray(0, 4).toString('latin1'), 'RIFF', `${name}: non è un RIFF`)
    assert.equal(buffer.subarray(8, 12).toString('latin1'), 'WEBP', `${name}: non è un WebP`)
    assert.equal(buffer.subarray(12, 16).toString('latin1'), 'VP8 ', `${name}: atteso VP8 lossy`)
    // Frame header VP8: start code 9d 01 2a, poi larghezza e altezza a 16 bit.
    assert.deepEqual([...buffer.subarray(23, 26)], [0x9d, 0x01, 0x2a], `${name}: start code VP8`)
    assert.deepEqual([buffer.readUInt16LE(26), buffer.readUInt16LE(28)], [940, 575], `${name}: dimensioni`)
  }

  const page = await route()
  assert.ok(page.includes('${form.imageBase}-${finish.assetColor}.webp'), 'la pagina non compone il nome del render')
  assert.match(page, /width=\{940\} height=\{575\}/)
  assert.equal(page.includes('finish-pending'), false, 'il fallback testuale non serve più: ogni finitura ha un render')
  assert.equal(page.includes('Immagine della finitura non ancora disponibile'), false, 'fallback ancora in pagina')
  assert.equal(page.includes('non c’è ancora una ripresa'), false, 'nota vecchia sulla ripresa mancante')
  // Il testo della didascalia vive in `messages/it.json`: la pagina non lo ricopia.
  const italian = JSON.parse(await readFile(join(STOREFRONT, 'messages', 'it.json'), 'utf8'))
  assert.match(italian.infinity.builder.caption, /Le tonalità dei render sono indicative/)
})

test('la pagina non espone il rosso ossido', async () => {
  const page = await route()
  assert.equal(/ossido/i.test(page), false, 'il rosso ossido non deve comparire nella pagina')
  assert.equal(page.includes('frame-ossido'), false)
})

test('la pagina offre solo le tre finiture di lancio, con il render dichiarato indicativo', async () => {
  const page = await route()
  assert.match(page, /INFINITY_FINISHES/)
  assert.equal(page.includes('INFINITY_COLORS'), false, 'le finiture non passano più dal vecchio elenco colori')
  assert.match(page, /t\('builder\.renderAltIndicative'/)
  assert.equal(page.match(/name="frame-color"/g)?.length, 1, 'un solo gruppo di radio per la finitura')
  assert.equal(Object.values(INFINITY_FINISHES).every(finish => finish.assetIndicative), true)
  const italian = JSON.parse(await readFile(join(STOREFRONT, 'messages', 'it.json'), 'utf8'))
  assert.match(italian.infinity.builder.renderAltIndicative, /immagine indicativa/)
})

test('campioni CSS e vista 3D usano gli stessi tre colori dei render', async () => {
  const css = await styles()
  const viewer = (await media('viewer.mjs')).toString('utf8')
  // 0xe7dcc3 = 15195331, 0x242426 = 2368550, 0xb1865a = 11634266 (colori nel modulo Three.js).
  const colors = [
    ['avorio', '#e7dcc3', 15195331],
    ['grafite', '#242426', 2368550],
    ['legno', '#b1865a', 11634266],
  ] as const
  for (const [id, hex, decimal] of colors) {
    assert.match(css, new RegExp(`\\.swatch-${id} \\{ --swatch: ${hex}; \\}`), `campione CSS di ${id}`)
    assert.ok(viewer.includes(`${id}:${decimal}`), `colore 3D di ${id}`)
  }
  // Finitura opaca e uniforme su cornice e basi: niente metallo, stessa rugosità.
  assert.match(viewer, /roughness=\.8,[A-Za-z_$][\w$]*\.metalness=0/)
})
