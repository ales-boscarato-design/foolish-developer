import type { NextConfig } from 'next'
import createNextIntlPlugin from 'next-intl/plugin'
import { INFINITY_LANDING_PATH, INFINITY_PRODUCT_SLUG, productCardHref } from './src/lib/infinity-route'

const withNextIntl = createNextIntlPlugin('./src/i18n/request.ts')
const umamiUrl = process.env.NEXT_PUBLIC_UMAMI_URL ?? 'https://umami-production-1ebb.up.railway.app'

const securityHeaders = [
  { key: 'X-Content-Type-Options', value: 'nosniff' },
  { key: 'X-Frame-Options', value: 'DENY' },
  { key: 'X-XSS-Protection', value: '1; mode=block' },
  { key: 'Referrer-Policy', value: 'strict-origin-when-cross-origin' },
  { key: 'Permissions-Policy', value: 'camera=(), microphone=(), geolocation=()' },
  {
    key: 'Strict-Transport-Security',
    value: 'max-age=63072000; includeSubDomains; preload',
  },
  {
    key: 'Content-Security-Policy',
    value: [
      "default-src 'self'",
      // `connect.facebook.net` serve il pixel Meta (fbevents.js) e parte SOLO
      // dopo il consenso marketing: senza consenso il tag non viene emesso e
      // questa voce resta inutilizzata. `www.facebook.com` riceve i beacon
      // `/tr/` come immagine e come fetch.
      `script-src 'self' 'unsafe-inline' https://js.stripe.com https://connect.facebook.net ${umamiUrl}`,
      "style-src 'self' 'unsafe-inline'",
      "img-src 'self' data: blob: https://*.stripe.com https://*.railway.app https://www.facebook.com https://connect.facebook.net",
      "font-src 'self'",
      "frame-src https://js.stripe.com https://hooks.stripe.com",
      `connect-src 'self' https://api.stripe.com https://t.me https://www.facebook.com https://connect.facebook.net ${umamiUrl}`,
    ].join('; '),
  },
]

const LOCALES = ['it', 'en', 'fr', 'es', 'de']

