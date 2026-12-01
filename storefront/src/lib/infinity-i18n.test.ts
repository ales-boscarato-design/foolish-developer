import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import test from 'node:test'
import { navLinksFor } from './nav-links'

/**
 * La landing FOOLISH INFINITY è pubblica in cinque lingue: questo test fissa il contratto
 * che i test di dettaglio (nav, asset, carrello) non coprono — parità delle chiavi, nessuna
 * pagina rimandata all'italiano, nessuna stringa italiana rimasta nei componenti, teaser
 * localizzato con il kill switch intatto, sitemap con le cinque URL e stima di consegna
 * dichiarata italiana solo in italiano.
 */
const LOCALES = ['it', 'en', 'fr', 'es', 'de'] as const
const STOREFRONT = new URL('../../', import.meta.url)
const source = (relPath: string) => readFileSync(new URL(relPath, STOREFRONT), 'utf8')
const messages = Object.fromEntries(
  LOCALES.map(locale => [locale, JSON.parse(source(`messages/${locale}.json`))]),
) as Record<(typeof LOCALES)[number], { infinity: Record<string, unknown>; nav: Record<string, unknown> }>

function leafPaths(node: unknown, prefix = ''): string[] {
  if (node && typeof node === 'object') {
    return Object.entries(node as Record<string, unknown>).flatMap(([key, value]) => leafPaths(value, prefix ? `${prefix}.${key}` : key))
  }
  return [prefix]
}

test('il namespace infinity ha le stesse chiavi in tutte e cinque le lingue', () => {
  const reference = leafPaths(messages.it.infinity).sort()
  assert.ok(reference.length > 100, `attese tutte le chiavi della UI, trovate ${reference.length}`)
  for (const locale of LOCALES) {
    assert.deepEqual(leafPaths(messages[locale].infinity).sort(), reference, `${locale}: chiavi diverse`)
  }
  for (const locale of LOCALES) {
    const walk = (node: unknown) => {
      if (typeof node === 'string') assert.ok(node.trim().length > 0, `${locale}: stringa vuota`)
      else if (node && typeof node === 'object') Object.values(node).forEach(walk)
    }
    walk(messages[locale].infinity)
  }
})

test('nessuna pagina è rimandata all’italiano e i link restano nella lingua richiesta', () => {
  const page = source('src/app/[locale]/infinity/page.tsx')
  assert.equal(page.includes("redirect('/it/infinity')"), false, 'la landing non deve rimandare a /it/infinity')
  assert.equal(/\bredirect\b/.test(page), false)
  // L’italiano resta solo come `x-default` degli hreflang, non come destinazione dei link.
  assert.equal(page.split('/it/infinity').length - 1, 1, 'un solo x-default, nessun link all’italiano')
  for (const locale of LOCALES) {
    assert.equal(navLinksFor(locale).filter(link => link.href === '/infinity').length, 1, `${locale}: voce Infinity`)
  }
})

test('i componenti della landing non tengono una copia italiana delle etichette', () => {
  const files = [
    'src/app/[locale]/infinity/page.tsx',
    'src/app/[locale]/infinity/InfinityConfigurator.tsx',
    'src/app/[locale]/infinity/InfinityParts.tsx',
    'src/app/[locale]/infinity/Stage3D.tsx',
    'src/app/[locale]/infinity/SkinTurn.tsx',
    'src/app/[locale]/infinity/AssemblyPlayer.tsx',
    'src/app/[locale]/infinity/FilmPlayer.tsx',
    'src/components/InfinityHomeTeaser.tsx',
  ]
  const italianUi = [
    'Aggiungi al carrello',
    'Non disponibile',
    'Vai al checkout',
    'Guarda in 3D',
    'Torna alle immagini',
    'Caricamento 3D',
    'Finitura selezionata',
    'Prezzo non disponibile',
    'Non ancora in vendita',
    'Scopri FOOLISH INFINITY',
    'Parti da una pelle',
    'Dalla tela alla parete',
  ]
  for (const file of files) {
    const text = source(file)
    for (const phrase of italianUi) {
      assert.equal(text.includes(phrase), false, `${file} contiene ancora «${phrase}»`)
    }
    if (file !== 'src/app/[locale]/infinity/page.tsx') {
      assert.match(text, /useTranslations|getTranslations/, `${file}: le etichette devono arrivare da next-intl`)
    }
  }
})

