import { cmsServiceSecret } from '@/lib/cms-service-secret'
import { NextRequest, NextResponse } from 'next/server'
import Stripe from 'stripe'
import { upsertSubscriber, markCartSessionRecovered, logEmail, upsertCmsCustomer, enqueuePwaInvite } from '@/lib/marketing-db'
import { createCustomerOffer } from '@/lib/account-db'
import { sendWelcomeEmail, countryToLocale } from '@/lib/resend'
import { notifyNanobot } from '@/lib/nanobot'
import { resolvePrintfulShipping } from '@/lib/printful-shipping'
import { createOrderInCMSWithRetry, getSessionOrderRef, ImportModeMissingError, OrderReferenceUnresolvedError } from '@/lib/stripe-orders'
import {
  AffiliateAttributionError,
  attributePaidCheckout,
  createAffiliateAttributionCms,
  hasAffiliateRefundMarker,
  updateAffiliateConversionForStripeChargeRefund,
} from '@/lib/affiliate-attribution'
import { attachScheduleToSubscription } from '@/lib/stripe-subscription-schedule'
import { readChargeRefundSnapshot, validChargeId } from '@/lib/charge-refund-snapshot'
import { getBenefitForCycle, type PlanKey, type Zone } from '@/lib/subscription-plans'
import { detectRenewalZoneMismatch } from '@/lib/subscription-renewal-zone'
import { reportRenewalZoneMismatch } from '@/lib/subscription-renewal-zone-alert'
import {
  renewalPaymentIntentSignal,
  resolveRenewalPaymentIntent,
  shouldRetrieveExpandedPayments,
} from '@/lib/renewal-payment-intent'
import { sendPurchaseForSession } from '@/lib/meta-purchase'
import { readCheckoutItemsMetadata } from '@/lib/checkout-items-metadata'

/**
 * La lettura dell'invoice con `expand[]=payments` non e' riuscita: l'evento
 * `invoice.paid` va ritentato (503), perche' creare l'ordine senza
 * PaymentIntent lo renderebbe per sempre irraggiungibile da un rimborso.
 */
class RenewalPaymentIntentLookupError extends Error {
  constructor(readonly invoiceId: string) {
    super(`PaymentIntent lookup failed for invoice ${invoiceId}`)
    this.name = 'RenewalPaymentIntentLookupError'
  }
}

export const dynamic = 'force-dynamic'

/**
 * Righe da mandare all'avviso Telegram. La sessione puo' portare le righe in un
 * solo valore o in blocchi: nell'avviso viaggia sempre la lista completa (SKU,
 * quantita', descrizioni), non il blocco che capita. Per un metadata illeggibile
 * si manda quello che c'e': l'avviso serve a chi deve guardare, non a contabilizzare.
 */
function notifiableItemsJson(session: Stripe.Checkout.Session): string | undefined {
  const itemsMetadata = readCheckoutItemsMetadata(session)
  if (itemsMetadata.status === 'ok' && itemsMetadata.items.length > 0) return JSON.stringify(itemsMetadata.items)
  return session.metadata?.items_json
}

const CMS_URL = () => process.env.PAYLOAD_PUBLIC_URL || 'https://cms-production-1e56.up.railway.app'
const cmsHeaders = () => ({
  'Content-Type': 'application/json',
  'x-storefront-secret': cmsServiceSecret(),
})

async function persistOrderRefund(input: {
  stripePaymentIntentId: string
  chargeAmountCents: number
  amountRefundedCents: number
  refundCount: number
  lastRefundedAt?: string
}): Promise<'updated' | 'stale' | 'missing'> {
  const response = await fetch(`${CMS_URL()}/api/orders/apply-refund-transition`, {
    method: 'POST',
    headers: cmsHeaders(),
    body: JSON.stringify(input),
    cache: 'no-store',
  })
  if (!response.ok) throw new Error(`CMS order refund update failed ${response.status}`)
  const result = await response.json() as { status?: unknown }
  if (result.status !== 'updated' && result.status !== 'stale' && result.status !== 'missing') {
    throw new Error('CMS order refund response invalid')
  }
  return result.status
}

/**
 * Eventi che possono cambiare il cumulativo dei rimborsi di un ordine.
 *
 * `charge.refunded` copre la nascita di un rimborso; `charge.refund.updated`,
 * `refund.updated` e `refund.failed` coprono il cambio di stato di un rimborso
 * esistente — ed e' proprio quel cambio a FAR SCENDERE `amount_refunded` (un
 * rimborso `failed`/`canceled` non e' piu' denaro tornato al cliente). Trattarli
 * come ACK lasciava l'ordine sovra-rimborsato (card t_6f9c968d).
 */
