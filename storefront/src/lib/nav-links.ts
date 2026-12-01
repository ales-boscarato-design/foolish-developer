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
 * «FOOLISH INFINITY» esiste solo nella landing italiana: `/en|de|fr|es/infinity`
 * rimandano a `/it/infinity` (redirect nel page.tsx della landing) e in futuro altre
 * lingue avranno una landing propria. Finche' quella landing non esiste, la voce entra
 * solo nel menu italiano: nessun link verso una pagina che non parla la lingua del menu.
 */
export const INFINITY_NAV_LOCALE = 'it'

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
 * Menu per la lingua corrente. In italiano INFINITY si inserisce subito dopo PMU, cosi'
 * Tattoo e PMU restano le prime due voci e Laboratorio mantiene la sua etichetta e il suo
 * comportamento; nelle altre lingue la lista resta identica a quella storica.
 */
export function navLinksFor(locale: string): NavLink[] {
  const links = [...BASE_NAV_LINKS]
  if (locale !== INFINITY_NAV_LOCALE) return links
  return [links[0], links[1], INFINITY_NAV_LINK, ...links.slice(2)]
}
