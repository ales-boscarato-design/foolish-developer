/** Infinity keeps its catalog record, but has one customer-facing purchase page. */
export const INFINITY_PRODUCT_SLUG = 'foolish-infinity'
export const INFINITY_LANDING_PATH = '/infinity'

export function productCardHref(slug: string, locale: string): string {
  return slug === INFINITY_PRODUCT_SLUG
    ? `/${locale}${INFINITY_LANDING_PATH}`
    : `/prodotto/${slug}`
}
