/* eslint-disable @next/next/no-img-element */
import type { Metadata } from 'next'
import { notFound, redirect } from 'next/navigation'
import { getProductBySlug } from '@/lib/cms'
import { INFINITY_DEFAULT_FINISH_ID, INFINITY_FINISHES, INFINITY_FORMATS, infinityFormatPrice, infinityParts, infinityPriceList } from '@/lib/infinity-kit'
import { formatMoneyCents } from '@/lib/money'
import { AssemblyPlayer } from './AssemblyPlayer'
import { FilmPlayer } from './FilmPlayer'
import { HeroScroll } from './HeroScroll'
import { SkinTurn } from './SkinTurn'
import { Stage3D } from './Stage3D'
import { InfinityConfigurator } from './InfinityConfigurator'
import './infinity-preview.css'
import './skin-studio.css'
import './ogiva-preview.css'
import './scroll-hero.css'
import './editorial.css'

export const dynamic = 'force-dynamic'
const BASE = 'https://thefoolishbutcher.com'

export async function generateMetadata(): Promise<Metadata> {
  return { title: 'FOOLISH INFINITY — Kit tela componibile', description: 'Puoi iniziare senza sapere dove finirà il disegno. Comincia a tatuare su una pelle FOOLISH.', alternates: { canonical: `${BASE}/it/infinity` } }
}