const REFUND_EVENT_TYPES = new Set<string>([
  'charge.refunded',
  'charge.refund.updated',
  'refund.updated',
  'refund.failed',
])

/** Il charge da riconciliare: charge.refunded lo porta sull'oggetto, gli altri eventi sul refund. */
function refundEventChargeId(event: Stripe.Event): string | null {
  if (event.type === 'charge.refunded') {
    const charge = event.data.object as Stripe.Charge
    return validChargeId(charge.id) ? charge.id : null
  }
  const refund = event.data.object as Stripe.Refund
  const charge = refund.charge
  const chargeId = typeof charge === 'string' ? charge : charge?.id
  return validChargeId(chargeId) ? chargeId : null
}

/**
 * Rilegge il charge (sola lettura), scrive lo snapshot cumulativo sull'ordine e —
 * solo per i charge col marker affiliate — riconcilia il ledger conversioni.
 * L'ordine si scrive per primo: il ledger non puo' piu' impedire un rimborso.
 */
async function reconcileStripeRefund(stripe: Stripe, chargeId: string): Promise<NextResponse> {
  let refundStage = 'stripe_retrieve'
  try {
    const snapshot = await readChargeRefundSnapshot(stripe, chargeId)
    refundStage = 'order_persistence'
    const orderResult = await persistOrderRefund({
      stripePaymentIntentId: snapshot.paymentIntentId,
      chargeAmountCents: snapshot.chargeAmountCents,
      amountRefundedCents: snapshot.amountRefundedCents,
      refundCount: snapshot.refundCount,
      ...(snapshot.lastRefundedAt === null ? {} : { lastRefundedAt: snapshot.lastRefundedAt }),
    })
    if (orderResult === 'missing') {
      // Nessuna riga Orders per questo PaymentIntent (ordine non ancora creato,
      // oppure charge che non nasce dal negozio: abbonamento legacy, prova,
      // rimborso manuale). Resta ritentabile come prima, ma il log lo rende
      // visibile invece di lasciare solo un 503 anonimo.
      console.error('[webhook] refund event for a charge without an order row')
      return NextResponse.json({ error: 'Order unavailable' }, { status: 503 })
    }

    // Lo snapshot cumulativo dell'ordine e' gia' scritto: il ledger affiliate
    // non puo' piu' impedire il rimborso. Se la conversione manca (marker
    // scritto al checkout, attribuzione best-effort) o la scrittura fallisce,
    // il 503 fa ritentare Stripe; il retry riscrive la stessa transizione
    // ordine, che il CMS tratta come idempotente/stale.
    if (hasAffiliateRefundMarker(snapshot.charge)) {
      refundStage = 'affiliate_persistence'
      const affiliateResult = await updateAffiliateConversionForStripeChargeRefund({
        charge: snapshot.charge,
        refundCount: snapshot.refundCount,
        cms: createAffiliateAttributionCms(),
      })
      if (affiliateResult.status === 'missing') {
        return NextResponse.json({ error: 'Affiliate conversion unavailable' }, { status: 503 })
      }
    }
  } catch {
    // Keep the event retryable until both the affiliate ledger (when marked)
    // and the order snapshot are durable. Never log payment or customer data.
    console.error(`[webhook] refund persistence failed stage=${refundStage}`)
    return NextResponse.json({ error: 'Refund persistence failed' }, { status: 503 })
  }
  return NextResponse.json({ received: true })
}

interface SubscriptionDoc {
  id: string
  customerEmail: string
  plan: PlanKey
  zone: Zone
  stripeSubscriptionId: string
  stripeScheduleId?: string
  status: 'active' | 'canceling' | 'canceled'
  cyclesCompleted: number
}

async function findSubscriptionByStripeId(stripeSubscriptionId: string): Promise<SubscriptionDoc | null> {
  const res = await fetch(
    `${CMS_URL()}/api/subscriptions?where[stripeSubscriptionId][equals]=${encodeURIComponent(stripeSubscriptionId)}&limit=1`,
    { headers: cmsHeaders() },
  )
  if (!res.ok) throw new Error(`CMS find subscription failed ${res.status}`)
  const data = await res.json()
  return data.docs?.[0] ?? null
}

