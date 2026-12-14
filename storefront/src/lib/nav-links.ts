/**
 * Voci del menu principale condiviso (desktop e drawer mobile).
 *
 * La lista sta qui, fuori da `Nav.tsx`, perche' la regola «questa voce dove appare» deve
 * essere verificabile senza montare il componente client (framer-motion, carrello,
 * next-intl). `Nav` disegna, questo modulo decide.
 */

export type NavLabelKey = 'tattoo' | 'pmu' | 'infinity' | 'laboratorio'

export interface NavLink {
  /** Percorso senza prefisso di lingua: lo aggiunge il `Link` di next-intl. */
  readonly href: string
  readonly labelKey: NavLabelKey
  /** Evidenzia la voce con il colore «limited». Riservato alla voce Premium. */
  readonly accent: boolean
}

/**
 * «FOOLISH INFINITY» ha una landing propria in ognuna delle cinque lingue
 * (`/it|en|fr|es|de/infinity`): la voce entra nel menu di tutte, subito dopo PMU.
 * La lista resta qui, fuori da `Nav.tsx`, perche' la regola «questa voce dove appare»
 * deve essere verificabile senza montare il componente client.
 */
export const INFINITY_NAV_LOCALES = ['it', 'en', 'fr', 'es', 'de'] as const

/** Le vie storiche del menu: restano le prime due, nell'ordine in cui sono sempre state. */
export const BASE_NAV_LINKS: readonly NavLink[] = [
  { href: '/tattoo', labelKey: 'tattoo', accent: false },
  { href: '/pmu', labelKey: 'pmu', accent: false },
  { href: '/laboratorio', labelKey: 'laboratorio', accent: false },
]

export const INFINITY_NAV_LINK: NavLink = {
  href: '/infinity',
  labelKey: 'infinity',
  accent: false,
}

/**
 * Menu per la lingua corrente. In tutte le lingue INFINITY si inserisce subito dopo PMU,
 * cosi' Tattoo e PMU restano le prime due voci e Laboratorio mantiene la sua etichetta e
 * il suo comportamento.
 */
export function navLinksFor(locale: string): NavLink[] {
  const links = [...BASE_NAV_LINKS]
  if (!INFINITY_NAV_LOCALES.includes(locale as (typeof INFINITY_NAV_LOCALES)[number])) return links
  return [links[0], links[1], INFINITY_NAV_LINK, ...links.slice(2)]
}
