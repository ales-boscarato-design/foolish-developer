/** Infinity keeps its catalog record, but has one customer-facing purchase page. */
export const INFINITY_PRODUCT_SLUG = 'foolish-infinity'
export const INFINITY_LANDING_PATH = '/infinity'

/** Infinity already has its own teaser on the home; spare parts must not set its teaser price. */
export function homeCollectionProducts<T extends { slug: string }>(products: readonly T[]): T[] {
  return products.filter(product => product.slug !== INFINITY_PRODUCT_SLUG)
}

export function productCardHref(slug: string, locale: string): string {
  return slug === INFINITY_PRODUCT_SLUG
    ? `/${locale}${INFINITY_LANDING_PATH}`
    : `/prodotto/${slug}`
}