const nextConfig: NextConfig = {
  output: 'standalone',
  experimental: {
    serverActions: {
      allowedOrigins: ['thefoolishbutcher.com', 'www.thefoolishbutcher.com'],
    },
  },
  // Le immagini CMS sono proxiate via /cms-media/* (Route Handler) — path locale, no remotePatterns necessari
  images: {
    remotePatterns: [
      { protocol: 'http', hostname: 'localhost', port: '3001' },
    ],
  },
  async redirects() {
    // Keep saved links and campaign query strings, but let the landing handle all purchases.
    // Temporary while Infinity uses the configurator as its only sales page.
    const infinityRedirects = [
      { source: `/prodotto/${INFINITY_PRODUCT_SLUG}`, destination: INFINITY_LANDING_PATH, permanent: false },
      ...LOCALES.map((locale) => ({
        source: `/${locale}/prodotto/${INFINITY_PRODUCT_SLUG}`,
        destination: productCardHref(INFINITY_PRODUCT_SLUG, locale),
        permanent: false,
      })),
    ]
    // Il mondo SEBO non e' piu' un ingresso del sito: il laboratorio del Pellaio e' l'unico.
    // Un redirect esplicito per lingua (niente pattern generici), 301 come chiesto: con
    // `permanent: true` Next servirebbe 308, quindi lo status e' dichiarato.
    const seboRedirects = LOCALES.map((locale) => ({
      source: `/${locale}/sebo`,
      destination: `/${locale}/laboratorio`,
      statusCode: 301,
    }))
    const frankRedirects = LOCALES.map((locale) => ({
      source: `/${locale}/frank`,
      destination: `/${locale}/laboratorio`,
      permanent: true,
    }))
    // Old WooCommerce / WordPress URLs
    const legacyRedirects = [
      // Shop / product listings
      { source: '/shop',         destination: '/it/',      permanent: true },
      { source: '/it/products',  destination: '/it/',      permanent: true },
      { source: '/en/products',  destination: '/en/',      permanent: true },
      // Virtual WooCommerce product (spedizione gratuita, non reale)
      { source: '/it/product/free-shipping-ita', destination: '/it/', permanent: true },
      { source: '/en/product/free-shipping-ita', destination: '/en/', permanent: true },
      // Contact page
      { source: '/en/contact',       destination: '/en/contatti', permanent: true },
      { source: '/en/pages/contact', destination: '/en/contatti', permanent: true },
      { source: '/it/contact',       destination: '/it/contatti', permanent: true },
      { source: '/de/contact',       destination: '/de/contatti', permanent: true },
      { source: '/fr/contact',       destination: '/fr/contatti', permanent: true },
      { source: '/es/contact',       destination: '/es/contatti', permanent: true },
      // About / chi siamo (non esiste nel nuovo sito)
      { source: '/en/about', destination: '/en/', permanent: true },
      { source: '/it/about', destination: '/it/', permanent: true },
      // Legacy Shopify collections (no locale prefix on old Shopify store)
      { source: '/collections/:slug*', destination: '/it/', permanent: true },
      // Legacy Shopify product URLs → new prodotto routes
      { source: '/products/duoskin',  destination: '/it/prodotto/t-sheet-duoskin', permanent: true },
      { source: '/products/:slug',    destination: '/it/', permanent: true },
      // Legacy Shopify blog
      { source: '/blogs/:path*', destination: '/it/', permanent: true },
      // Legacy Shopify pages
      { source: '/pages/:slug', destination: '/it/', permanent: true },
      // Legacy product lines (old landing pages)
      ...LOCALES.map((locale) => ({
        source: `/${locale}/duoskin`,
        destination: `/${locale}/prodotto/t-sheet-duoskin`,
        permanent: true,
      })),
      ...LOCALES.map((locale) => ({
        source: `/${locale}/woodskin`,
        destination: `/${locale}/`,
        permanent: true,
      })),
    ]

    // Old WooCommerce product-category URLs
    const productCategoryRedirects = LOCALES.flatMap((locale) => [
      {
        source: `/${locale}/product-category/negozio/tattoo`,
        destination: `/${locale}/tattoo`,
        permanent: true,
      },
      {
        source: `/${locale}/product-category/negozio/pmu`,
        destination: `/${locale}/pmu`,
        permanent: true,
      },
      {
        source: `/${locale}/product-category/:path*`,
        destination: `/${locale}/`,
        permanent: true,
      },
    ])

    // Area personale e magic link ritirati il 14/12/2026: i vecchi link
    // (email, segnalibri) tornano alla home invece di dare 404.
    const accountRedirects = [
      { source: '/account', destination: '/', permanent: false },
      { source: '/account/:path*', destination: '/', permanent: false },
      ...LOCALES.flatMap((locale) => [
        { source: `/${locale}/account`, destination: `/${locale}/`, permanent: false },
        { source: `/${locale}/account/:path*`, destination: `/${locale}/`, permanent: false },
      ]),
    ]

    return [...seboRedirects, ...infinityRedirects, ...frankRedirects, ...legacyRedirects, ...productCategoryRedirects, ...accountRedirects]
  },
  async headers() {
    return [
      {
        source: '/(.*)',
        headers: securityHeaders,
      },
      {
        // The affiliate stats page carries its access token in the query string:
        // keep it out of search indexes, shared caches, and Referer leakage.
        source: '/:locale/a/:slug/stats',
        headers: [
          { key: 'Cache-Control', value: 'no-store, max-age=0' },
          { key: 'X-Robots-Tag', value: 'noindex, nofollow, noarchive' },
          { key: 'Referrer-Policy', value: 'no-referrer' },
        ],
      },
    ]
  },
}

export default withNextIntl(nextConfig)