async function createSubscriptionRecord(params: {
  customerEmail: string
  plan: PlanKey
  zone: Zone
  stripeSubscriptionId: string
  stripeScheduleId: string
}): Promise<SubscriptionDoc> {
  const res = await fetch(`${CMS_URL()}/api/subscriptions`, {
    method: 'POST',
    headers: cmsHeaders(),
    body: JSON.stringify({
      ...params,
      status: 'active',
      cyclesCompleted: 0,
      startedAt: new Date().toISOString(),
    }),
  })
  if (!res.ok) throw new Error(`CMS create subscription failed ${res.status}: ${await res.text()}`)
  const data = await res.json()
  return data.doc as SubscriptionDoc
}

async function updateSubscriptionRecord(id: string, patch: Record<string, unknown>): Promise<void> {
  const res = await fetch(`${CMS_URL()}/api/subscriptions/${id}`, {
    method: 'PATCH',
    headers: cmsHeaders(),
    body: JSON.stringify(patch),
  })
  if (!res.ok) throw new Error(`CMS update subscription failed ${res.status}: ${await res.text()}`)
}

async function ensureScheduleAttached(
  stripe: Stripe,
  subscriptionId: string,
  plan: PlanKey,
  zone: Zone,
): Promise<string> {
  const stripeSub = await stripe.subscriptions.retrieve(subscriptionId)
  if (stripeSub.schedule) {
    return typeof stripeSub.schedule === 'string' ? stripeSub.schedule : stripeSub.schedule.id
  }
  try {
    const schedule = await attachScheduleToSubscription(stripe, subscriptionId, plan, zone)
    return schedule.id
  } catch (err) {
    // Un evento concorrente potrebbe aver già attaccato lo schedule tra la
    // retrieve sopra e questa create (Stripe rifiuta un secondo schedule per
    // la stessa subscription). Ririleggiamo per recuperare quello già creato
    // invece di far fallire l'intero handler.
    const retried = await stripe.subscriptions.retrieve(subscriptionId)
    if (retried.schedule) {
      return typeof retried.schedule === 'string' ? retried.schedule : retried.schedule.id
    }
    throw err
  }
}

const SUB_PLAN_NAMES: Record<PlanKey, string> = {
  tattoo: 'Abbonamento Tattoo XXL',
  pmu: 'Abbonamento PMU 3 Visi',
}

async function orderExists(orderRef: string): Promise<boolean> {
  const existing = await fetch(
    `${CMS_URL()}/api/orders?where[orderNumber][equals]=${encodeURIComponent(orderRef)}&limit=1`,
    { headers: cmsHeaders() },
  )
  if (!existing.ok) return false
  const data = await existing.json()
  return (data.docs?.length ?? 0) > 0
}

async function createRenewalOrder(params: {
  orderRef: string
  stripePaymentIntentId?: string
  cycle: number
  plan: PlanKey
  zone: Zone
  customerEmail: string
  shippingAddress: { name: string; address1: string; address2: string; city: string; postalCode: string; country: string }
}): Promise<void> {
  const { orderRef, cycle, plan, zone, customerEmail, shippingAddress } = params
  const benefit = getBenefitForCycle(plan, zone, cycle)
  const lineItems = [
    { sku: `SUB-${plan.toUpperCase()}`, name: SUB_PLAN_NAMES[plan], variantLabel: `Ciclo ${cycle}`, quantity: 1, unitPrice: benefit.productPrice },
    ...(benefit.giftItem
      ? [{ sku: `SUB-${plan.toUpperCase()}-GIFT`, name: 'Omaggio abbonamento', variantLabel: '', quantity: 1, unitPrice: 0, isGift: true }]
      : []),
  ]

  const res = await fetch(`${CMS_URL()}/api/orders`, {
    method: 'POST',
    headers: cmsHeaders(),
    body: JSON.stringify({
      orderNumber: orderRef,
      source: 'subscription',
      ...(params.stripePaymentIntentId ? { stripePaymentIntentId: params.stripePaymentIntentId } : {}),
      customerEmail,
      customerName: shippingAddress.name,
      lineItems,
      total: benefit.total,
      shippingCost: benefit.shippingPrice,
      shippingAddress,
      pipelineState: 'received',
    }),
  })
  if (!res.ok) throw new Error(`CMS create renewal order failed ${res.status}: ${await res.text()}`)
}

