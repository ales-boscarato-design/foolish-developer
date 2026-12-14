'use client'

import Link from 'next/link'
import { useCallback, useEffect, useState, useSyncExternalStore } from 'react'
import { useTranslations } from 'next-intl'

import {
  CONSENT_CHANGED_EVENT,
  CONSENT_COOKIE_MAX_AGE_SECONDS,
  CONSENT_COOKIE_NAME,
  CONSENT_OPEN_EVENT,
  parseConsentCookie,
  readCookieValue,
  serializeConsentCookie,
} from '@/lib/meta-consent'

type Choice = { analytics: boolean; marketing: boolean }

/** Valore grezzo del cookie: una stringa, quindi stabile fra due letture uguali. */
function readConsentRaw(): string {
  return readCookieValue(document.cookie, CONSENT_COOKIE_NAME) ?? ''
}

function subscribeConsent(onChange: () => void): () => void {
  window.addEventListener(CONSENT_CHANGED_EVENT, onChange)
  return () => window.removeEventListener(CONSENT_CHANGED_EVENT, onChange)
}

/** Il server non conosce il consenso: il banner si disegna solo sul client. */
function subscribeNothing(): () => void {
  return () => {}
}

function noConsentYet(): string {
  return ''
}

function writeConsent(choice: Choice): void {
  const value = serializeConsentCookie(choice)
  // `Secure` non e' impostabile da JS su http://localhost e romperebbe il
  // pannello in sviluppo: si aggiunge solo quando la pagina e' in https.
  const secure = window.location.protocol === 'https:' ? '; Secure' : ''
  document.cookie = `${CONSENT_COOKIE_NAME}=${value}; Path=/; Max-Age=${CONSENT_COOKIE_MAX_AGE_SECONDS}; SameSite=Lax${secure}`
  window.dispatchEvent(new CustomEvent(CONSENT_CHANGED_EVENT))
}

/**
 * Banner di consenso. Prima non esisteva: la pagina privacy dichiarava che il
 * sito non usava cookie di profilazione, e finche' non c'era un pixel era vero.
 * Con il pixel Meta la dichiarazione non regge piu', quindi il consenso diventa
 * la condizione per cui gli eventi esistono.
 *
 * Due sole scelte, entrambe a un click, nessuna casella preselezionata: il
 * consenso marketing e' `false` finche' il visitatore non lo sceglie.
 *
 * Lo stato del consenso si legge dal cookie con `useSyncExternalStore` e non
 * con un `setState` dentro un effetto: il cookie e' lo stato esterno, e
 * l'effetto che lo ricopia in React produrrebbe un render in cascata (la regola
 * `react-hooks/set-state-in-effect` lo vieta, e ha ragione).
 */
export function ConsentBanner() {
  const t = useTranslations('consent')
  const [open, setOpen] = useState(false)
  const hydrated = useSyncExternalStore(subscribeNothing, () => true, () => false)
  const rawConsent = useSyncExternalStore(subscribeConsent, readConsentRaw, noConsentYet)
  const decided = parseConsentCookie(rawConsent) !== null

  const choose = useCallback((choice: Choice) => {
    writeConsent(choice)
    setOpen(false)
  }, [])

  useEffect(() => {
    const reopen = () => setOpen(true)
    window.addEventListener(CONSENT_OPEN_EVENT, reopen)
    return () => window.removeEventListener(CONSENT_OPEN_EVENT, reopen)
  }, [])

  if (!hydrated) return null
  if (decided && !open) return null

  return (
    <div
      role="dialog"
      aria-modal="false"
      aria-label={t('title')}
      className="fixed inset-x-0 bottom-0 z-[70] border-t px-4 py-4 sm:px-6"
      style={{ borderColor: 'var(--border)', backgroundColor: 'var(--card)' }}
    >
      <div className="max-w-3xl mx-auto flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
        <div className="text-sm" style={{ color: 'var(--muted-fg)' }}>
          <p className="font-medium" style={{ color: 'var(--fg)' }}>{t('title')}</p>
          <p className="mt-1">
            {t('body')}{' '}
            <Link href="/privacy" className="underline hover:text-[var(--fg)] transition-colors">
              {t('learnMore')}
            </Link>
          </p>
        </div>
        <div className="flex flex-col gap-2 sm:flex-row sm:shrink-0">
          <button
            type="button"
            onClick={() => choose({ analytics: false, marketing: false })}
            className="px-4 py-2 rounded text-sm font-medium border transition-opacity hover:opacity-80"
            style={{ borderColor: 'var(--border)', color: 'var(--fg)' }}
          >
            {t('essentialOnly')}
          </button>
          <button
            type="button"
            onClick={() => choose({ analytics: true, marketing: true })}
            className="px-4 py-2 rounded text-sm font-semibold transition-opacity hover:opacity-80"
            style={{ backgroundColor: 'var(--accent)', color: 'black' }}
          >
            {t('acceptAll')}
          </button>
        </div>
      </div>
    </div>
  )
}

/**
 * Bottone che riapre le preferenze. Vive nel footer perche' il consenso deve
 * essere revocabile con la stessa facilita' con cui e' stato dato.
 */
export function ConsentSettingsButton() {
  const t = useTranslations('consent')

  return (
    <button
      type="button"
      onClick={() => window.dispatchEvent(new CustomEvent(CONSENT_OPEN_EVENT))}
      className="hover:text-[var(--fg)] transition-colors"
    >
      {t('settings')}
    </button>
  )
}