test('teaser della home: link della lingua, testo tradotto, kill switch intatto', () => {
  const teaser = source('src/components/InfinityHomeTeaser.tsx')
  assert.match(teaser, /getTranslations\(\{ locale, namespace: 'infinity\.teaser' \}\)/)
  assert.match(teaser, /href=\{`\/\$\{locale\}\/infinity`\}/)
  assert.equal(teaser.includes('/it/infinity'), false)
  // Poster statico e script differito restano: il 3D non si riscrive.
  assert.match(teaser, /home-poster\.webp/)
  assert.match(teaser, /strategy="afterInteractive"/)

  const home = source('src/app/[locale]/page.tsx')
  assert.match(home, /FOOLISH_INFINITY_HOME !== '0' && <InfinityHomeTeaser locale=\{locale\} \/>/)
  assert.equal(home.includes("locale === 'it' && process.env.FOOLISH_INFINITY_HOME"), false, 'il teaser non è più solo italiano')
  for (const locale of LOCALES) {
    assert.equal(typeof messages[locale].infinity.teaser, 'object', `${locale}: teaser senza copy`)
  }
})

test('sitemap: le cinque URL /<locale>/infinity sono dichiarate', () => {
  const sitemap = source('src/app/sitemap.ts')
  assert.match(sitemap, /'\/infinity'/)
  assert.match(sitemap, /LOCALES = \['it', 'en', 'fr', 'es', 'de'\]/)
})

test('SEO: canonical per lingua e cinque hreflang reciproci', () => {
  const page = source('src/app/[locale]/infinity/page.tsx')
  assert.match(page, /canonical: `\$\{BASE\}\/\$\{locale\}\/infinity`/)
  assert.match(page, /LOCALES\.map\(item => \[item, `\$\{BASE\}\/\$\{item\}\/infinity`\]\)/)
  for (const locale of LOCALES) {
    assert.equal(typeof (messages[locale].infinity.meta as Record<string, string>).title, 'string')
    assert.equal(typeof (messages[locale].infinity.meta as Record<string, string>).description, 'string')
  }
})

test('consegna: l’Italia è dichiarata solo nel testo italiano, le altre lingue rinviano al checkout', () => {
  const delivery = (locale: (typeof LOCALES)[number]) => messages[locale].infinity.delivery as Record<string, string>
  // La pagina sceglie la frase dalla lingua, non solo dai messaggi: l'italiano usa la stima
  // dichiarata per l'Italia, gli altri il testo neutro sul calcolo per destinazione.
  const page = source('src/app/[locale]/infinity/page.tsx')
  assert.match(page, /locale === 'it' \? 'delivery\.promiseItaly' : 'delivery\.promise'/)
  assert.match(delivery('it').promiseItaly, /consegna in Italia/)
  assert.match(delivery('it').promiseItaly, /\{productionDays\}.*\{transitDays\}/)
  for (const locale of LOCALES) {
    assert.match(delivery(locale).promise, /\{productionDays\}/, `${locale}: manca il numero di produzione`)
    assert.equal(delivery(locale).promise.includes('2 giorni'), false, `${locale}: nessuna stima fissa`)
  }
  for (const locale of LOCALES.filter(item => item !== 'it')) {
    assert.equal(delivery(locale).promise.includes('Italia'), false, `${locale}: l’Italia non è la destinazione della lingua`)
  }
})

test('tedesco: il lessico pelle/tela resta distinto', () => {
  const de = messages.de.infinity as unknown as {
    hero: { body: string }
    builder: { title: string }
    partItems: { skin: { label: string } }
  }
  assert.match(de.hero.body, /Übungshaut/)
  assert.match(de.builder.title, /Leinwand/)
  assert.match(de.partItems.skin.label, /Übungshaut/)
})
