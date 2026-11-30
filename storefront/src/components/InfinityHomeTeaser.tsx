import Script from 'next/script'
import { createElement } from 'react'
import './infinity-home-teaser.css'

export function InfinityHomeTeaser({ href = '/it/infinity' }: { href?: string }) {
  return createElement('foolish-home-motion', { className: 'infinity-home-motion' }, (
    <section className="infinity-home" aria-labelledby="infinity-home-title" data-infinity-home data-motion="poster">
      <div className="infinity-home-inner">
        <div className="infinity-home-copy">
          <p className="infinity-home-kicker">FOOLISH INFINITY</p>
          <h2 id="infinity-home-title">Parti da una pelle.<br/>Continua il disegno.</h2>
          <p className="infinity-home-description">Unisci più pelli e dai al tatuaggio lo spazio che ti serve.</p>
          <a className="infinity-home-cta" href={href}>
            Scopri FOOLISH INFINITY <span aria-hidden="true">↗</span>
          </a>
        </div>
        <figure className="infinity-home-surface" data-infinity-surface>
          {/* A static, same-size poster is required even if WebGL or JS is unavailable. */}
          {/* eslint-disable-next-line @next/next/no-img-element */}
          <img src="/infinity-home/home-poster.webp" width="720" height="450" loading="lazy" decoding="async" alt="Una pelle FOOLISH INFINITY con i bordi a incastro" />
        </figure>
      </div>
      <Script src="/infinity-home/home-scroll.mjs" type="module" strategy="afterInteractive" />
    </section>
  ))
}
