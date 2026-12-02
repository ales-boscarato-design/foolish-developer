import type { Metadata, Viewport } from 'next'
import Script from 'next/script'
import '../globals.css'
import { NavWrapper } from '@/components/NavWrapper'
import { CartProvider } from '@/components/CartProvider'
import { FluidCanvas } from '@/components/FluidCanvas'
import { SmoothScrollProvider } from '@/components/SmoothScrollProvider'
import { NextIntlClientProvider } from 'next-intl'
import { getMessages } from 'next-intl/server'
import { routing } from '@/i18n/routing'
import { notFound } from 'next/navigation'
import { Footer } from '@/components/Footer'
import { SupportChat } from '@/components/SupportChat'
import { PromoBar } from '@/components/PromoBar'
import { MetaPixel } from '@/components/MetaPixel'
import { ConsentBanner } from '@/components/ConsentBanner'

const BASE_URL = 'https://thefoolishbutcher.com'

const descriptions: Record<string, string> = {
  it: 'Pelle sintetica fatta a mano in Italia. Ogni foglio è unico — esattamente come la pelle dei tuoi clienti.',
  en: 'Handmade synthetic practice skin from Italy. Every sheet is unique — just like the skin of your clients.',
  fr: 'Peau synthétique artisanale faite main en Italie. Chaque feuille est unique — comme la peau de vos clients.',
  es: 'Piel sintética artesanal hecha a mano en Italia. Cada hoja es única — igual que la piel de tus clientes.',
  de: 'Handgefertigte synthetische Übungshaut aus Italien. Jedes Blatt ist einzigartig — genau wie die Haut deiner Kunden.',
}

const fontPreloads = [
  '/fonts/google/1b99372b3eaef0c8-s.p.1gsd1jahc5dg_.woff2',
  '/fonts/google/8bd76523131fa0fc-s.p.1pvupmngxrt5z.woff2',
  '/fonts/google/01e4147cff8141ee-s.p.3huc2loe0ie8a.woff2',
]

export async function generateMetadata({
  params,
}: {
  params: Promise<{ locale: string }>
}): Promise<Metadata> {
  const { locale } = await params
  return {
    metadataBase: new URL(BASE_URL),
    title: {
      default: 'The Foolish Butcher — Pelle sintetica artigianale per tattoo e PMU',
      template: '%s | The Foolish Butcher',
    },
    description: descriptions[locale] ?? descriptions.it,
    openGraph: {
      siteName: 'The Foolish Butcher',
      type: 'website',
      locale,
    },
    icons: {
      icon: '/favicon.ico',
      apple: '/apple-touch-icon.png',
    },
    robots: { index: true, follow: true },
    twitter: {
      card: 'summary_large_image',
      site: '@thefoolishbutcher',
      creator: '@thefoolishbutcher',
    },
  }
}

export const viewport: Viewport = {
  width: 'device-width',
  initialScale: 1,
  themeColor: '#0d0d0d',
}

export default async function LocaleLayout({
  children,
  params,
}: {
  children: React.ReactNode
  params: Promise<{ locale: string }>
}) {
  const { locale } = await params

  if (!routing.locales.includes(locale as (typeof routing.locales)[number])) notFound()

  const messages = await getMessages()

  return (
    <html lang={locale} suppressHydrationWarning>
      <head>
        {fontPreloads.map((href) => (
          <link key={href} rel="preload" href={href} as="font" type="font/woff2" crossOrigin="anonymous" />
        ))}
      </head>
      <body className="min-h-screen flex flex-col" suppressHydrationWarning>
        {process.env.NEXT_PUBLIC_UMAMI_WEBSITE_ID && (
          <Script
            src={`${process.env.NEXT_PUBLIC_UMAMI_URL ?? 'https://analytics.thefoolishbutcher.com'}/script.js`}
            data-website-id={process.env.NEXT_PUBLIC_UMAMI_WEBSITE_ID}
            strategy="afterInteractive"
          />
        )}
        <SmoothScrollProvider>
          <NextIntlClientProvider messages={messages}>
            <CartProvider>
              <FluidCanvas />
              <PromoBar />
              <NavWrapper />
              <main className="flex-1">{children}</main>
              <Footer />
              {/* La chat compare solo quando la chiave del provider esiste: la rotta
                  risponde 503 senza, e un widget che apre e dice «non disponibile»
                  è peggio di nessun widget. Il flag è letto qui, lato server. */}
              <SupportChat locale={locale} enabled={Boolean(process.env.DEEPSEEK_API_KEY)} />
              {/* Il pixel esiste solo con il consenso marketing: il componente
                  non renderizza nulla finche' il visitatore non ha scelto. */}
              <MetaPixel pixelId={process.env.NEXT_PUBLIC_META_PIXEL_ID} />
              <ConsentBanner />
            </CartProvider>
          </NextIntlClientProvider>
        </SmoothScrollProvider>
      </body>
    </html>
  )
}
