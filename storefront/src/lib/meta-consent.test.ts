/**
 * Test del consenso cookie.
 *
 * Due famiglie di verifiche:
 *
 * 1. **Il formato del cookie**: qualunque cosa non riconosciuta deve valere
 *    "nessun consenso". Un parser permissivo e' il modo piu' comune in cui un
 *    gate di consenso smette di essere un gate.
 * 2. **Le promesse pubblicate**: la pagina privacy dichiarava che il sito non
 *    usa cookie di profilazione. Con il pixel Meta quella frase e' falsa, e una
 *    frase falsa sul sito e' un danno piu' grande di un pixel mancante. Questi
 *    test leggono i cinque file di traduzione e falliscono se la vecchia
 *    dichiarazione torna, o se una lingua resta indietro.
 */

import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import { test } from 'node:test'

import {
  CONSENT_COOKIE_MAX_AGE_SECONDS,
  CONSENT_COOKIE_NAME,
  CONSENT_VERSION,
  hasMarketingConsent,
  hasSessionMarketingConsent,
  parseConsentCookie,
  readCookieValue,
  readMarketingConsentFromCookieString,
  serializeConsentCookie,
  sessionConsentValue,
} from './meta-consent'

const LOCALES = ['it', 'en', 'fr', 'es', 'de'] as const

type Json = Record<string, unknown>

function readMessages(locale: string): Json {
  const file = path.join(process.cwd(), 'messages', `${locale}.json`)
  return JSON.parse(fs.readFileSync(file, 'utf8')) as Json
}

function at(messages: Json, dotted: string): unknown {
  let node: unknown = messages
  for (const part of dotted.split('.')) {
    assert.ok(node && typeof node === 'object', `${dotted}: nodo mancante`)
    node = (node as Json)[part]
  }
  return node
}

/* -------------------------------------------------------------------------- */
/* Formato del cookie                                                          */
/* -------------------------------------------------------------------------- */

test('senza cookie, o con un cookie illeggibile, il consenso e\' NEGATO', () => {
  for (const raw of [null, undefined, '', 'garbage', '{"marketing":true}', 'null', '%E0%A4%A']) {
    assert.equal(parseConsentCookie(raw as string | null | undefined), null)
    assert.equal(hasMarketingConsent(raw as string | null | undefined), false)
    assert.equal(readMarketingConsentFromCookieString(raw as string | null | undefined), false)
  }
})

test('una versione diversa del consenso non vale piu\'', () => {
  const stale = JSON.stringify({
    version: CONSENT_VERSION + 1,
    analytics: true,
    marketing: true,
    decidedAt: '2026-01-01T00:00:00.000Z',
  })
  assert.equal(parseConsentCookie(stale), null)
})

test('solo un marketing:true esplicito autorizza', () => {
  const denied = JSON.stringify({ version: CONSENT_VERSION, analytics: true, marketing: false, decidedAt: '' })
  assert.equal(hasMarketingConsent(denied), false)

  const granted = JSON.stringify({ version: CONSENT_VERSION, analytics: false, marketing: true, decidedAt: '' })
  assert.equal(hasMarketingConsent(granted), true)

  // `marketing` non booleano (stringa "true") non e' un consenso.
  const sneaky = JSON.stringify({ version: CONSENT_VERSION, analytics: false, marketing: 'true' })
  assert.equal(hasMarketingConsent(sneaky), false)
})

test('serialize -> parse fa il giro completo, virgole comprese', () => {
  const value = serializeConsentCookie({ analytics: true, marketing: true }, new Date('2026-12-01T10:00:00.000Z'))
  // Il JSON contiene virgole: se non fosse codificato, il cookie verrebbe
  // troncato a meta' dal browser.
  assert.equal(value.includes(';'), false)

  const parsed = parseConsentCookie(value)
  assert.ok(parsed)
  assert.equal(parsed?.marketing, true)
  assert.equal(parsed?.analytics, true)
  assert.equal(parsed?.decidedAt, '2026-12-01T10:00:00.000Z')
  assert.equal(hasMarketingConsent(value), true)
})

test('il consenso non dura per sempre', () => {
  const sixMonths = 60 * 60 * 24 * 180
  assert.equal(CONSENT_COOKIE_MAX_AGE_SECONDS, sixMonths)
})

