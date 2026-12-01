/* eslint-disable @next/next/no-img-element */
import type { Metadata } from 'next'
import { notFound } from 'next/navigation'
import { getTranslations } from 'next-intl/server'
import { getProductBySlug } from '@/lib/cms'
import { INFINITY_DEFAULT_FINISH_ID, INFINITY_FINISHES, INFINITY_FORMATS, infinityDeliveryDays, infinityFormatPrice, infinityParts, infinityPriceList } from '@/lib/infinity-kit'
import { formatMoneyCents } from '@/lib/money'
import { AssemblyPlayer } from './AssemblyPlayer'
import { FilmPlayer } from './FilmPlayer'
import { HeroScroll } from './HeroScroll'
import { SkinTurn } from './SkinTurn'
import { Stage3D } from './Stage3D'
import { InfinityConfigurator } from './InfinityConfigurator'
import { InfinityParts } from './InfinityParts'
import './infinity-preview.css'
import './skin-studio.css'
import './ogiva-preview.css'
import './scroll-hero.css'
import './editorial.css'

export const dynamic = 'force-dynamic'
const BASE = 'https://thefoolishbutcher.com'
const LOCALES = ['it', 'en', 'fr', 'es', 'de'] as const
/** Open Graph vuole lingua_TERRITORIO; il resto del sito passa il locale nudo. */
const OG_LOCALES: Record<string, string> = { it: 'it_IT', en: 'en_US', fr: 'fr_FR', es: 'es_ES', de: 'de_DE' }

/**
 * Ogni lingua ha la sua landing con canonical proprio e hreflang reciproci: il testo
 * editoriale vive in `messages/<locale>.json` sotto `infinity`, non in questo file.
 */
export async function generateMetadata({ params }: { params: Promise<{ locale: string }> }): Promise<Metadata> {
  const { locale } = await params
  const t = await getTranslations({ locale, namespace: 'infinity.meta' })
  const languages = Object.fromEntries(LOCALES.map(item => [item, `${BASE}/${item}/infinity`]))
  return {
    title: t('title'),
    description: t('description'),
    alternates: {
      canonical: `${BASE}/${locale}/infinity`,
      languages: { ...languages, 'x-default': `${BASE}/it/infinity` },
    },
    openGraph: {
      type: 'website',
      siteName: 'The Foolish Butcher',
      url: `${BASE}/${locale}/infinity`,
      locale: OG_LOCALES[locale] ?? locale,
      title: t('title'),
      description: t('description'),
      images: [{ url: '/infinity/sala.webp', width: 980, height: 1009, alt: t('title') }],
    },
  }
}

