import { cmsServiceSecret } from '@/lib/cms-service-secret'
import { NextRequest, NextResponse } from 'next/server'
import Stripe from 'stripe'
import { resolveCheckoutCatalog } from '@/lib/catalog'
import { shouldMarkAffiliateCheckoutPromo } from '@/lib/affiliate-checkout-marker'
import {
  AFFILIATE_REFERRAL_COOKIE,
  normalizeAffiliateSlug,
  resolveAffiliateBySlug,
} from '@/lib/affiliate-referral'
import {
  allocateProductDiscount,
  buildCheckoutMetadata,
  calculateCheckoutPromo,
  calculateServerShippingCostCents,
  cartSubtotalCents,
  normalizePromoCode,
  normalizeCheckoutCustomer,
  normalizeCheckoutItems,
  parsePromoCodes,
  type PromoRecord,
} from '@/lib/promo'
import { getShippingZone, isFreeShippingPromoAllowed, shippingRequiresQuote } from '@/lib/shipping'
import { checkUkImportRule, ukGbpPerEurRate } from '@/lib/import-mode'
import { resolveExtraEuShippingOutcome } from '@/lib/landed-cost'
import {
  buildCarrierShippingMetadata,
  buildExtraEuShippingMetadata,
  buildStripeLineItems,
} from '@/lib/checkout-session'
import { generateOrderRef } from '@/lib/order-ref'
import { estimateCartDelivery } from '@/lib/delivery-estimate'

type StripeAllowedCountry = NonNullable<
  Stripe.Checkout.SessionCreateParams['shipping_address_collection']
>['allowed_countries'][number]

export const dynamic = 'force-dynamic'

const STOREFRONT_URL = process.env.STOREFRONT_URL || 'https://thefoolishbutcher.com'
const CMS_URL = process.env.PAYLOAD_PUBLIC_URL || 'https://cms-production-1e56.up.railway.app'

async function assertCMSOrderAccess(): Promise<void> {
  const secret = cmsServiceSecret()
  if (!secret) throw new Error('STOREFRONT_API_SECRET non configurato')

  const response = await fetch(`${CMS_URL}/api/orders?limit=1&depth=0`, {
    headers: { 'x-storefront-secret': secret },
    cache: 'no-store',
  })

  if (!response.ok) {
    throw new Error(`CMS orders access failed ${response.status}`)
  }
}

async function findPromoRecord(code: string): Promise<PromoRecord | null> {
  const secret = cmsServiceSecret()

  if (secret) {
    try {
      const cmsRes = await fetch(
        `${CMS_URL}/api/promo-codes?where[code][equals]=${encodeURIComponent(code)}&depth=0&limit=1`,
        {
          headers: { 'x-storefront-secret': secret },
          cache: 'no-store',
        },
      )
      if (cmsRes.ok) {
        const cmsData = await cmsRes.json()
        const cmsCode = cmsData.docs?.[0] as PromoRecord | undefined
        // A CMS record wins over fallbacks, including inactive, mismatched, or
        // malformed records. calculateCheckoutPromo validates its code.
        if (cmsCode) return cmsCode
      }
    } catch {
      // CMS unreachable — the safe environment fallback may still be checked.
    }
  }

  // PROMO_CODES only carries a type, so accept the two types whose discount is
  // fully defined server-side. Personal percent offers are intentionally not
  // redeemed here because paid-order consumption is not atomic in this path.
  const type = parsePromoCodes(process.env.PROMO_CODES)[code]
  const safeType = type === 'free_shipping' || type === 'percent_pro' ? type : null
  return safeType ? { code, type: safeType, active: true } : null
}

