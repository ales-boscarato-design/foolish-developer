/**
 * Ponte fra una sessione Stripe pagata e l'evento `Purchase` della Conversions
 * API. Vive separato dal webhook per una ragione pratica: la forma dei dati
 * Stripe (nome completo, indirizzo di fatturazione contro indirizzo di
 * spedizione, righe in metadata a blocchi) si puo' provare con un oggetto finto,
 * senza un pagamento vero.
 *
 * Cosa NON si manda: l'IP e lo user agent. In una route handler quel dato e'
 * quello del chiamante, e a chiamare il webhook e' Stripe, non il cliente:
 * spedire l'IP del datacenter di Stripe come "IP del cliente" sporcherebbe
 * l'advanced matching e sarebbe un dato falso. Il pixel browser manda gia' IP e
 * user agent veri per la sua meta' dell'evento.
 */

import { readCheckoutItemsMetadata, type CheckoutMetadataSource } from './checkout-items-metadata'
import { hasSessionMarketingConsent } from './meta-consent'
import {
  sendPurchaseEvent,
  type MetaCapiConfig,
  type MetaLogger,
  type MetaSendResult,
  type MetaUserDataInput,
  type PurchaseLine,
} from './meta-capi'

const DEFAULT_STOREFRONT_URL = 'https://thefoolishbutcher.com'

interface StripeAddressLike {
  city?: string | null
  postal_code?: string | null
  country?: string | null
}

/**
 * Il sottoinsieme della sessione Stripe che serve qui. Dichiararlo invece di
 * prendere `Stripe.Checkout.Session` rende i test leggibili e impedisce di
 * dipendere da campi che la SDK rimuove.
 */
export interface PurchaseSessionLike extends CheckoutMetadataSource {
  amount_total?: number | null
  currency?: string | null
  customer_email?: string | null
  customer_details?: {
    name?: string | null
    email?: string | null
    phone?: string | null
    address?: StripeAddressLike | null
  } | null
  collected_information?: {
    shipping_details?: { address?: StripeAddressLike | null } | null
  } | null
}

/** Righe dell'ordine lette dal formato a blocchi del checkout. */
export function purchaseLinesFromSession(session: PurchaseSessionLike): PurchaseLine[] {
  const read = readCheckoutItemsMetadata(session)
  if (read.status !== 'ok') return []
  return read.items.map((item) => ({
    sku: item.sku,
    quantity: item.qty,
    unitPriceEuros: item.price,
  }))
}

/**
 * `Mario Rossi` -> nome e cognome. Con un solo token il cognome resta vuoto:
 * meglio un match parziale che un cognome inventato.
 */
export function splitCustomerName(fullName: string | null | undefined): { firstName: string | null; lastName: string | null } {
  if (typeof fullName !== 'string') return { firstName: null, lastName: null }
  const parts = fullName.trim().split(/\s+/).filter((part) => part !== '')
  if (parts.length === 0) return { firstName: null, lastName: null }
  if (parts.length === 1) return { firstName: parts[0] ?? null, lastName: null }
  const firstName = parts[0] ?? null
  const lastName = parts.slice(1).join(' ')
  return { firstName, lastName }
}

/** L'indirizzo di spedizione vince su quello di fatturazione. */
export function preferredAddress(session: PurchaseSessionLike): StripeAddressLike | null {
  const shipping = session.collected_information?.shipping_details?.address
  if (shipping && (shipping.city || shipping.postal_code || shipping.country)) return shipping
  const billing = session.customer_details?.address
  return billing ?? null
}

export function metaUserDataFromSession(session: PurchaseSessionLike): MetaUserDataInput {
  const address = preferredAddress(session)
  const { firstName, lastName } = splitCustomerName(session.customer_details?.name)
  const email = session.customer_details?.email ?? session.customer_email ?? null

  return {
    email,
    phone: session.customer_details?.phone ?? null,
    firstName,
    lastName,
    city: address?.city ?? null,
    postalCode: address?.postal_code ?? null,
    countryCode: address?.country ?? null,
    // Il pixel li scrive nel browser e il checkout li copia nei metadata: se
    // non ci sono (consenso negato, oppure pixel mai caricato) restano assenti.
    fbp: session.metadata?.meta_fbp ?? null,
    fbc: session.metadata?.meta_fbc ?? null,
  }
}

export function purchaseSourceUrl(storefrontUrl: string = process.env.STOREFRONT_URL || DEFAULT_STOREFRONT_URL): string {
  return `${storefrontUrl.replace(/\/+$/, '')}/it/grazie`
}

export interface SendPurchaseForSessionInput {
  session: PurchaseSessionLike
  orderRef: string
  storefrontUrl?: string
  config?: MetaCapiConfig
  fetchImpl?: typeof fetch
  timeoutMs?: number
  logger?: MetaLogger
  now?: Date
}

/**
 * Manda l'evento `Purchase` di una sessione pagata. Il consenso arriva dai
 * metadata; senza `meta_consent = 'granted'` la funzione esce con
 * `skipped: consent_denied` senza toccare la rete.
 */
export async function sendPurchaseForSession(input: SendPurchaseForSessionInput): Promise<MetaSendResult> {
  const { session } = input

  return sendPurchaseEvent({
    orderRef: input.orderRef,
    valueCents: session.amount_total ?? 0,
    currency: session.currency ?? 'eur',
    lines: purchaseLinesFromSession(session),
    sourceUrl: purchaseSourceUrl(input.storefrontUrl),
    userData: metaUserDataFromSession(session),
    marketingConsent: hasSessionMarketingConsent(session.metadata?.meta_consent),
    eventTime: input.now ? Math.floor(input.now.getTime() / 1000) : undefined,
    config: input.config,
    fetchImpl: input.fetchImpl,
    timeoutMs: input.timeoutMs,
    logger: input.logger,
  })
}