export async function POST(req: NextRequest) {
  const secret = process.env.STRIPE_WEBHOOK_SECRET
  if (!secret) {
    console.error('STRIPE_WEBHOOK_SECRET non configurato')
    return NextResponse.json({ error: 'Config error' }, { status: 500 })
  }

  const rawBody = await req.text()
  const signature = req.headers.get('stripe-signature') ?? ''

  const stripe = new Stripe(process.env.STRIPE_SECRET_KEY!)
  let event: Stripe.Event
  try {
    event = stripe.webhooks.constructEvent(rawBody, signature, secret)
  } catch (err) {
    console.error('Stripe webhook signature invalid:', err)
    return NextResponse.json({ error: 'Invalid signature' }, { status: 401 })
  }

  if (REFUND_EVENT_TYPES.has(event.type)) {
    const chargeId = refundEventChargeId(event)
    if (chargeId === null) {
      // Nessun charge raggiungibile: non c'e' uno stato cumulativo da scrivere.
      // Un 503 farebbe ritentare per giorni un evento che non diventerà mai
      // riconciliabile; il log dice a chi legge che c'e' un evento da guardare.
      console.error('[webhook] refund event without charge: nothing cumulative to reconcile')
      return NextResponse.json({ received: true })
    }
    return reconcileStripeRefund(stripe, chargeId)
  }

  if (event.type === 'checkout.session.completed') {
    const session = event.data.object

    if (session.mode === 'subscription') {
      const subscriptionId = typeof session.subscription === 'string' ? session.subscription : session.subscription?.id
      const meta = session.metadata ?? {}
      const plan = meta.plan as PlanKey | undefined
      const zone = meta.zone as Zone | undefined
      const customerEmail = (session.customer_email ?? session.customer_details?.email ?? meta.customerEmail ?? '').toLowerCase()

      if (subscriptionId && plan && zone && customerEmail) {
        try {
          const stripe = new Stripe(process.env.STRIPE_SECRET_KEY!)
          const existing = await findSubscriptionByStripeId(subscriptionId)
          if (!existing) {
            const scheduleId = await ensureScheduleAttached(stripe, subscriptionId, plan, zone)
            await createSubscriptionRecord({
              customerEmail,
              plan,
              zone,
              stripeSubscriptionId: subscriptionId,
              stripeScheduleId: scheduleId,
            })
            console.log(`[webhook] Subscription schedule attached ${subscriptionId} (${plan}/${zone})`)
          } else if (!existing.stripeScheduleId) {
            // Race: invoice.paid ha creato il record prima di questo
            // evento, senza schedule (nessuno step lo attacca in quel percorso).
            // Recuperiamo qui, altrimenti la scaletta a 3 fasi non parte mai.
            const scheduleId = await ensureScheduleAttached(stripe, subscriptionId, plan, zone)
            await updateSubscriptionRecord(existing.id, { stripeScheduleId: scheduleId })
            console.log(`[webhook] Subscription schedule attached late ${subscriptionId} (${plan}/${zone})`)
          }
        } catch (err) {
          console.error('[webhook] Subscription schedule attach failed:', err)
        }
      }
      return NextResponse.json({ received: true })
    }

    if (session.payment_status !== 'paid') {
      return NextResponse.json({ received: true })
    }

    // Unico punto in cui si legge il riferimento dell'ordine: la funzione condivisa
    // restituisce `null` quando il metadata manca o e' vuoto, invece di sostituirlo
    // con l'id di sessione.
    const declaredOrderRef = getSessionOrderRef(session)
    const customerEmail = session.customer_email ?? session.customer_details?.email ?? ''
    const total = ((session.amount_total ?? 0) / 100).toFixed(2)
    // Riga di log: si nomina il riferimento DICHIARATO quando c'e', altrimenti la
    // sessione. Non si stampa un numero d'ordine che non esiste ancora.
    console.log(`[webhook] ORDER RECEIVED ${declaredOrderRef ?? session.id} | ${customerEmail} | €${total} | event=${event.id} session=${session.id}`)

    // Crea ordine in Payload CMS — retry automatico fino a 4 tentativi.
    // Il riferimento restituito e' quello del documento CMS: se il metadata
    // `order_ref` mancava, l'ordine e' stato risolto per `stripeSessionId`.
    let persistedOrderRef: string
    try {
      const persistence = await createOrderInCMSWithRetry(session)
      persistedOrderRef = persistence.orderRef
      console.log(`[webhook] CMS order created OK ${persistence.orderRef} session=${session.id}`)
    } catch (err) {
      const cmsError = err instanceof Error ? err.message : String(err)
      console.error(`[webhook] CMS order FAILED ${declaredOrderRef ?? session.id}:`, cmsError)

      // Un pagamento senza riferimento risolvibile e' un caso esplicito, non una
      // quarantena silenziosa: nessun ordine creato, log riconoscibile, e una
      // risposta NON-2xx cosi' l'evento resta visibile (Stripe lo riprova e la
      // dashboard degli webhook falliti lo mostra).
      if (err instanceof ImportModeMissingError) {
        console.error(`[webhook] ORDER IMPORT MODE UNRESOLVED code=${err.code} reason=${err.reason} session=${session.id}: nessun ordine creato.`)
        try {
          await notifyNanobot('/hooks/foolish-storefront-order', {
            source: 'storefront',
            stripeSessionId: session.id,
            externalRef: declaredOrderRef,
            amount: (session.amount_total ?? 0) / 100,
            currency: session.currency?.toUpperCase(),
            customerEmail: session.customer_email,
            customerName: session.metadata?.customer_name,
            itemsJson: notifiableItemsJson(session),
            cmsError,
            code: err.code,
          })
        } catch (notifyError) {
          console.error(`[webhook] emergency notification FAILED ${session.id}:`, notifyError)
        }
        return NextResponse.json(
          { error: 'import_mode_missing', code: err.code, stripeSessionId: session.id },
          { status: 503 },
        )
      }

      if (err instanceof OrderReferenceUnresolvedError) {
        console.error(`[webhook] ORDER REF UNRESOLVED code=${err.code} session=${session.id}: nessun order_ref nei metadata e nessun ordine per questa sessione. Nessun ordine creato.`)
        try {
          await notifyNanobot('/hooks/foolish-storefront-order', {
            source: 'storefront',
            stripeSessionId: session.id,
            externalRef: null,
            amount: (session.amount_total ?? 0) / 100,
            currency: session.currency?.toUpperCase(),
            customerEmail: session.customer_email,
            customerName: session.metadata?.customer_name,
            itemsJson: notifiableItemsJson(session),
            cmsError,
            code: err.code,
          })
        } catch (notifyError) {
          console.error(`[webhook] emergency notification FAILED ${session.id}:`, notifyError)
        }
        return NextResponse.json(
          { error: 'order_reference_unresolved', code: err.code, stripeSessionId: session.id },
          { status: 503 },
        )
      }

      // Alert fuori dal CMS: gli hook Payload non possono partire se la create
      // viene rifiutata. L'errore di alert non deve nascondere quello primario.
      try {
        await notifyNanobot('/hooks/foolish-storefront-order', {
          source: 'storefront',
          stripeSessionId: session.id,
          externalRef: declaredOrderRef,
          amount: (session.amount_total ?? 0) / 100,
          currency: session.currency?.toUpperCase(),
          customerEmail: session.customer_email,
          customerName: session.metadata?.customer_name,
          itemsJson: notifiableItemsJson(session),
          cmsError,
        })
      } catch (notifyError) {
        console.error(`[webhook] emergency notification FAILED ${declaredOrderRef ?? session.id}:`, notifyError)
      }

      // Fondamentale: un 2xx farebbe considerare l'evento consegnato a Stripe.
      // Il 503 mantiene attivi i retry automatici finche' l'ordine non e'
      // persistito; createOrderInCMS e' idempotente su orderNumber e su stripeSessionId.
      return NextResponse.json(
        { error: 'CMS order persistence failed', orderRef: declaredOrderRef },
        { status: 503 },
      )
    }

    // Affiliate attribution is deliberately best-effort. It reads only
    // server-generated Stripe metadata, and must never turn a persisted paid
    // order into a failed Stripe delivery.
    try {
      await attributePaidCheckout({
        session,
        orderNumber: persistedOrderRef,
        cms: createAffiliateAttributionCms(),
      })
    } catch (err) {
      const code = err instanceof AffiliateAttributionError ? err.code : 'order_patch_failed'
      console.error(`[webhook] affiliate attribution failed ${persistedOrderRef}: ${code}`)
      try {
        await notifyNanobot('/hooks/foolish-storefront-order', {
          source: 'storefront',
          stripeSessionId: session.id,
          externalRef: persistedOrderRef,
          affiliateAttributionError: code,
        })
      } catch (notifyError) {
        console.error(`[webhook] affiliate attribution alert FAILED ${persistedOrderRef}:`, notifyError)
      }
    }

    // Meta Conversions API — evento `Purchase` server-side, con lo stesso
    // `event_id` che manda il pixel sulla pagina di ringraziamento.
    // Best-effort come l'attribuzione affiliate: senza consenso marketing la
    // funzione esce subito (`skipped: consent_denied`) e, se le credenziali non
    // sono configurate, salta. Un guasto di Meta non deve mai far ritentare a
    // Stripe un pagamento gia' incassato, quindi qui si logga e si prosegue.
    try {
      const metaResult = await sendPurchaseForSession({
        session,
        orderRef: persistedOrderRef,
      })
      const suffix = metaResult.reason ? ` (${metaResult.reason})` : ''
      const error = metaResult.error ? ` ${metaResult.error}` : ''
      console.log(`[webhook] meta capi purchase ${persistedOrderRef}: ${metaResult.status}${suffix}${error}`)
    } catch (err) {
      console.error(`[webhook] meta capi purchase FAILED ${persistedOrderRef}:`, err)
    }

    // Upsert cliente in Payload CMS customers
    try {
      const customerEmail = (session.customer_email ?? session.customer_details?.email ?? '').toLowerCase().trim()
      const customerName = session.metadata?.customer_name ?? session.customer_details?.name ?? null
      // Stessa precedenza del resto del flusso, letta in un posto solo
      // (`@/lib/printful-shipping`): `shipping_details` di primo livello non e'
      // piu' popolato dall'API Stripe e ogni copia scritta a mano di questa
      // catena e' un punto in cui le copie divergono domani.
      const { recipient } = resolvePrintfulShipping({
        session,
        customerName,
        metadata: {
          customer_address: session.metadata?.customer_address,
          customer_country: session.metadata?.customer_country,
        },
      })
      const country = recipient.country || null
      if (customerEmail) {
        await upsertCmsCustomer({ email: customerEmail, name: customerName, country })
      }
    } catch (err) {
      console.error('CMS customer upsert failed:', err)
    }

    // Offerta post-ordine — fetch config CMS e crea offerta per il cliente
    try {
      const cmsUrl = process.env.NEXT_PUBLIC_CMS_URL ?? process.env.PAYLOAD_PUBLIC_URL
      const cmsSecret = cmsServiceSecret()
      if (cmsUrl && cmsSecret) {
        const offerRes = await fetch(
          `${cmsUrl}/api/offer-config?where[active][equals]=true&depth=1&limit=1`,
          { headers: { 'x-storefront-secret': cmsSecret }, cache: 'no-store' }
        )
        if (offerRes.ok) {
          const offerData = await offerRes.json() as {
            docs?: Array<{ product?: { slug?: string }; threshold: number; discountBelow: number; discountAbove: number; validityHours: number }>
          }
          const config = offerData.docs?.[0]
          const productSlug = config?.product?.slug
          if (config && productSlug) {
            const orderTotal = (session.amount_total ?? 0) / 100
            const discount = orderTotal < config.threshold ? config.discountBelow : config.discountAbove
            const email = (session.customer_email ?? session.customer_details?.email ?? '').toLowerCase()
            if (email) {
              await createCustomerOffer(email, persistedOrderRef, productSlug, discount, config.validityHours)
              console.log(`[webhook] Offer created for ${email}: ${discount}% on ${productSlug}`)
            }
          }
        }
      }
    } catch (err) {
      console.error('[webhook] Offer creation failed:', err)
    }

    // Notifica nanobot dopo la persistenza riuscita nel CMS.
    await notifyNanobot('/hooks/foolish-storefront-order', {
      source: 'storefront',
      stripeSessionId: session.id,
      externalRef: persistedOrderRef,
      amount: (session.amount_total ?? 0) / 100,
      currency: session.currency?.toUpperCase(),
      customerEmail: session.customer_email,
      customerName: session.metadata?.customer_name,
      itemsJson: notifiableItemsJson(session),
      cmsError: null,
    })

    // Marketing: upsert subscriber + welcome email on first purchase
    const mktEmail = (session.customer_email ?? session.customer_details?.email)?.toLowerCase().trim() ?? null
    if (mktEmail) {
      try {
        const customerName = session.metadata?.customer_name ?? session.customer_details?.name ?? null
        const amountEur = (session.amount_total ?? 0) / 100
        // Stessa precedenza del resto del flusso: il campo `shipping_details` di
        // primo livello non e' piu' popolato dall'API Stripe, quindi senza
        // `collected_information` il paese cadeva sempre sui metadata. Il campo
        // legacy non esiste piu' nei tipi della SDK, quindi lo si dichiara qui
        // invece di castare la sessione a `any`.
        const legacyShipping = (session as {
          shipping_details?: { address?: { country?: string | null } | null } | null
        }).shipping_details
        const shippingCountry = session.collected_information?.shipping_details?.address?.country
          ?? legacyShipping?.address?.country
          ?? session.metadata?.customer_country
          ?? null
        const locale = countryToLocale(shippingCountry)

        const { id: subscriberId, isNew } = await upsertSubscriber({
          email: mktEmail,
          name: customerName,
          locale,
          amountEur,
        })

        // Mark any open cart session as recovered (purchase completed)
        await markCartSessionRecovered(mktEmail)

        // Welcome email only on first purchase
        if (isNew) {
          const resendId = await sendWelcomeEmail({
            to: mktEmail,
            name: customerName,
            locale,
            subscriberId,
          })
          await logEmail({
            email: mktEmail,
            type: 'welcome',
            resendId,
            subscriberId,
          })
        }

        // Enqueue PWA invite email — sent 15 min later (every order, idempotent after first)
        await enqueuePwaInvite({
          email: mktEmail,
          name: customerName,
          locale,
          subscriberId,
        })
      } catch (err) {
        // Marketing errors must never block Stripe response
        console.error('Marketing upsert/welcome failed:', err)
      }
    }
  }

  if (event.type === 'invoice.paid') {
    const invoice = event.data.object
    // Stripe v22 non espone più `invoice.subscription` a livello root: l'id sta
    // dentro `parent.subscription_details.subscription` (verificato in
    // node_modules/stripe/cjs/resources/Invoices.d.ts).
    const subscriptionDetails = invoice.parent?.subscription_details
    const subscriptionId = subscriptionDetails
      ? typeof subscriptionDetails.subscription === 'string'
        ? subscriptionDetails.subscription
        : subscriptionDetails.subscription.id
      : undefined

    if (subscriptionId) {
      try {
        const stripe = new Stripe(process.env.STRIPE_SECRET_KEY!)
        let record = await findSubscriptionByStripeId(subscriptionId)

        if (!record) {
          // L'invoice del primo ciclo può arrivare prima del checkout.session.completed:
          // ricostruiamo il record dalla subscription Stripe (ha i metadata impostati da subscription_data.metadata).
          const stripeSub = await stripe.subscriptions.retrieve(subscriptionId)
          const plan = stripeSub.metadata.plan as PlanKey
          const zone = stripeSub.metadata.zone as Zone
          const customerEmail = (stripeSub.metadata.customerEmail || '').toLowerCase()
          if (!plan || !zone || !customerEmail) throw new Error(`Subscription ${subscriptionId} senza metadata plan/zone/email`)
          // L'invoice può arrivare prima del checkout.session.completed: se
          // così, questo è il primo evento a toccare la subscription, quindi
          // tocca a noi attaccare lo schedule (altrimenti resta senza per
          // sempre, dato che il ramo checkout.session.completed troverà
          // `existing` già presente e non ci riproverebbe se non fosse per
          // il controllo su stripeScheduleId vuoto qui sotto).
          const scheduleId = await ensureScheduleAttached(stripe, subscriptionId, plan, zone)
          record = await createSubscriptionRecord({
            customerEmail,
            plan,
            zone,
            stripeSubscriptionId: subscriptionId,
            stripeScheduleId: scheduleId,
          })
        }

        // Idempotenza sull'invoice reale (stabile ad ogni redelivery Stripe dello
        // stesso evento), non sul contatore cyclesCompleted (mutabile — vedi nota
        // di correzione sopra).
        const orderRef = `FOOLISH-SUB-${subscriptionId}-${invoice.id}`
        if (await orderExists(orderRef)) {
          console.log(`[webhook] Invoice ${invoice.id} già processata, skip`)
          return NextResponse.json({ received: true })
        }

        const newCycle = record.cyclesCompleted + 1
        const shippingDetails = invoice.customer_shipping
        const destinationCountry = shippingDetails?.address?.country ?? null

        // Il rinnovo si prezza da `record.zone` ma si spedisce a
        // `invoice.customer_shipping`: se qualcuno cambia l'indirizzo a mano
        // (supporto o dashboard Stripe) le due cose divergono, il cliente paga
        // la tariffa della zona vecchia e la perdita si ripete a ogni ciclo
        // senza che nulla la segnali. Si misura e si avvisa; la zona NON si
        // corregge da soli (cambierebbe il prezzo al cliente senza consenso) e
        // il rinnovo gia' pagato non si blocca: reportRenewalZoneMismatch non
        // lancia mai, e la guardia qui sotto e' la seconda rete.
        try {
          await reportRenewalZoneMismatch(
            detectRenewalZoneMismatch({
              subscriptionId,
              plan: record.plan,
              cycle: newCycle,
              registeredZone: record.zone,
              destinationCountry,
            }),
          )
        } catch (err) {
          console.error('[webhook] subscription renewal zone check failed:', err)
        }

        const shippingAddress = {
          name: shippingDetails?.name ?? '',
          address1: shippingDetails?.address?.line1 ?? '',
          address2: shippingDetails?.address?.line2 ?? '',
          city: shippingDetails?.address?.city ?? '',
          postalCode: shippingDetails?.address?.postal_code ?? '',
          country: destinationCountry ?? record.zone,
        }

        // `invoice.payments` manca nella forma normale degli eventi `invoice.paid`
        // (misurato in sola lettura sull'API 2026-04-22: il campo compare solo
        // con `expand[]=payments`, dove porta il pagamento `payment_intent`).
        // Quindi, quando l'evento non basta, si chiede la STESSA invoice con
        // l'expand: una lettura sola, solo su questo ramo, mai sul percorso
        // normale. Se la lettura fallisce NON si crea un ordine senza
        // identificativo: si risponde 503 e Stripe ritenta (un rinnovo senza
        // PaymentIntent non sarebbe piu' raggiungibile da un rimborso).
        let renewalPaymentIntent = resolveRenewalPaymentIntent(invoice.payments)
        if (renewalPaymentIntent.status === 'missing' && shouldRetrieveExpandedPayments(renewalPaymentIntent.reason)) {
          if (typeof invoice.id !== 'string' || invoice.id.length === 0) {
            // Senza id non c'e' nulla da rileggere: nessun id inventato, e
            // nessun retry infinito per un evento che non cambierebbe.
            console.error('[webhook] invoice.paid senza invoice.id: PaymentIntent non recuperabile')
          } else {
            let expandedInvoice: Stripe.Invoice
            try {
              expandedInvoice = await stripe.invoices.retrieve(invoice.id, { expand: ['payments'] })
            } catch {
              // Mai loggare corpo o dati: gli identificativi interni bastano a
              // ritrovare il rinnovo nei log, e l'evento resta ritentabile.
              console.error(
                `[webhook] invoices.retrieve(expand=payments) failed: evento ritentabile invoice=${invoice.id} subscription=${subscriptionId} orderRef=${orderRef}`,
              )
              throw new RenewalPaymentIntentLookupError(invoice.id)
            }
            renewalPaymentIntent = resolveRenewalPaymentIntent(expandedInvoice.payments)
          }
        }
        await createRenewalOrder({
          orderRef,
          ...(renewalPaymentIntent.status === 'resolved'
            ? { stripePaymentIntentId: renewalPaymentIntent.paymentIntentId }
            : {}),
          cycle: newCycle,
          plan: record.plan,
          zone: record.zone,
          customerEmail: record.customerEmail,
          shippingAddress,
        })
        if (renewalPaymentIntent.status === 'missing') {
          // Riga JSON, senza dati cliente: il rinnovo e' contabile e non
          // invisibile, e il motivo distingue la forma della lista (assente /
          // paginata / ambigua) senza costringere a ricostruire l'evento.
          console.warn(renewalPaymentIntentSignal(orderRef, renewalPaymentIntent.reason))
        }
        // Il contatore avanza SOLO dopo la creazione riuscita dell'ordine, dietro
        // lo stesso controllo di idempotenza sopra: un redelivery dello stesso
        // invoice trova l'ordine già esistente e non fa avanzare il contatore
        // una seconda volta (altrimenti: doppio ordine con ciclo sbagliato, o
        // ciclo saltato per sempre se la creazione fallisce dopo l'incremento).
        await updateSubscriptionRecord(record.id, { cyclesCompleted: newCycle })
        console.log(`[webhook] Renewal order created for ${subscriptionId}, cycle ${newCycle}`)
      } catch (err) {
        if (err instanceof RenewalPaymentIntentLookupError) {
          // L'ordine NON e' stato creato: si esce prima di `createRenewalOrder`.
          // 503 = Stripe riconsegna l'evento; al retry la lettura viene rifatta.
          return NextResponse.json({ error: 'PaymentIntent lookup failed' }, { status: 503 })
        }
        console.error('[webhook] invoice.paid handling failed:', err)
      }
    }
    return NextResponse.json({ received: true })
  }

  if (event.type === 'customer.subscription.deleted') {
    const subscription = event.data.object
    try {
      const record = await findSubscriptionByStripeId(subscription.id)
      if (record) {
        await updateSubscriptionRecord(record.id, { status: 'canceled', canceledAt: new Date().toISOString() })
        console.log(`[webhook] Subscription ${subscription.id} marked canceled`)
      }
    } catch (err) {
      console.error('[webhook] customer.subscription.deleted handling failed:', err)
    }
    return NextResponse.json({ received: true })
  }

  return NextResponse.json({ received: true })
}
