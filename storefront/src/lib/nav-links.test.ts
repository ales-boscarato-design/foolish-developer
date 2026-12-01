import assert from 'node:assert/strict'
import { existsSync, readFileSync } from 'node:fs'
import test from 'node:test'
import { BASE_NAV_LINKS, INFINITY_NAV_LINK, navLinksFor } from './nav-links'

const LOCALES = ['it', 'en', 'fr', 'es', 'de'] as const

function messagesFor(locale: string): { nav: Record<string, string> } {
  const raw = readFileSync(new URL(`../../messages/${locale}.json`, import.meta.url), 'utf8')
  return JSON.parse(raw)
}

const sourceOf = (relPath: string) => readFileSync(new URL(`../../${relPath}`, import.meta.url), 'utf8')

// ---------------------------------------------------------------------------
// A. Dove appare la voce
// ---------------------------------------------------------------------------

test('italiano: una sola voce FOOLISH INFINITY, verso /infinity, dopo Tattoo e PMU', () => {
  const links = navLinksFor('it')
  const infinity = links.filter((l) => l.href === '/infinity')
  assert.equal(infinity.length, 1, 'la voce INFINITY deve comparire una volta sola')
  assert.equal(infinity[0].labelKey, 'infinity')
  assert.equal(infinity[0].accent, false, 'INFINITY non usa il colore riservato a Premium')
  assert.equal(links[0].href, '/tattoo', 'Tattoo resta la prima voce')
  assert.equal(links[1].href, '/pmu', 'PMU resta la seconda voce')
  assert.equal(links[2].href, '/infinity')
})

test('altre lingue: nessuna voce INFINITY, menu identico a quello storico', () => {
  for (const locale of LOCALES.filter((l) => l !== 'it')) {
    const hrefs = navLinksFor(locale).map((l) => l.href)
    assert.deepEqual(hrefs, BASE_NAV_LINKS.map((l) => l.href), `${locale} non deve cambiare menu`)
    assert.ok(!hrefs.includes('/infinity'), `${locale} non deve linkare una landing che non esiste`)
  }
})

test('nessun percorso duplicato in nessuna lingua', () => {
  for (const locale of LOCALES) {
    const hrefs = navLinksFor(locale).map((l) => l.href)
    assert.equal(new Set(hrefs).size, hrefs.length, `${locale}: voci duplicate nel menu`)
  }
})

test('le voci storiche conservano href, etichetta e ordine in tutte le lingue', () => {
  for (const locale of LOCALES) {
    const links = navLinksFor(locale)
    for (const base of BASE_NAV_LINKS) {
      const found = links.filter((l) => l.href === base.href)
      assert.equal(found.length, 1, `${locale}: ${base.href} deve comparire una volta sola`)
      assert.equal(found[0].labelKey, base.labelKey)
      assert.equal(found[0].accent, base.accent)
    }
    const touched = links.filter((l) => BASE_NAV_LINKS.some((b) => b.href === l.href))
    assert.deepEqual(
      touched.map((l) => l.href),
      BASE_NAV_LINKS.map((l) => l.href),
      `${locale}: l'ordine delle voci storiche non deve cambiare`,
    )
  }
})

// ---------------------------------------------------------------------------
// B. La destinazione esiste davvero
// ---------------------------------------------------------------------------

test('la rotta /infinity esiste nello storefront e si ferma in italiano', () => {
  const pagePath = 'src/app/[locale]/infinity/page.tsx'
  assert.ok(existsSync(new URL(`../../${pagePath}`, import.meta.url)), 'manca la pagina della landing INFINITY')
  const page = sourceOf(pagePath)
  // La landing redirige le altre lingue su /it: e' il motivo per cui la voce e' solo italiana.
  assert.match(page, /locale !== 'it'/)
  assert.match(page, /redirect\('\/it\/infinity'\)/)
})

// ---------------------------------------------------------------------------
// C. Etichette presenti in tutte e cinque le lingue (la parita' i18n del gate)
// ---------------------------------------------------------------------------

test('ogni etichetta del menu ha la sua traduzione nelle cinque lingue', () => {
  const keys = new Set([...BASE_NAV_LINKS, INFINITY_NAV_LINK].map((l) => l.labelKey))
  for (const locale of LOCALES) {
    const nav = messagesFor(locale).nav
    for (const key of keys) {
      assert.equal(typeof nav[key], 'string', `${locale}: manca nav.${key}`)
      assert.ok(nav[key].trim().length > 0, `${locale}: nav.${key} e' vuota`)
    }
  }
})

test('«FOOLISH INFINITY» e un nome di marca: identico in tutte le lingue', () => {
  for (const locale of LOCALES) {
    assert.equal(messagesFor(locale).nav.infinity, 'FOOLISH INFINITY', `${locale}: il nome della linea si traduce?`)
  }
})

// ---------------------------------------------------------------------------
// D. Il componente usa questo modulo, e il test e' agganciato a script + CI
// ---------------------------------------------------------------------------

test('Nav.tsx disegna la lista decisa qui e non una lista propria', () => {
  const nav = sourceOf('src/components/Nav.tsx')
  assert.match(nav, /navLinksFor\(locale\)/, 'Nav deve derivare le voci da navLinksFor(locale)')
  assert.match(nav, /useLocale\(\)/, 'Nav deve conoscere la lingua corrente')
  // Divieto sul token, non su una forma: un `<Link href="/infinity">` scritto a mano accanto
  // alla mappa passerebbe una regex su `href: '/infinity'` e lascerebbe il menu con due voci.
  assert.ok(
    !nav.includes('/infinity'),
    'Nav.tsx non deve contenere il percorso /infinity: la voce la decide solo nav-links.ts',
  )
})

test('lo script di test e la CI esistono e puntano a questo file', () => {
  const pkg = JSON.parse(sourceOf('package.json'))
  assert.equal(pkg.scripts?.['test:nav'], 'tsx --test src/lib/nav-links.test.ts')
  const ci = sourceOf('../.github/workflows/ci.yml')
  assert.match(ci, /npm run test:nav --silent/)
})