test('readCookieValue prende il cookie esatto, non un prefisso che lo contiene', () => {
  const header = `other=1; ${CONSENT_COOKIE_NAME}_v2=boom; ${CONSENT_COOKIE_NAME}=abc%3D; last=2`
  assert.equal(readCookieValue(header, CONSENT_COOKIE_NAME), 'abc%3D')
  assert.equal(readCookieValue(header, 'missing'), null)
  assert.equal(readCookieValue(null, CONSENT_COOKIE_NAME), null)
})

test('la sessione Stripe autorizza solo con il valore granted', () => {
  assert.equal(hasSessionMarketingConsent('granted'), true)
  assert.equal(hasSessionMarketingConsent('denied'), false)
  assert.equal(hasSessionMarketingConsent(undefined), false)
  assert.equal(hasSessionMarketingConsent('true'), false)
  assert.equal(sessionConsentValue(true), 'granted')
  assert.equal(sessionConsentValue(false), 'denied')
})

/* -------------------------------------------------------------------------- */
/* Le promesse pubblicate nel sito                                             */
/* -------------------------------------------------------------------------- */

/**
 * Le frasi con cui la pagina privacy negava il tracciamento, una per lingua.
 * Se una di queste torna nel testo servito, il sito afferma il falso mentre il
 * pixel e' attivo.
 */
const OLD_DENIALS: Record<(typeof LOCALES)[number], string> = {
  it: 'non utilizza cookie di profilazione',
  en: 'does not use profiling',
  fr: "n'utilise pas de cookies de profilage",
  es: 'no utiliza cookies de perfilación',
  de: 'keine Profiling- oder Tracking-Cookies',
}

test('privacy: nessuna lingua dichiara piu\' che il sito non traccia', () => {
  for (const locale of LOCALES) {
    const cookiesText = at(readMessages(locale), 'privacy.cookiesText')
    assert.equal(typeof cookiesText, 'string', `${locale}: privacy.cookiesText assente`)
    const text = String(cookiesText)
    assert.equal(
      text.toLowerCase().includes(OLD_DENIALS[locale].toLowerCase()),
      false,
      `${locale}: la pagina privacy nega ancora il tracciamento ("${OLD_DENIALS[locale]}")`,
    )
    // Deve nominare il fornitore reale e il fatto che serve il consenso.
    assert.ok(text.includes('Meta'), `${locale}: il pixel Meta non e' dichiarato`)
    assert.ok(/consens|consent|Einwilligung|consentimiento/i.test(text), `${locale}: il consenso non e' dichiarato`)
  }
})

test('privacy: la finalita\' di marketing e\' dichiarata in tutte le lingue, con il consenso', () => {
  for (const locale of LOCALES) {
    const messages = readMessages(locale)
    const purpose = at(messages, 'privacy.purposesList.marketing')
    assert.equal(typeof purpose, 'string', `${locale}: privacy.purposesList.marketing assente`)
    assert.ok(String(purpose).trim() !== '', `${locale}: la finalita' di marketing e' vuota`)

    const legalBasis = String(at(messages, 'privacy.legalBasisText'))
    assert.ok(
      /consens|consent|Einwilligung|consentimiento/i.test(legalBasis),
      `${locale}: la base giuridica non nomina il consenso`,
    )
  }
})

test('privacy: i cookie realmente usati sono elencati in tutte le lingue', () => {
  for (const locale of LOCALES) {
    const text = String(at(readMessages(locale), 'privacy.cookiesText'))
    // Un'informativa che non nomina i cookie che il sito imposta e' generica;
    // questi tre sono quelli che il codice scrive davvero.
    for (const cookie of ['foolish_consent', '_fbp', '_fbc']) {
      assert.ok(text.includes(cookie), `${locale}: l'informativa non nomina il cookie ${cookie}`)
    }
  }
})

test('consent: le sei chiavi esistono in tutte e cinque le lingue, non vuote', () => {
  const keys = ['title', 'body', 'acceptAll', 'essentialOnly', 'learnMore', 'settings']

  for (const locale of LOCALES) {
    const messages = readMessages(locale)
    for (const key of keys) {
      const value = at(messages, `consent.${key}`)
      assert.equal(typeof value, 'string', `${locale}: consent.${key} assente`)
      assert.ok(String(value).trim() !== '', `${locale}: consent.${key} e' vuoto`)
    }

    // Nessuna lingua deve avere in piu' una chiave che le altre non hanno: un
    // tasto senza testo in una lingua e' un banner rotto per quel pubblico.
    const consent = at(messages, 'consent') as Json
    assert.deepEqual(Object.keys(consent).sort(), [...keys].sort(), `${locale}: chiavi di consent diverse`)
  }
})