export async function POST(req: NextRequest) {
  if (!process.env.STRIPE_SECRET_KEY) {
    return NextResponse.json({ error: 'Stripe non configurato' }, { status: 503 })
  }

  // Non aprire una sessione di pagamento se il CMS non puo' registrare
  // l'ordine. Il webhook resta la fonte di verita', ma questo controllo evita
  // di incassare quando autenticazione o disponibilita' del CMS sono rotte.
  try {
    await assertCMSOrderAccess()
  } catch (err) {
    console.error('[stripe/checkout] CMS preflight failed:', err)
    return NextResponse.json(
      { error: 'Sistema ordini temporaneamente non disponibile' },
      { status: 503 },
    )
  }

  let body: unknown
  try {
    body = await req.json()
  } catch {
    return NextResponse.json({ error: 'Richiesta non valida' }, { status: 400 })
  }
  if (!body || typeof body !== 'object') {
    return NextResponse.json({ error: 'Richiesta non valida' }, { status: 400 })
  }

  const request = body as {
    items?: unknown
    customer?: unknown
    promoCode?: unknown
    quoteToken?: unknown
    deliveryEstimateDate?: unknown
    metaConsent?: unknown
    importMode?: unknown
  }
  if (
    request.deliveryEstimateDate !== undefined &&
    request.deliveryEstimateDate !== null &&
    typeof request.deliveryEstimateDate !== 'string'
  ) {
    return NextResponse.json({ error: 'Data di consegna non valida' }, { status: 400 })
  }
  const items = request.items
  if (!Array.isArray(items) || items.length === 0) {
    return NextResponse.json({ error: 'Carrello non valido' }, { status: 400 })
  }
  const catalogResult = await resolveCheckoutCatalog(items)
  if (catalogResult.status === 'unlisted') {
    return NextResponse.json({ error: 'product_unlisted' }, { status: 409 })
  }
  if (catalogResult.status === 'unavailable') {
    return NextResponse.json(
      { error: 'Catalogo temporaneamente non disponibile' },
      { status: 503 },
    )
  }
  if (catalogResult.status !== 'ok') {
    return NextResponse.json({ error: 'Carrello non valido' }, { status: 400 })
  }
  const normalizedItems = normalizeCheckoutItems(catalogResult.items)
  if (!normalizedItems) {
    return NextResponse.json({ error: 'Carrello non valido' }, { status: 400 })
  }
  // La pagina checkout raccoglie nome, cognome e provincia: qui un valore
  // presente ma malformato e' un errore del client. Negli altri percorsi (il
  // riordino di un ordine storico) gli stessi campi si derivano o si scartano.
  const customer = normalizeCheckoutCustomer(request.customer, { structuredAddressCollected: true })
  if (!customer) {
    return NextResponse.json({ error: 'Dati cliente non validi' }, { status: 400 })
  }

  // Destinazione extra-UE SENZA profilo (nessuna linea DDP: oggi il Brasile):
  // non esiste un prezzo da incassare. Si ferma l'ordine e si quota (con
  // sdoganamento, IVA all'importazione e fee DDP inclusi) invece di spedire
  // sotto costo. Dal 21/09/2026 i paesi senza misura ma con una linea DDP
  // VENDONO (aliquote del paese di destinazione + pavimento 48,00 EUR): questa
  // guardia non li intercetta piu', e resta come rete per i paesi senza profilo.
  if (shippingRequiresQuote(customer.country)) {
    return NextResponse.json(
      {
        error: 'Per questa destinazione calcoliamo la spedizione con lo sdoganamento incluso: scrivici e la quotiamo prima del pagamento.',
      },
      { status: 409 },
    )
  }

  const normalizedPromoCode = normalizePromoCode(request.promoCode)
  const promoWasSubmitted = request.promoCode !== undefined && request.promoCode !== null && request.promoCode !== ''
  if (promoWasSubmitted && !normalizedPromoCode) {
    return NextResponse.json({ error: 'Codice promo non valido' }, { status: 400 })
  }

  // Referral fallback: an affiliate link stores only the affiliate slug in a
  // first-party cookie. The slug is resolved server-side, so the visitor never
  // supplies the code and a forged cookie cannot invent an affiliate.
  const referralSlug = normalizeAffiliateSlug(req.cookies.get(AFFILIATE_REFERRAL_COOKIE)?.value)
  let promoCodeToApply = normalizedPromoCode
  let promoFromReferral = false
  if (!promoCodeToApply && referralSlug) {
    const referral = await resolveAffiliateBySlug(referralSlug)
    if (referral) {
      promoCodeToApply = referral.promoCode
      promoFromReferral = true
    }
  }

  let promoRecord: PromoRecord | null = null
  let promoResult: ReturnType<typeof calculateCheckoutPromo> = { status: 'none' }
  if (promoCodeToApply) {
    promoRecord = await findPromoRecord(promoCodeToApply)
    promoResult = calculateCheckoutPromo({
      promoCode: promoCodeToApply,
      items: normalizedItems,
      record: promoRecord,
    })
    if (promoResult.status !== 'valid') {
      // A submitted code must be valid. A referral code the visitor never asked
      // for must never block the sale: the discount is simply dropped, and no
      // affiliate marker is written.
      if (!promoFromReferral) {
        return NextResponse.json({ error: 'Codice promo non valido' }, { status: 400 })
      }
      promoRecord = null
      promoResult = { status: 'none' }
    }
  }

  const promo = promoResult.status === 'valid' ? promoResult.promo : null

  // shippingCost from the browser is intentionally ignored. IT/EU restano la
  // tariffa del corriere; extra-UE il prezzo nasce dalla quota live servita
  // dalla Pi (con la tabella in casa e il profilo di paese come rete): quello
  // che il cliente ha visto nel carrello e' quello che paga qui.
  const subtotalCents = cartSubtotalCents(normalizedItems)
  if (subtotalCents === null || subtotalCents <= 0) {
    return NextResponse.json({ error: 'Carrello non valido' }, { status: 400 })
  }

  // La stima viene dalla STESSA funzione che ha servito la data alla pagina:
  // massimo della produzione, margine prudente e zona non si ricalcolano qui.
  const deliveryEstimate = estimateCartDelivery({ country: customer.country, items: catalogResult.items })
  const deliveryEstimateDate = deliveryEstimate.date
  // La sola promessa che il server puo' registrare e' una data che il cliente
  // ha VISTO. Campo assente = nessuna data mostrata (per esempio un tab aperto
  // prima del deploy): la vendita prosegue, senza data nei metadata. Campo
  // presente e diverso da quello ricalcolato (o presente mentre il server non
  // sa piu' calcolare) richiede una nuova conferma prima di aprire Stripe.
  const requestedDeliveryEstimateDate = request.deliveryEstimateDate
  if (requestedDeliveryEstimateDate !== undefined && requestedDeliveryEstimateDate !== deliveryEstimateDate) {
    return NextResponse.json({
      error: deliveryEstimateDate === null ? 'delivery_estimate_unavailable' : 'delivery_estimate_changed',
      deliveryEstimateDate,
      productionDays: deliveryEstimate.productionDays,
    }, { status: 409 })
  }
  const promisedDeliveryEstimateDate = requestedDeliveryEstimateDate === undefined ? null : deliveryEstimateDate

  // Regno Unito sotto £135: non si vende, in NESSUNA modalita'. Sotto quella
  // soglia una vendita dal proprio sito impone al venditore di registrarsi alla
  // VAT UK e incassarla al checkout: e' una regola fiscale britannica, non una
  // scelta doganale (sopra £135 si paga all'importazione). Il confronto si fa in
  // GBP con un cambio dichiarato; senza cambio il percorso UK non vende.
  const ukCheck = checkUkImportRule({
    countryCode: customer.country,
    goodsCents: subtotalCents,
    gbpPerEur: ukGbpPerEurRate(),
  })
  if (ukCheck.status === 'refused') {
    return NextResponse.json(
      {
        error: ukCheck.code === 'uk_rate_unavailable'
          ? 'Per questa destinazione non riusciamo a calcolare la spedizione: scrivici e la quotiamo prima del pagamento.'
          : 'Per il Regno Unito sotto £135 di merce non possiamo completare l\'ordine online: scrivici e troviamo insieme la strada.',
        code: ukCheck.code,
      },
      { status: ukCheck.code === 'uk_rate_unavailable' ? 503 : 409 },
    )
  }

  let serverShippingCostCents: number | null = null
  const shippingMetadata: Record<string, string> = {}
  if (getShippingZone(customer.country) === 'EXTRA_EU') {
    const outcome = await resolveExtraEuShippingOutcome({
      countryCode: customer.country,
      goodsCents: subtotalCents,
      destination: { zip: customer.postalCode, city: customer.city },
      items: normalizedItems.map((item) => ({ sku: item.sku, quantity: item.quantity })),
      quoteToken: request.quoteToken,
      importMode: request.importMode,
    })
    // La scelta DAP/DDP si persiste: un valore assente, doppio o ignoto non si
    // interpreta. Creare una pratica DDP per un ordine DAP ci fa pagare i dazi
    // al posto del cliente (ordine 31, Basilea: 47,72 di costo contro 14,99
    // incassati), quindi si ferma prima di Stripe e si chiede la scelta.
    if (outcome.status === 'import_mode_required') {
      return NextResponse.json(
        { error: 'Scegli come pagare dazi e IVA all\'importazione', code: 'import_mode_required' },
        { status: 409 },
      )
    }
    if (outcome.status === 'import_mode_unknown') {
      return NextResponse.json(
        { error: 'Modalità di import non valida', code: 'import_mode_unknown' },
        { status: 400 },
      )
    }
    if (outcome.status === 'import_mode_unavailable') {
      return NextResponse.json(
        { error: 'La modalità scelta non è disponibile per questa destinazione', code: 'import_mode_unavailable' },
        { status: 409 },
      )
    }
    if (outcome.status === 'import_mode_none_available') {
      return NextResponse.json(
        {
          error: 'Per questa destinazione non possiamo completare l\'ordine online: scrivici e lo quotiamo prima del pagamento.',
          code: 'extra_eu_no_import_mode',
        },
        { status: 409 },
      )
    }
    if (outcome.status !== 'ok') {
      // Nessuna base di prezzo per quella destinazione: non si vende a un
      // prezzo inventato (unica eccezione alla regola "un guasto costa
      // precisione, non vendite").
      return NextResponse.json(
        {
          error: 'Per questa destinazione non riusciamo a calcolare la spedizione con lo sdoganamento: scrivici e la quotiamo prima del pagamento.',
          code: 'extra_eu_no_price_base',
        },
        { status: 409 },
      )
    }
    serverShippingCostCents = outcome.resolution.costCents
    Object.assign(shippingMetadata, buildExtraEuShippingMetadata(outcome.resolution))
  } else {
    serverShippingCostCents = calculateServerShippingCostCents(
      normalizedItems,
      customer.country,
      promo?.freeShipping === true,
    )
    Object.assign(shippingMetadata, buildCarrierShippingMetadata())
  }
  if (serverShippingCostCents === null || !Number.isSafeInteger(serverShippingCostCents) || serverShippingCostCents < 0) {
    return NextResponse.json({ error: 'Costo di spedizione non valido' }, { status: 400 })
  }

  const discountAmountCents = promo?.discountAmountCents ?? 0
  const chargedProductLines = allocateProductDiscount(normalizedItems, discountAmountCents)
  if (!chargedProductLines) {
    return NextResponse.json({ error: 'Sconto non valido' }, { status: 400 })
  }

  // Il numero d'ordine identifica il documento: due checkout nello stesso
  // millisecondo devono restare due ordini. Niente tempo, niente contatore.
  const orderRef = generateOrderRef()
  const shippingCostCents = serverShippingCostCents

  const lineItems = buildStripeLineItems(chargedProductLines, shippingCostCents)

  const metadata = buildCheckoutMetadata({
    orderRef,
    customer,
    chargedProductLines,
    ...(promisedDeliveryEstimateDate ? { deliveryEstimateDate: promisedDeliveryEstimateDate } : {}),
    // La promo "spedizione gratuita" non azzera una tariffa extra-UE: il
    // metadato registra cio' che e' successo davvero, non cio' che la promo
    // prometteva. Un documento che dichiara "spedizione gratuita" mentre la
    // spedizione e' stata incassata e' una discrepanza in fattura.
    promo: promo && promo.freeShipping && !isFreeShippingPromoAllowed(customer.country)
      ? { ...promo, freeShipping: false }
      : promo,
  })
  if (!metadata) {
    return NextResponse.json({ error: 'Dati ordine troppo lunghi' }, { status: 400 })
  }

  const shouldMarkAffiliate = await shouldMarkAffiliateCheckoutPromo(promoRecord)
  // Le chiavi della spedizione viaggiano con quelle dell'ordine: l'ordine
  // registra DA DOVE viene il prezzo della riga "spedizione e import" (quota
  // live, tabella in casa o profilo prudenziale), il riferimento della fattura
  // doganale di checkout e il collo quotato, cosi' la spedizione vera usa lo
  // stesso collo che ha prodotto il prezzo.
  const orderMetadata = { ...metadata, ...shippingMetadata }
  // Consenso marketing: il browser lo dichiara, il server lo registra sulla
  // sessione e il webhook lo rilegge prima di mandare la Conversions API. Il
  // default e' NEGATO: una sessione senza il campo (tab aperto prima del
  // deploy, client vecchio) non autorizza nessun evento.
  // `_fbp`/`_fbc` sono gli identificatori del pixel: si registrano solo con
  // consenso, perche' senza consenso non devono esistere nemmeno nel nostro
  // database come traccia di tracciamento.
  const marketingConsent = request.metaConsent === true
  orderMetadata.meta_consent = marketingConsent ? 'granted' : 'denied'
  if (marketingConsent) {
    const fbp = req.cookies.get('_fbp')?.value
    const fbc = req.cookies.get('_fbc')?.value
    if (fbp) orderMetadata.meta_fbp = fbp.slice(0, 500)
    if (fbc) orderMetadata.meta_fbc = fbc.slice(0, 500)
  }
  // Il country del cliente e' gia' validato: la zona c'e' sempre. La si scrive
  // solo se esiste, invece di inventarne una per riempire la chiave.
  if (deliveryEstimate.zone) orderMetadata.delivery_estimate_zone = deliveryEstimate.zone
  orderMetadata.delivery_estimate_production_days = deliveryEstimate.productionDays === null
    ? 'unknown'
    : String(deliveryEstimate.productionDays)
  if (!promisedDeliveryEstimateDate) delete orderMetadata.delivery_estimate_date
  const sessionMetadata = shouldMarkAffiliate && promo
    ? {
        ...orderMetadata,
        affiliate_id: String(shouldMarkAffiliate.affiliateId),
        affiliate_slug: shouldMarkAffiliate.affiliateSlug,
        affiliate_promo_code: shouldMarkAffiliate.affiliatePromoCode,
      }
    : orderMetadata

  try {
    const stripe = new Stripe(process.env.STRIPE_SECRET_KEY)
    const session = await stripe.checkout.sessions.create({
      mode: 'payment',
      line_items: lineItems,
      customer_email: customer.email,
      billing_address_collection: 'auto',
      shipping_address_collection: {
        allowed_countries: [customer.country as StripeAllowedCountry],
      },
      success_url: `${STOREFRONT_URL}/grazie?session_id={CHECKOUT_SESSION_ID}`,
      cancel_url: `${STOREFRONT_URL}/checkout`,
      metadata: sessionMetadata,
      ...(shouldMarkAffiliate && promo
        ? {
            payment_intent_data: {
              metadata: {
                affiliate_id: String(shouldMarkAffiliate.affiliateId),
                affiliate_slug: shouldMarkAffiliate.affiliateSlug,
                affiliate_promo_code: shouldMarkAffiliate.affiliatePromoCode,
              },
            },
          }
        : {}),
    })

    return NextResponse.json({ checkoutUrl: session.url })
  } catch (err) {
    console.error('[stripe/checkout] Stripe session creation failed:', err)
    return NextResponse.json({ error: 'Pagamento temporaneamente non disponibile' }, { status: 502 })
  }
}
