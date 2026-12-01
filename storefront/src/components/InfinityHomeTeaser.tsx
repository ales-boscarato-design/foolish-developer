import Script from 'next/script'
import { createElement } from 'react'
import { getTranslations } from 'next-intl/server'
import './infinity-home-teaser.css'

/**
 * Teaser della home: server component localizzato. Il testo vive in
 * `messages/<locale>.json` sotto `infinity.teaser`; il link punta alla landing della
 * stessa lingua, il poster statico e il caricamento differito restano invariati.
 */
export async function InfinityHomeTeaser({ locale }: { locale: string }) {
  const t = await getTranslations({ locale, namespace: 'infinity.teaser' })
  return createElement('foolish-home-motion', { className: 'infinity-home-motion' }, (
    <section className="infinity-home" aria-labelledby="infinity-home-title" data-infinity-home data-motion="poster">
      <div className="infinity-home-inner">
        <div className="infinity-home-copy">
          <p className="infinity-home-kicker">{t('kicker')}</p>
          <h2 id="infinity-home-title">{t('titleStart')}<br/>{t('titleEnd')}</h2>
          <p className="infinity-home-description">{t('body')}</p>
          <a className="infinity-home-cta" href={`/${locale}/infinity`}>
            {t('cta')} <span aria-hidden="true">↗</span>
          </a>
        </div>
        <figure className="infinity-home-surface" data-infinity-surface>
          {/* A static, same-size poster is required even if WebGL or JS is unavailable. */}
          {/* eslint-disable-next-line @next/next/no-img-element */}
          <img src="/infinity-home/home-poster.webp" width="720" height="450" loading="lazy" decoding="async" alt={t('posterAlt')} />
        </figure>
      </div>
      <Script src="/infinity-home/home-scroll.mjs" type="module" strategy="afterInteractive" />
    </section>
  ))
}