export default async function InfinityPage({ params }: { params: Promise<{ locale: string }> }) {
  const { locale } = await params
  if (locale !== 'it') redirect('/it/infinity')
  const product = await getProductBySlug('foolish-infinity', locale)
  if (!product || product.unlisted || product.active === false) notFound()

  const A = '/infinity'
  const forms = Object.values(INFINITY_FORMATS).map(form => ({ ...form, price: infinityFormatPrice(product, form.id) }))
  const priceList = infinityPriceList(product)
  const parts = infinityParts(product)
  const finishes = Object.values(INFINITY_FINISHES)
  return <><div className="infinity-page">
    <main>
      <section className="scroll-hero" aria-labelledby="title"><div className="scroll-hero-sticky">
        <header className="scroll-hero-brand"><img src={`${A}/hero-foolish.webp`} width={148} height={101} alt="FOOLISH" /><span className="brand">INFINITY</span></header>
        <div className="scroll-hero-art" role="group" aria-label="Dalla pelle alla cornice Ogiva"><div className="scroll-hero-visual"><img className="scroll-hero-poster" src={`${A}/hero-pelle.webp`} width={1000} height={840} fetchPriority="high" alt="Pelle FOOLISH rosata da sola, in luce radente" /><HeroScroll /></div><figure className="scroll-hero-final"><img src={`${A}/hero-quadro.webp`} width={960} height={720} loading="lazy" alt="La stessa pelle montata nella cornice Ogiva grafite" /><figcaption>Con cornice Ogiva</figcaption></figure></div>
        <div className="scroll-hero-controls"><span className="scroll-cue" aria-hidden="true">Scorri per vedere come prende forma</span><a className="cta scroll-hero-skip" href="#componi">Vai a «Componi la tua tela»</a></div>
      </div></section>
      <div className="chapter scroll-hero-copy editorial-pause"><h1 id="title">Puoi iniziare senza sapere dove finirà il disegno.</h1><p>Comincia a tatuare su una pelle FOOLISH. Quando il disegno chiede spazio, unisci un’altra pelle e continua.</p></div>
      <section className="chapter skin-studio" aria-labelledby="gesto"><div className="skin-lead"><div className="skin-description"><h2 id="gesto">La pelle, da vicino.</h2><p className="intro">Il silicone è opaco e ha una grana fine. Guarda come la pelle si piega tra le dita e come si distende quando la mano la lascia.</p></div><figure className="skin-matter"><video controls playsInline preload="none" width={720} height={1280} poster={`${A}/pelle-dal-vivo-v1.webp`} aria-label="Una mano piega e distende la pelle FOOLISH INFINITY" aria-describedby="skin-matter-note"><source src={`${A}/pelle-dal-vivo-v1.mp4`} type="video/mp4"/></video><figcaption id="skin-matter-note">Ripresa reale · 16 s · senza audio</figcaption></figure></div><details className="editorial-disclosure skin-details"><summary>Gira la pelle, guarda come si unisce</summary><div className="skin-inspection"><SkinTurn/><figure className="skin-joint"><img loading="lazy" src={`${A}/incastro.webp`} width={900} height={506} alt="Due pelli FOOLISH prima di unirsi lungo il bordo"/><figcaption>Le pelli si uniscono lungo il bordo.</figcaption></figure></div><p className="caption">Una pelle misura 15 × 15 cm, con 6 mm di spessore. Il formato non include le sporgenze dei bordi.</p></details></section>
      <section className="chapter film gallery-chapter" aria-labelledby="sala-title"><h2 id="sala-title">Dalla tela alla parete.</h2><figure className="scroll-gallery"><img src={`${A}/sala.webp`} srcSet={`${A}/sala-mobile.webp 560w, ${A}/sala.webp 980w`} sizes="(min-width: 1025px) and (min-height: 650px) min(960px, 76svh), min(960px, calc(100vw - 24px))" width={980} height={1009} loading="lazy" alt="Visualizzazione della Sala Infinity: drago blackwork in una cornice nera"/><figcaption>Sala Infinity · ambientazione 3D</figcaption></figure><FilmPlayer/><noscript><a className="gallery-film-link" href={`${A}/sala-infinity.mp4`}>Apri il film della Sala Infinity</a></noscript></section>
      <section className="chapter" id="componi" aria-labelledby="studio" tabIndex={-1}><h2 id="studio">Componi la tua tela.</h2><p className="intro">Scegli quante pelli unire e la finitura di cornice e basi. <a className="infinity-price-link" href="#prezzi">Vedi tutti i prezzi</a></p>
        <fieldset id="sizes"><legend className="builder-legend">Scegli il formato e la finitura</legend>
          <input type="radio" name="layout" value="1,1" id="single" aria-describedby="kit-price-single" defaultChecked/><input type="radio" name="layout" value="3,1" id="long" aria-describedby="kit-price-long"/><input type="radio" name="layout" value="2,2" id="square" aria-describedby="kit-price-square"/><input type="radio" name="layout" value="3,2" id="wide" aria-describedby="kit-price-wide"/><input type="radio" name="layout" value="3,3" id="grid" aria-describedby="kit-price-grid"/>
          {finishes.map(finish => <input key={finish.id} type="radio" name="frame-color" id={`frame-${finish.id}`} value={finish.id} defaultChecked={finish.id === INFINITY_DEFAULT_FINISH_ID}/>)}
          <div className="options builder-formats" role="group" aria-labelledby="formats-label"><span id="formats-label" className="builder-control-title">Formato</span>{forms.map(form => <label key={form.id} htmlFor={form.id}><b>{form.cells}</b><span>{form.note.split(' · ')[0]}</span></label>)}</div>
          <div className="frame-colors" role="group" aria-labelledby="frame-color-label"><span id="frame-color-label">Finitura di cornice e basi</span>{finishes.map(finish => <label key={finish.id} className={`swatch-${finish.id}`} htmlFor={`frame-${finish.id}`}><i aria-hidden="true"/>{finish.label}</label>)}</div>
          <div className="stage" id="stage" data-mode="static">{forms.map(form => <figure key={form.id} className={`p-${form.id}`}>{finishes.map(finish => finish.assetColor
            ? <img key={finish.id} className={`frame-render frame-${finish.id}`} loading="lazy" src={`${A}/${form.imageBase}-${finish.assetColor}.webp`} width={940} height={575} alt={`${form.cells} con cornice Ogiva: ${finish.label.toLowerCase()}${finish.assetIndicative ? ', immagine indicativa' : ''}`}/>
            : <div key={finish.id} className={`frame-render frame-${finish.id} finish-pending`} role="img" aria-label={`${form.cells} con cornice Ogiva: ${finish.label.toLowerCase()}. Immagine della finitura non ancora disponibile`}><b>{finish.label}</b><span>Immagine della finitura non ancora disponibile</span></div>)}<figcaption className="kit-caption"><span>{form.note}</span><span className="kit-price" id={`kit-price-${form.id}`}>Kit completo <strong>{form.price.consistent && form.price.priceCents !== null ? `${formatMoneyCents('it', form.price.priceCents)}€` : 'Prezzo non disponibile'}</strong></span></figcaption></figure>)}<div id="canvas" hidden tabIndex={0} aria-label="Modello 3D. Usa le frecce per ruotare la vista"/></div>
          <Stage3D/><InfinityConfigurator product={product} locale={locale}/>
        </fieldset><p className="caption">Le misure si riferiscono alla tela senza cornice. La finitura riguarda la cornice e le basi, non la pelle. Sul retro, le basi riprendono la finitura della cornice. Le immagini della cornice sono indicative: per Legno chiaro non c’è ancora una ripresa.</p>
        <section className="infinity-price-list" id="prezzi" aria-labelledby="prezzi-titolo" tabIndex={-1}>
          <h3 id="prezzi-titolo">Prezzi, dai kit ai ricambi</h3>
          <div className="infinity-price-columns">
            <div>
              <h4>Kit completi</h4>
              <p>Pelli con base e una cornice Ogiva per tutta la tela.</p>
              <dl aria-label="Prezzi dei kit completi">
                {priceList.map(row => <div key={row.id}><dt>{row.label}</dt><dd>{row.priceCents === null ? 'Prezzo non disponibile' : `${formatMoneyCents('it', row.priceCents)}€`}</dd></div>)}
              </dl>
            </div>
            <div>
              <h4>Pelle e ricambi</h4>
              <p>La pelle si vende con la sua base. La base sfusa è un ricambio. I fissaggi sono compresi nel prezzo del lato Ogiva.</p>
              {parts.length
                ? <dl aria-label="Prezzi della pelle e dei ricambi">{parts.map(part => <div key={part.id}><dt>{part.label}</dt><dd>{formatMoneyCents('it', part.priceCents)}€</dd></div>)}</dl>
                : <p className="infinity-price-pending">Non ancora in vendita.</p>}
            </div>
          </div>
        </section>
        <details className="kit-contents"><summary>Cosa trovi nel kit</summary><p>Ogni pelle ha una base di supporto. Le basi si uniscono tra loro e una sola cornice circonda tutta la tela.</p><dl><div><dt>6 pelli · 3×2</dt><dd>6 pelli, 6 basi, 10 lati e 4 angoli. Per il montaggio: 20 cassette, 20 perni e 20 chiavi.</dd></div><div><dt>9 pelli · 3×3</dt><dd>9 pelli, 9 basi, 12 lati e 4 angoli. Per il montaggio: 24 cassette, 24 perni e 24 chiavi.</dd></div></dl></details>
        <details className="editorial-disclosure assembly-details" id="montaggio"><summary>Come si monta la cornice Ogiva</summary><div className="ogiva-assembly"><div><ol><li><b>Componi il perimetro.</b> Quattro lati e quattro angoli si uniscono per il formato 1×1.</li><li><b>Posiziona la pelle.</b> Fissa le cassette di appoggio con i perni. Inserisci la pelle, poi le cassette che la trattengono e i relativi perni.</li><li><b>Chiudi dal retro.</b> Inserisci la base da dietro e fai scorrere le chiavi nelle guide.</li></ol><AssemblyPlayer/><p className="caption">Il video mostra come montare una pelle nella cornice. Il fissaggio a parete non è illustrato.</p></div><figure><img src={`${A}/ogiva-esploso.webp`} loading="lazy" width={980} height={551} alt="Cornice Ogiva 1×1 in esploso: lati, angoli, pelle, cassette, perni e basetta"/></figure></div></details>
      </section>
    </main><footer className="infinity-footer">FOOLISH INFINITY · Kit tela componibile</footer>
  </div></>
}