export default async function InfinityPage({ params }: { params: Promise<{ locale: string }> }) {
  const { locale } = await params
  const t = await getTranslations({ locale, namespace: 'infinity' })
  const product = await getProductBySlug('foolish-infinity', locale)
  if (!product || product.unlisted || product.active === false) notFound()

  const A = '/infinity'
  const money = (cents: number) => `${formatMoneyCents(locale, cents)}€`
  const forms = Object.values(INFINITY_FORMATS).map(form => ({ ...form, note: t(`formats.${form.id}`), price: infinityFormatPrice(product, form.id) }))
  const priceList = infinityPriceList(product)
  const parts = infinityParts(product)
  const delivery = infinityDeliveryDays(product)
  const finishes = Object.values(INFINITY_FINISHES).map(finish => ({ ...finish, label: t(`finishes.${finish.id}`) }))
  return <><div className="infinity-page">
    <main>
      <section className="scroll-hero" aria-labelledby="title"><div className="scroll-hero-sticky">
        <div className="scroll-hero-art" role="group" aria-label={t('hero.artLabel')}><div className="scroll-hero-visual"><img className="scroll-hero-poster" src={`${A}/hero-pelle.webp`} width={1000} height={840} fetchPriority="high" alt={t('hero.posterAlt')} /><HeroScroll /></div><figure className="scroll-hero-final"><img src={`${A}/hero-quadro.webp`} width={960} height={720} loading="lazy" alt={t('hero.finalAlt')} /><figcaption>{t('hero.finalCaption')}</figcaption></figure></div>
        <div className="scroll-hero-controls"><span className="scroll-cue" aria-hidden="true">{t('hero.cue')}</span><a className="cta scroll-hero-skip" href="#componi">{t('hero.skip')}</a></div>
      </div></section>
      <div className="chapter scroll-hero-copy editorial-pause">
        <p className="infinity-signature">
          <svg aria-hidden="true" viewBox="0 0 32 16" fill="none"><path d="M16 8c-3-3.5-5-5.5-8-5.5a5.5 5.5 0 0 0 0 11c3 0 5-2 8-5.5s5-5.5 8-5.5a5.5 5.5 0 0 1 0 11c-3 0-5-2-8-5.5Z" stroke="currentColor" strokeWidth="1.4" strokeLinecap="round" strokeLinejoin="round"/></svg>
          <span>INFINITY</span>
        </p>
        <h1 id="title">{t('hero.title')}</h1>
        <p>{t('hero.body')}</p>
      </div>
      <section className="chapter skin-studio" aria-labelledby="gesto"><div className="skin-lead"><div className="skin-description"><h2 id="gesto">{t('matter.title')}</h2><p className="intro">{t('matter.body')}</p></div><figure className="skin-matter"><video controls playsInline preload="none" width={720} height={1280} poster={`${A}/pelle-dal-vivo-v1.webp`} aria-label={t('matter.videoLabel')} aria-describedby="skin-matter-note"><source src={`${A}/pelle-dal-vivo-v1.mp4`} type="video/mp4"/></video><figcaption id="skin-matter-note">{t('matter.videoCaption')}</figcaption></figure></div><details className="editorial-disclosure skin-details"><summary>{t('matter.detail')}</summary><div className="skin-inspection"><SkinTurn/><figure className="skin-joint"><img loading="lazy" src={`${A}/incastro.webp`} width={900} height={506} alt={t('matter.jointAlt')}/><figcaption>{t('matter.jointCaption')}</figcaption></figure></div><p className="caption">{t('matter.skinSize')}</p></details></section>
      <section className="chapter film gallery-chapter" aria-labelledby="sala-title"><h2 id="sala-title">{t('gallery.title')}</h2><figure className="scroll-gallery"><img src={`${A}/sala.webp`} srcSet={`${A}/sala-mobile.webp 560w, ${A}/sala.webp 980w`} sizes="(min-width: 1025px) and (min-height: 650px) min(960px, 76svh), min(960px, calc(100vw - 24px))" width={980} height={1009} loading="lazy" alt={t('gallery.imageAlt')}/><figcaption>{t('gallery.caption')}</figcaption></figure><FilmPlayer/><noscript><a className="gallery-film-link" href={`${A}/sala-infinity.mp4`}>{t('gallery.filmNoscript')}</a></noscript></section>
      <section className="chapter" id="componi" aria-labelledby="studio" tabIndex={-1}><h2 id="studio">{t('builder.title')}</h2><p className="intro">{t('builder.intro')} <a className="infinity-price-link" href="#prezzi">{t('builder.priceLink')}</a></p>
        <fieldset id="sizes"><legend className="builder-legend">{t('builder.legend')}</legend>
          <input type="radio" name="layout" value="1,1" id="single" aria-describedby="kit-price-single" defaultChecked/><input type="radio" name="layout" value="3,1" id="long" aria-describedby="kit-price-long"/><input type="radio" name="layout" value="2,2" id="square" aria-describedby="kit-price-square"/><input type="radio" name="layout" value="3,2" id="wide" aria-describedby="kit-price-wide"/><input type="radio" name="layout" value="3,3" id="grid" aria-describedby="kit-price-grid"/>
          {finishes.map(finish => <input key={finish.id} type="radio" name="frame-color" id={`frame-${finish.id}`} value={finish.id} defaultChecked={finish.id === INFINITY_DEFAULT_FINISH_ID}/>)}
          <div className="options builder-formats" role="group" aria-labelledby="formats-label"><span id="formats-label" className="builder-control-title">{t('builder.formatsLabel')}</span>{forms.map(form => <label key={form.id} htmlFor={form.id}><b>{form.cells}</b><span>{form.note.split(' · ')[0]}</span></label>)}</div>
          <div className="frame-colors" role="group" aria-labelledby="frame-color-label"><span id="frame-color-label">{t('builder.finishLabel')}</span>{finishes.map(finish => <label key={finish.id} className={`swatch-${finish.id}`} htmlFor={`frame-${finish.id}`}><i aria-hidden="true"/>{finish.label}</label>)}</div>
          <div className="stage" id="stage" data-mode="static">{forms.map(form => <figure key={form.id} className={`p-${form.id}`}>{finishes.map(finish => <img key={finish.id} className={`frame-render frame-${finish.id}`} loading="lazy" src={`${A}/${form.imageBase}-${finish.assetColor}.webp`} width={940} height={575} alt={finish.assetIndicative ? t('builder.renderAltIndicative', { cells: form.cells, finish: finish.label }) : t('builder.renderAlt', { cells: form.cells, finish: finish.label })}/>)}<figcaption className="kit-caption"><span>{form.note}</span><span className="kit-price" id={`kit-price-${form.id}`}>{t('builder.kitComplete')} <strong>{form.price.consistent && form.price.priceCents !== null ? money(form.price.priceCents) : t('builder.priceUnavailable')}</strong></span></figcaption></figure>)}<div id="canvas" hidden tabIndex={0} aria-label={t('builder.canvasLabel')}/></div>
          <Stage3D/><InfinityConfigurator product={product} locale={locale}/>
        </fieldset><p className="caption">{t('builder.caption')}</p>
        {delivery && <p className="infinity-delivery-promise">{t(locale === 'it' ? 'delivery.promiseItaly' : 'delivery.promise', { productionDays: delivery.productionDays, transitDays: delivery.transitDays })}</p>}
        <section className="infinity-price-list" id="prezzi" aria-labelledby="prezzi-titolo" tabIndex={-1}>
          <h3 id="prezzi-titolo">{t('prices.title')}</h3>
          <div className="infinity-price-columns">
            <div>
              <h4>{t('prices.kits')}</h4>
              <p>{t('prices.kitsNote')}</p>
              <dl aria-label={t('prices.kitsListLabel')}>
                {priceList.map(row => <div key={row.id}><dt>{t(`formats.${row.id}`)}</dt><dd>{row.priceCents === null ? t('builder.priceUnavailable') : money(row.priceCents)}</dd></div>)}
              </dl>
            </div>
            <div>
              <h4>{t('prices.parts')}</h4>
              <p>{t('prices.partsNote')}</p>
              {parts.length
                ? <InfinityParts product={product} parts={parts} locale={locale} />
                : <p className="infinity-price-pending">{t('prices.pending')}</p>}
            </div>
          </div>
        </section>
        <details className="kit-contents"><summary>{t('kit.summary')}</summary><p>{t('kit.body')}</p><dl><div><dt>{t('kit.sixLabel')}</dt><dd>{t('kit.sixDetail')}</dd></div><div><dt>{t('kit.nineLabel')}</dt><dd>{t('kit.nineDetail')}</dd></div></dl></details>
        <details className="editorial-disclosure assembly-details" id="montaggio"><summary>{t('assembly.summary')}</summary><div className="ogiva-assembly"><div><ol><li><b>{t('assembly.step1Title')}</b> {t('assembly.step1Body')}</li><li><b>{t('assembly.step2Title')}</b> {t('assembly.step2Body')}</li><li><b>{t('assembly.step3Title')}</b> {t('assembly.step3Body')}</li></ol><AssemblyPlayer/><p className="caption">{t('assembly.caption')}</p></div><figure><img src={`${A}/ogiva-esploso.webp`} loading="lazy" width={980} height={551} alt={t('assembly.explodedAlt')}/></figure></div></details>
      </section>
    </main><footer className="infinity-footer">{t('footer')}</footer>
  </div></>
}
