'use client'

import { useState, useRef, useEffect } from 'react'
import { useTranslations, useLocale } from 'next-intl'
import { useCart } from '@/lib/cart'
import { track } from '@/lib/analytics'
import {
  ALLOWED_SHIPPING_COUNTRIES,
  calculateShipping,
  freeShippingRemaining,
} from '@/lib/shipping'
import { freeShippingBadgeCopy, checkoutImportDutiesBadgeVisible } from '@/lib/free-shipping-badge'
import { eurosToDisplayCents, formatEuro, formatEuroCents, formatMoneyCents } from '@/lib/money'
import { extraEuDisplayedPriceCents } from '@/lib/landed-cost-price'
import { purchasableModes, type ImportMode, type ImportModeQuote } from '@/lib/import-mode'
import {
  planQuoteFollowUp,
  readQuoteResponse,
  QUOTE_FOLLOWUP_CAP_MS,
  type QuoteAttempt,
} from '@/lib/quote-followup'
import { CheckCircle, XCircle, Loader2 } from 'lucide-react'
import Image from 'next/image'
import Link from 'next/link'
import { cmsImageUrl } from '@/lib/cms'
import { deliveryEstimateAfterNetworkError, formatDeliveryDate } from '@/lib/delivery-estimate'
import { getPromoBarPhase, isChristmasDeliveryWindow } from '@/lib/promo-bar'
import { usePromoBarPhase } from '@/components/PromoBar'
import { readMarketingConsentFromCookieString } from '@/lib/meta-consent'

/**
 * Le risposte che significano «questa destinazione non si vende»: nessun prezzo
 * da mostrare, il cliente viene indirizzato ai contatti. Un guasto di rete o un
 * 503 non stanno qui: li' si ricade sul prezzo prudenziale come prima.
 */
const BOOKING_BLOCK_CODES = new Set([
  'uk_below_threshold',
  'uk_rate_unavailable',
  'extra_eu_no_import_mode',
  'extra_eu_no_price_base',
])

// Postal code format per country
const POSTAL_CODE_RE: Record<string, RegExp> = {
  IT: /^\d{5}$/,
  DE: /^\d{5}$/,
  FR: /^\d{5}$/,
  ES: /^\d{5}$/,
  NL: /^\d{4}\s?[A-Za-z]{2}$/,
  BE: /^\d{4}$/,
  AT: /^\d{4}$/,
  CH: /^\d{4}$/,
  PL: /^\d{2}-\d{3}$/,
  PT: /^\d{4}-\d{3}$/,
  SE: /^\d{3}\s?\d{2}$/,
  DK: /^\d{4}$/,
  NO: /^\d{4}$/,
  US: /^\d{5}(-\d{4})?$/,
  GB: /^[A-Z]{1,2}\d[A-Z\d]?\s?\d[A-Z]{2}$/i,
  CA: /^[A-Z]\d[A-Z]\s?\d[A-Z]\d$/i,
  AU: /^\d{4}$/,
  JP: /^\d{3}-?\d{4}$/,
  BR: /^\d{5}-?\d{3}$/,
}

interface AddressSuggestion {
  label: string
  road: string
  houseNumber: string
  city: string
  postcode: string
  countryCode: string
}

/**
 * Una stima vale per la destinazione e le righe che l'hanno prodotta: `key` e'
 * quella coppia, e una risposta con un'altra chiave non e' una stima di questo
 * carrello. `needsConfirmation` esiste solo per una promessa che si sta
 * ritirando (nessuna data da mostrare), non per una data normale.
 */
interface DeliveryEstimateSnapshot {
  key: string
  date: string | null
  productionDays: number | null
  needsConfirmation?: boolean
}

export default function CheckoutPage() {
  const t = useTranslations('checkout')
  // Il badge della spedizione gratuita vive nel namespace della home: e' la
  // stessa promessa, e nel checkout deve parlare della DESTINAZIONE.
  const tFreeShippingBadge = useTranslations('home.badges.freeShipping')
  const locale = useLocale()
  const { items, remove, updateQty, total } = useCart()

  // Shipping
  const [country, setCountry] = useState('')
  const [promoBarPhase, setPromoBarPhase] = useState<ReturnType<typeof getPromoBarPhase>>(null)
  usePromoBarPhase(setPromoBarPhase)
  const christmasDeliveryWindow = promoBarPhase === 'after-cutoff'
  // Destinazione + righe del carrello: e' l'identita' di un prezzo e di una
  // data. Si calcola qui perche' la stima si ricarica SOLO quando cambia.
  const cartLinesKey = JSON.stringify(items.map((item) => [item.sku, item.quantity, item.price]))
  const deliveryKey = `${country}|${cartLinesKey}|${promoBarPhase ?? 'none'}`

  // Shipping form
  // `name` resta per i paesi che raccolgono un'unica stringa; per l'Italia la
  // pagina raccoglie nome, cognome e sigla della provincia separati, perche' e'
  // cosi' che il corriere e le etichette li vogliono.
  const [form, setForm] = useState({
    name: '',
    firstName: '',
    lastName: '',
    email: '',
    address: '',
    city: '',
    postalCode: '',
    province: '',
    phone: '',
  })
  const [fiscalCode, setFiscalCode] = useState('')

  // Billing
  const [billingDifferent, setBillingDifferent] = useState(false)
  const [billing, setBilling] = useState({ name: '', address: '', city: '', postalCode: '', country: 'IT' })

  // Promo
  const [promoCode, setPromoCode] = useState('')
  const [promoStatus, setPromoStatus] = useState<'idle' | 'loading' | 'valid' | 'invalid'>('idle')
  const [promoType, setPromoType] = useState<string | null>(null)
  const [promoData, setPromoData] = useState<{ discountPercent?: number; discountAmount?: number } | null>(null)
  const [promoValidatedCartKey, setPromoValidatedCartKey] = useState<string | null>(null)
  const [promoValidatedCode, setPromoValidatedCode] = useState<string | null>(null)

  // Validation state
  const [emailStatus, setEmailStatus] = useState<'idle' | 'checking' | 'valid' | 'invalid'>('idle')
  const [postalCodeError, setPostalCodeError] = useState(false)
  const [provinceError, setProvinceError] = useState(false)
  const [phoneError, setPhoneError] = useState(false)

  // Address autocomplete
  const [suggestions, setSuggestions] = useState<AddressSuggestion[]>([])
  const [showSuggestions, setShowSuggestions] = useState(false)
  const suggestTimer = useRef<ReturnType<typeof setTimeout> | null>(null)

  // Focus state
  const [focusedField, setFocusedField] = useState<string | null>(null)

  // Payment
  const [loading, setLoading] = useState(false)
  // `shown` e' cio' che il cliente VEDE (e che parte verso il checkout);
  // `pending` e' una stima diversa arrivata dopo, in attesa del suo consenso.
  // Sono nello stesso stato perche' la decisione "mostro o chiedo?" e' una sola.
  const [estimateState, setEstimateState] = useState<{
    shown: DeliveryEstimateSnapshot | null
    pending: DeliveryEstimateSnapshot | null
  }>({ shown: null, pending: null })

  /**
   * Una sola richiesta per destinazione/carrello: niente polling. Una data gia'
   * mostrata non viene mai sostituita in silenzio — se la risposta ne porta una
   * diversa, si mette da parte e il cliente decide.
   */
  useEffect(() => {
    // Niente `setState` qui: se il paese si svuota o le righe cambiano,
    // `deliveryKey` cambia e il rendering scarta da solo la stima vecchia
    // (`activeEstimate`/`pendingForCart` la confrontano con la chiave corrente).
    // Un eventuale stato rimasto in memoria non viene letto ne' mostrato.
    if (!country || items.length === 0) return
    let cancelled = false
    const key = deliveryKey
    const syncPromoPhaseIfChanged = () => {
      const currentPhase = getPromoBarPhase(new Date())
      if (currentPhase === promoBarPhase) return false
      setPromoBarPhase(currentPhase)
      return true
    }
    // Una richiesta che non risponde mai non deve lasciare il cliente senza
    // uscita: dopo il timeout si passa dal percorso "nessuna data" e serve la
    // conferma esplicita, esattamente come per un errore di rete.
    const controller = new AbortController()
    const timeout = setTimeout(() => controller.abort(), 9_000)
    const refresh = async () => {
      // Decisione pura: nessun `setState` dentro l'aggiornamento di un altro.
      const keepOrConfirm = (next: DeliveryEstimateSnapshot | null) => setEstimateState((previous) => {
        const shown = previous.shown && previous.shown.key === key ? previous.shown : null
        if (next === null) {
          // Guasto di rete: una promessa gia' mostrata resta valida, altrimenti
          // il cliente deve confermare di proseguire senza data.
          return shown && shown.date ? previous : { shown: deliveryEstimateAfterNetworkError(key), pending: null }
        }
        // Una data mostrata non si sostituisce in silenzio.
        if (shown && shown.date && shown.date !== next.date) return { shown, pending: next }
        // Nessuna data mostrata (null) non e' una promessa: qui non c'e' niente
        // da ritirare, quindi la risposta puo' prendere il suo posto.
        return { shown: { ...next, needsConfirmation: false }, pending: null }
      })
      try {
        const response = await fetch('/api/stripe/delivery-estimate', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ country, items }),
          signal: controller.signal,
        })
        const result = await response.json() as { deliveryEstimateDate?: string | null; productionDays?: number | null }
        if (cancelled) return
        if (syncPromoPhaseIfChanged()) return
        const dateValid = result.deliveryEstimateDate === null || typeof result.deliveryEstimateDate === 'string'
        const productionValid = result.productionDays === null || typeof result.productionDays === 'number'
        if (response.ok && dateValid && productionValid) {
          keepOrConfirm({
            key,
            date: result.deliveryEstimateDate ?? null,
            productionDays: result.productionDays ?? null,
          })
        } else {
          keepOrConfirm(null)
        }
      } catch {
        if (!cancelled && !syncPromoPhaseIfChanged()) keepOrConfirm(null)
      } finally {
        clearTimeout(timeout)
      }
    }
    void refresh()
    return () => {
      cancelled = true
      controller.abort()
      clearTimeout(timeout)
    }
    // `deliveryKey` raccoglie paese e righe: il carrello e' un array nuovo a
    // ogni render e non deve rilanciare la richiesta.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [deliveryKey])

  // Extra-UE: il prezzo della riga "spedizione e import" servito dal negozio
  // (quota live sulla Pi, tabella dei prezzi reali in casa, profilo prudenziale
  // di paese come ultima rete). Il browser non calcola tariffe doganali.
  const [quotedShipping, setQuotedShipping] = useState<{
    /** Carrello + destinazione che hanno prodotto questo prezzo. */
    key: string
    costCents: number
    verified: boolean
    token: string | null
    /** Le due modalita' doganali dichiarate dal servizio (`null` = una sola opzione). */
    modes: ImportModeQuote[] | null
    /** Un gettone per modalita': ognuno congela il prezzo della PROPRIA modalita'. */
    tokens: Partial<Record<ImportMode, string | null>>
  } | null>(null)

  // Scelta del cliente fra DAP e DDP. Non e' un default: la selezione effettiva
  // si DERIVA da cio' che il servizio dichiara acquistabile (sotto), e questo
  // stato registra solo cio' che il cliente ha toccato. Cosi' un cambio di
  // destinazione o un prezzo nuovo non lascia una scelta vecchia in piedi.
  const [chosenImportMode, setChosenImportMode] = useState<ImportMode | null>(null)
  // Destinazione che il negozio non vende (UK sotto £135, nessuna modalita'
  // quotabile): nessun prezzo inventato, il cliente viene indirizzato ai contatti.
  const [quoteBlock, setQuoteBlock] = useState<{ key: string; code: string } | null>(null)

  // Cart session capture for abandoned cart flow
  useEffect(() => {
    if (!form.email || !form.email.includes('@') || items.length === 0) return

    const timer = setTimeout(() => {
      fetch('/api/email/cart-session', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ email: form.email, cartData: items }),
      }).catch(() => {}) // fire-and-forget, never block checkout
    }, 2000)

    return () => clearTimeout(timer)
  }, [form.email, items])

  // ---- Derived ----
  const cartTotal = total()
  const baseShipping = calculateShipping(cartTotal, country)
  // Extra-UE: la promo "spedizione gratuita" non si applica. Azzererebbe anche
  // dazi, IVA all'importazione e fee DDP, cioe' esattamente le voci che la
  // tariffa piatta non copriva.
  // Quello che il cliente vede: una stima che parla di QUESTO carrello e di
  // QUESTA destinazione. Una risposta vecchia non si mostra su righe nuove.
  const activeEstimate = estimateState.shown && estimateState.shown.key === deliveryKey ? estimateState.shown : null
  const productionDays = activeEstimate?.productionDays ?? 0
  const activeEstimateDate = activeEstimate?.date ?? null
  const estimateResolved = activeEstimate !== null
  // Una data diversa da quella mostrata non entra da sola: aspetta un clic.
  const pendingForCart = estimateState.pending && estimateState.pending.key === deliveryKey ? estimateState.pending : null
  const promoIsValidForCart = promoStatus === 'valid' && promoValidatedCartKey === cartLinesKey && promoValidatedCode === promoCode
  const freeShippingByPromo = promoIsValidForCart && promoType === 'free_shipping' && baseShipping.freeShippingPromoAllowed
  const shipping = freeShippingByPromo ? { ...baseShipping, cost: 0, isFree: true } : baseShipping
  const proDiscount = (promoIsValidForCart && (promoType === 'percent_pro' || promoType === 'percent' || promoType === 'percent_tiered' || promoType === 'amount'))
  ? (promoData?.discountAmount ?? 0)
  : 0
  const isExtraEuDestination = baseShipping.zone === 'EXTRA_EU'
  // Il badge qui segue l'indirizzo, non la lingua con cui e' stato aperto il
  // sito: `freeShippingRemaining` prende il paese e basta, quindi la soglia
  // mostrata e quella applicata non possono divergere. Su extra-UE la copy
  // cambia e non promette niente.
  const freeShippingBadge = freeShippingBadgeCopy(locale, baseShipping.zone)
  // Il badge «dazi e IVA inclusi» descrive un prezzo: dove il prezzo non esiste
  // (destinazione da quotare) non si mostra. La regola sta in un solo posto,
  // `checkoutImportDutiesBadgeVisible`, e non e' ricopiata qui: la condizione
  // scritta a mano nel JSX copriva due terzi dei termini e lasciava il badge
  // acceso su BR, dove la riga spedizione diceva «Da quotare».
  const showImportDutiesBadge = checkoutImportDutiesBadgeVisible({
    zone: baseShipping.zone,
    isFree: shipping.isFree,
    requiresQuote: baseShipping.requiresQuote,
  })
  // Quello che il cliente vede e' quello che paga. Sulle destinazioni extra-UE
  // il prezzo lo decide il negozio: se il server ha risposto si mostra QUEL
  // prezzo (e' lo stesso che il gettone firmato fa incassare); se la risposta
  // non e' arrivata, o e' stata rifiutata (429, 503, carrello con pack), si
  // applica la STESSA regola del server — `max(profilo di paese, tabella in
  // casa)` + margine + pavimento — non il solo profilo di paese. Con il profilo
  // e basta il cliente vedeva 50,14 e pagava 95,73 su un carrello verso il
  // Canada (misurato il 21/09/2026: 18 combinazioni su 32 divergevano, sempre
  // col cliente sotto).
  const quoteKey = `${country}|${form.city}|${form.postalCode}|${cartLinesKey}`
  // Un prezzo vale solo per il carrello e la destinazione che l'hanno prodotto:
  // un prezzo vecchio non si mostra su un carrello nuovo.
  const activeQuote = quotedShipping && quotedShipping.key === quoteKey ? quotedShipping : null
  // Destinazione che il negozio non vende (UK sotto £135, nessuna modalita'
  // quotabile): la risposta e' 409 con un codice, e qui non si mostra nessun
  // prezzo — il checkout rifiuterebbe comunque, e un prezzo a schermo su una
  // destinazione che non si vende e' la promessa che il cliente scopre rotta
  // davanti al corriere.
  const activeBlock = quoteBlock && quoteBlock.key === quoteKey ? quoteBlock : null
  // Le modalita' acquistabili dichiarate dal servizio. `activeQuote.modes` a
  // `null` significa «il servizio non espone le due modalita'»: resta UNA sola
  // opzione, con l'etichetta che quel prezzo descrive davvero (DDP).
  const selectableModes = purchasableModes(activeQuote?.modes ?? null)
  const singleMode: ImportMode | null = selectableModes.length === 1
    ? selectableModes[0]!.mode
    : activeQuote && activeQuote.modes === null ? 'ddp' : null
  // La scelta effettiva: quella del cliente se e' ancora acquistabile, altrimenti
  // la prima modalita' dichiarata. Non serve un effetto: si deriva.
  const effectiveImportMode: ImportMode | null = selectableModes.length === 0
    ? null
    : chosenImportMode && selectableModes.some((block) => block.mode === chosenImportMode)
      ? chosenImportMode
      : selectableModes[0]!.mode
  const selectedModeQuote = selectableModes.find((block) => block.mode === effectiveImportMode) ?? null
  const displayShippingCostCents = activeBlock !== null
    ? null
    : selectedModeQuote?.priceCents ?? extraEuDisplayedPriceCents({
        countryCode: country,
        goodsCents: Math.round(cartTotal * 100),
        serverQuotedCents: activeQuote?.costCents ?? null,
      })
  const displayShippingCost = displayShippingCostCents !== null
    ? displayShippingCostCents / 100
    : shipping.cost
  // Il prezzo comprende i dazi solo quando la modalita' addebitata e' DDP (o sul
  // percorso storico a una sola opzione, il cui prezzo nasce da una base
  // sdoganata). Li' una riga «i dazi li paghi alla consegna» sarebbe falsa.
  const dutiesIncludedInPrice = selectedModeQuote?.mode === 'ddp'
    || (activeQuote !== null && activeQuote.modes === null)
  const shippingPriceVerified = activeQuote?.verified === true
  const grandTotal = cartTotal + displayShippingCost - proDiscount
  const remaining = freeShippingByPromo ? 0 : freeShippingRemaining(cartTotal, country)
  // Il testo nasce da centesimi INTERI; l'euro resta il numero con cui la
  // pagina calcola (e che manda al server, che lo ignora e ricalcola dal
  // catalogo). Le due cose non si leggono a vicenda: nessun importo formattato
  // rientra in un calcolo. La spedizione usa i centesimi che il negozio ha
  // gia' prodotto quando il prezzo e' suo (extra-UE), altrimenti converte una
  // volta con la regola di sempre.
  const remainingCents = eurosToDisplayCents(remaining)
  const cartTotalCents = eurosToDisplayCents(cartTotal)
  const shippingDisplayCents = displayShippingCostCents ?? eurosToDisplayCents(shipping.cost)
  const proDiscountCents = eurosToDisplayCents(proDiscount)
  const grandTotalCents = eurosToDisplayCents(grandTotal)

  // Chiede al negozio il prezzo extra-UE della destinazione: la risposta e' la
  // stessa che il checkout ricalcola (o il gettone firmato di quel prezzo).
  //
  // Due passaggi, non un polling. Il primo parte subito e non aspetta piu' di
  // 1,5 s (regola di prodotto: il primo totale non fa attendere). Se la quota a
  // freddo — 4,5-6,5 s misurati il 02/12/2026 — non e' arrivata, il carrello
  // mostra la tabella in casa e NON mostra la scelta. Dopo ~2,5 s il carrello
  // richiede la quota UNA seconda volta: la rotta aspetta la quotazione gia' in
  // corso, quindi non nasce una seconda fattura doganale, e quando `modes`
  // arriva la scelta compare e il totale si aggiorna. Oltre il tetto
  // (`QUOTE_FOLLOWUP_CAP_MS`) si resta sulla tabella: nessuna promessa senza
  // quota. Se il secondo passaggio non serve — la prima risposta portava gia'
  // le due modalita', la destinazione non si vende, il tetto di richieste e'
  // raggiunto — non parte niente (`planQuoteFollowUp`).
  useEffect(() => {
    // Senza paese la zona non e' una destinazione: `getShippingZone('')` cade
    // su EXTRA_EU e manderebbe una quota per un paese che non esiste. Il paese
    // lo sceglie il cliente; prima non parte niente.
    if (!country || !isExtraEuDestination || items.length === 0) return
    const controller = new AbortController()
    const startedAt = Date.now()
    let cancelled = false
    let retried = false
    let firstTimer: ReturnType<typeof setTimeout> | null = null
    let retryTimer: ReturnType<typeof setTimeout> | null = null
    let budgetTimer: ReturnType<typeof setTimeout> | null = null

    const scheduleFollowUp = (attempt: QuoteAttempt) => {
      const plan = planQuoteFollowUp({
        attempt,
        alreadyRetried: retried,
        elapsedMs: Date.now() - startedAt,
      })
      if (cancelled || plan.action !== 'retry') return
      retried = true
      retryTimer = setTimeout(() => {
        void requestQuote(true)
      }, plan.delayMs)
    }

    const requestQuote = async (followUp: boolean): Promise<void> => {
      try {
        const res = await fetch('/api/spedizione/quote', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            country,
            city: form.city,
            postalCode: form.postalCode,
            items: items.map((item) => ({ sku: item.sku, quantity: item.quantity })),
            followUp,
          }),
          signal: controller.signal,
        })
        if (cancelled) return
        if (!res.ok) {
          const payload = await res.json().catch(() => null) as { code?: unknown } | null
          const code = typeof payload?.code === 'string' ? payload.code : null
          // Le destinazioni che il negozio non vende (UK sotto £135, nessuna
          // modalita' quotabile) arrivano con un codice: si mostrano come
          // blocco, non come «prezzo assente».
          if (code && BOOKING_BLOCK_CODES.has(code)) {
            setQuoteBlock({ key: quoteKey, code })
            setQuotedShipping(null)
            return
          }
          scheduleFollowUp(
            res.status === 429
              ? { status: 'rate_limited' }
              : res.status >= 500
                ? { status: 'unavailable' }
                : { status: 'rejected' },
          )
          // Un secondo passaggio fallito non cancella il prezzo gia' mostrato.
          if (!followUp) setQuotedShipping(null)
          return
        }
        const view = readQuoteResponse(await res.json())
        if (cancelled) return
        if (!view) {
          scheduleFollowUp({ status: 'unavailable' })
          if (!followUp) setQuotedShipping(null)
          return
        }
        setQuoteBlock(null)
        setQuotedShipping({
          key: quoteKey,
          costCents: view.costCents,
          verified: view.verified,
          token: view.token,
          // Le modalita' dichiarate dal servizio, cosi' come sono: il browser
          // non deduce e non ricalcola niente.
          modes: view.modes,
          tokens: view.tokens,
        })
        scheduleFollowUp({ status: 'quote', modes: view.modes !== null })
      } catch {
        if (controller.signal.aborted || cancelled) return
        scheduleFollowUp({ status: 'unavailable' })
        if (!followUp) setQuotedShipping(null)
      }
    }

    // Tetto del ciclo: oltre, una risposta che arriva non aggiorna piu' niente.
    budgetTimer = setTimeout(() => {
      cancelled = true
      controller.abort()
    }, QUOTE_FOLLOWUP_CAP_MS)

    firstTimer = setTimeout(() => {
      void requestQuote(false)
    }, 600)
    return () => {
      cancelled = true
      controller.abort()
      if (firstTimer) clearTimeout(firstTimer)
      if (retryTimer) clearTimeout(retryTimer)
      if (budgetTimer) clearTimeout(budgetTimer)
    }
    // La chiave raccoglie carrello e destinazione: il carrello e' un array nuovo
    // a ogni render e non deve rilanciare la richiesta.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [isExtraEuDestination, quoteKey])

  const validatePhone = (phone: string) => /^[\d\s+\-()\u00AD]{6,}$/.test(phone.trim())

  const validatePostalCode = (code: string, c: string) => {
    const re = POSTAL_CODE_RE[c]
    return !re || re.test(code.trim())
  }

  // La sigla di provincia non si deduce dal CAP: se il cliente la scrive deve
  // essere una sigla valida, se non la scrive l'ordine parte lo stesso.
  const validateProvince = (province: string) => /^[A-Za-z]{2}$/.test(province.trim())

  // Nome del destinatario: per l'Italia sono due campi (il corriere li vuole
  // separati), per gli altri paesi resta il nome completo in un campo solo.
  const recipientNameComplete = country === 'IT'
    ? !!form.firstName.trim() && !!form.lastName.trim()
    : !!form.name.trim()

  const canPay =
    !loading &&
    !!country &&
    (christmasDeliveryWindow || (estimateResolved && activeEstimate?.needsConfirmation !== true && pendingForCart === null)) &&
    // Destinazione che il negozio non vende (UK sotto £135, nessuna modalita'
    // quotabile): nessun pagamento, nemmeno se il resto del form e' completo.
    activeBlock === null &&
    (!isExtraEuDestination || !activeQuote || activeQuote.modes === null || effectiveImportMode !== null) &&
    !baseShipping.requiresQuote &&
    recipientNameComplete && !!form.email && !!form.address && !!form.city && !!form.postalCode &&
    !!form.phone && !phoneError && !provinceError &&
    emailStatus !== 'invalid' &&
    (!billingDifferent || (!!billing.name && !!billing.address && !!billing.city && !!billing.postalCode))

  /**
   * Il cliente accetta la stima arrivata dopo. Da qui in poi e' quella mostrata
   * E quella inviata al checkout: le due cose sono lo stesso stato.
   */
  const acceptPendingEstimate = () => {
    setEstimateState((previous) => {
      if (!previous.pending || previous.pending.key !== deliveryKey) return previous
      return { shown: { ...previous.pending, needsConfirmation: false }, pending: null }
    })
  }

  // ---- Promo ----
  const applyPromo = async () => {
    if (!promoCode.trim()) return
    const submittedCartKey = cartLinesKey
    const submittedPromoCode = promoCode
    setPromoStatus('loading')
    try {
      const res = await fetch('/api/promo/validate', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ code: promoCode, items }),
      })
      const data = await res.json()
      if (data.valid) {
        setPromoType(data.type)
        setPromoStatus('valid')
        setPromoValidatedCartKey(submittedCartKey)
        setPromoValidatedCode(submittedPromoCode)
        setPromoData(data.type === 'percent_pro' || data.type === 'percent' || data.type === 'percent_tiered'
          ? { discountPercent: data.discountPercent, discountAmount: data.discountAmount }
          : data.type === 'amount'
          ? { discountAmount: data.discountAmount }
          : null)
      } else {
        setPromoStatus('invalid')
        setPromoData(null)
        setPromoValidatedCartKey(null)
        setPromoValidatedCode(null)
      }
    } catch {
      setPromoStatus('invalid')
      setPromoData(null)
      setPromoValidatedCartKey(null)
      setPromoValidatedCode(null)
    }
  }

  const removePromo = () => {
    setPromoCode('')
    setPromoType(null)
    setPromoStatus('idle')
    setPromoData(null)
    setPromoValidatedCartKey(null)
    setPromoValidatedCode(null)
  }

  // ---- Email format validation ----
  const checkEmail = (email: string) => {
    if (!email) return
    const valid = email.includes('@') && email.split('@')[1]?.includes('.')
    setEmailStatus(valid ? 'valid' : 'invalid')
  }

  // ---- Postal code ----
  const handlePostalCodeBlur = () => {
    if (form.postalCode) setPostalCodeError(!validatePostalCode(form.postalCode, country))
  }

  const handleProvinceBlur = () => {
    setProvinceError(!!form.province.trim() && !validateProvince(form.province))
  }

  // ---- Address autocomplete ----
  const fetchSuggestions = async (q: string) => {
    if (q.length < 3) { setSuggestions([]); return }
    try {
      const res = await fetch(`/api/address/autocomplete?q=${encodeURIComponent(q)}&countrycode=${country}`)
      if (res.ok) setSuggestions(await res.json())
    } catch { /* ignore — autocomplete is best-effort */ }
  }

  const handleAddressChange = (val: string) => {
    setForm(f => ({ ...f, address: val }))
    setShowSuggestions(true)
    if (suggestTimer.current) clearTimeout(suggestTimer.current)
    suggestTimer.current = setTimeout(() => fetchSuggestions(val), 400)
  }

  const selectSuggestion = (s: AddressSuggestion) => {
    const addr = [s.road, s.houseNumber].filter(Boolean).join(' ')
    setForm(f => ({
      ...f,
      address: addr || f.address,
      city: s.city || f.city,
      postalCode: s.postcode || f.postalCode,
    }))
    if (s.postcode) setPostalCodeError(!validatePostalCode(s.postcode, country))
    setSuggestions([])
    setShowSuggestions(false)
  }

  // ---- Payment ----
  const handlePayment = async () => {
    const now = new Date()
    const currentPromoBarPhase = getPromoBarPhase(now)
    if (currentPromoBarPhase !== promoBarPhase) {
      setPromoBarPhase(currentPromoBarPhase)
      return
    }
    const christmasWindowAtSubmit = isChristmasDeliveryWindow(now)
    setLoading(true)
    try {
      const res = await fetch('/api/stripe/checkout', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          items,
          shippingCost: displayShippingCost,
          total: grandTotal,
          customer: {
            ...form,
            // `name` e' il campo che il webhook e i lettori storici usano: per
            // l'Italia lo si compone dai due campi, altrove e' quello scritto.
            name: country === 'IT' ? `${form.firstName} ${form.lastName}`.trim() : form.name,
            // La provincia esiste solo dove la si raccoglie; per gli altri paesi
            // viaggia vuota e il server la tratta come assente.
            province: country === 'IT' ? form.province : '',
            country,
          },
          fiscalCode: fiscalCode || undefined,
          billingAddress: billingDifferent ? billing : undefined,
          // Consenso marketing del visitatore: il webhook lo legge dai metadata
          // della sessione e manda la Conversions API solo se e' `true`. Un
          // consenso che resta nel browser non e' verificabile dal server, e
          // senza questo campo il Purchase server-side non partirebbe mai.
          metaConsent: readMarketingConsentFromCookieString(document.cookie),
          promoCode: promoIsValidForCart ? promoCode : undefined,
          // Extra-UE: il gettone firmato dal server con il prezzo mostrato qui.
          // Il checkout non si fida di un prezzo mandato dal browser: o
          // riconosce il gettone di QUEL carrello, o risolve da capo.
          quoteToken: (effectiveImportMode ? activeQuote?.tokens[effectiveImportMode] : null)
            ?? activeQuote?.token
            ?? undefined,
          // Modalita' doganale scelta: il server la richiede e la persiste, e
          // senza di essa un ordine extra-UE non si crea (nessun default).
          importMode: effectiveImportMode ?? undefined,
          deliveryEstimateDate: christmasWindowAtSubmit ? undefined : activeEstimateDate ?? undefined,
          discountAmount: proDiscount > 0 ? proDiscount : undefined,
          discountLabel: promoType === 'percent_pro' && promoData?.discountPercent
            ? `Sconto Foolish Pro ${promoData.discountPercent}%`
            : promoType === 'percent' && promoData?.discountPercent
            ? `Sconto ${promoData.discountPercent}%`
            : promoType === 'amount'
            ? 'Sconto promozionale'
            : undefined,
        }),
      })
      const data = await res.json()
      if (data.checkoutUrl) {
        track('checkout_started', { total: grandTotal, items: items.length, country })
        // Il redirect stronca la pagina prima che il beacon Umami parta: piccolo ritardo per farlo partire.
        setTimeout(() => window.location.assign(data.checkoutUrl), 150)
      } else if (res.status === 409 && (data.error === 'delivery_estimate_changed' || data.error === 'delivery_estimate_unavailable') && (data.deliveryEstimateDate === null || typeof data.deliveryEstimateDate === 'string') && (data.productionDays === null || typeof data.productionDays === 'number')) {
        // Il server ha ricalcolato: il valore che restituisce e' l'autorita'.
        // Non e' una sostituzione silenziosa — il cliente lo legge qui sotto.
        const nowAtResponse = new Date()
        const phaseAtResponse = getPromoBarPhase(nowAtResponse)
        if (phaseAtResponse !== promoBarPhase) {
          setPromoBarPhase(phaseAtResponse)
          return
        }
        const christmasWindowAtResponse = isChristmasDeliveryWindow(nowAtResponse)
        setEstimateState({
          shown: {
            key: deliveryKey,
            date: data.deliveryEstimateDate,
            productionDays: data.productionDays,
            needsConfirmation: data.deliveryEstimateDate === null,
          },
          pending: null,
        })
        if (christmasWindowAtResponse || data.deliveryEstimateDate === null) {
          alert(t('deliveryEstimateUnavailable'))
        } else {
          alert(t('deliveryEstimate', {
            date: formatDeliveryDate(locale, new Date(`${data.deliveryEstimateDate}T00:00:00.000Z`)),
          }))
        }
      } else {
        alert(data.error === 'product_unlisted' ? t('errorProductUnlisted') : t('errorOrder'))
      }
    } catch {
      alert(t('errorNetwork'))
    } finally {
      setLoading(false)
    }
  }

  if (items.length === 0) {
    return (
      <div className="max-w-2xl mx-auto px-4 py-24 text-center">
        <p className="text-xl font-medium mb-4">{t('empty')}</p>
        <Link href="/" className="text-sm underline" style={{ color: 'var(--accent)' }}>
          {t('backToShop')}
        </Link>
      </div>
    )
  }

  const inputBase = 'w-full px-3 py-2.5 rounded-lg border text-sm transition-[border-color,box-shadow]'

  const inputStyle = (field: string, overrideValid?: boolean) => {
    const focused = focusedField === field
    const isInvalid =
      (field === 'email' && emailStatus === 'invalid') ||
      (field === 'postalCode' && postalCodeError) ||
      (field === 'province' && provinceError) ||
      (field === 'phone' && phoneError)
    const isValid = overrideValid ||
      (field === 'email' && emailStatus === 'valid') ||
      (field === 'postalCode' && !postalCodeError && !!form.postalCode) ||
      (field === 'phone' && !phoneError && !!form.phone)
    return {
      backgroundColor: 'var(--surface-1)',
      color: 'var(--foreground)',
      transitionDuration: 'var(--dur-fast)',
      borderColor: isInvalid
        ? 'rgba(192,57,43,0.5)'
        : isValid
        ? 'rgba(90,156,82,0.4)'
        : focused
        ? 'rgba(200,169,126,0.5)'
        : 'var(--border)',
      boxShadow: isInvalid
        ? '0 0 0 3px rgba(192,57,43,0.06)'
        : focused
        ? '0 0 0 3px var(--glow-strong)'
        : 'none',
    }
  }

  return (
    <div className="max-w-4xl mx-auto px-4 py-12">
      <h1 className="text-2xl font-bold mb-8">{t('title')}</h1>

      <div className="grid md:grid-cols-[1fr_320px] gap-8">

        {/* Left column */}
        <div>
          {/* Free shipping bar */}
          {remaining > 0 && (
            <div
              className="rounded-xl p-4 mb-6 border"
              style={{ backgroundColor: 'var(--surface-1)', borderColor: '#151515' }}
            >
              <div className="flex justify-between items-center mb-3">
                <p className="text-sm" style={{ color: 'var(--muted-fg)' }}>
                  {t.rich('freeShippingAdd', {
                    // La chiave porta gia' il simbolo dopo il numero (la frase e'
                    // `Aggiungi <b>{amount}</b>` + simbolo): qui si formatta solo il
                    // numero, nella lingua della pagina.
                    amount: formatMoneyCents(locale, remainingCents),
                    b: (chunks) => (
                      <span className="font-medium" style={{ color: 'var(--accent)' }}>{chunks}</span>
                    ),
                  })}
                </p>
                <span className="text-mono text-xs" style={{ color: 'var(--muted-fg)' }}>
                  {Math.round((cartTotal / (cartTotal + remaining)) * 100)}%
                </span>
              </div>
              {/* Progress bar con dot glow */}
              <div className="relative h-0.5 rounded-full overflow-visible" style={{ backgroundColor: 'var(--border)' }}>
                <div
                  className="absolute left-0 top-0 h-0.5 rounded-full transition-[width]"
                  style={{
                    width: `${Math.min(100, (cartTotal / (cartTotal + remaining)) * 100)}%`,
                    background: 'linear-gradient(90deg, #a88b5e, var(--accent))',
                    transitionDuration: 'var(--dur-slow)',
                  }}
                >
                  <div
                    className="absolute right-0 top-1/2 -translate-y-1/2 w-2 h-2 rounded-full"
                    style={{
                      backgroundColor: 'var(--accent)',
                      boxShadow: '0 0 6px rgba(200,169,126,0.6)',
                    }}
                  />
                </div>
              </div>
            </div>
          )}
          {shipping.isFree && (
            <div
              className="flex items-center gap-2 rounded-xl p-3.5 mb-6 border text-sm font-medium"
              style={{
                backgroundColor: 'rgba(45,140,39,0.08)',
                borderColor: 'rgba(45,140,39,0.2)',
                color: '#5a9c52',
              }}
            >
              <CheckCircle size={14} />
              {t('freeShippingApplied')}
            </div>
          )}

          {/* Nessun paese scelto = nessuna destinazione: senza destinazione il
              profilo di spedizione non esiste (getShippingZone('') cade su
              extra-UE) e «da quotare» descriverebbe un ordine che non c'e'. */}
          {country && baseShipping.requiresQuote && (
            <div
              className="rounded-xl p-4 mb-6 border text-sm"
              style={{ backgroundColor: 'var(--surface-1)', borderColor: '#151515', color: 'var(--muted-fg)' }}
            >
              {t('shippingQuoteRequiredNote')}
            </div>
          )}

          {/* Cart items */}
          {estimateResolved && !christmasDeliveryWindow && (
            <div className="mb-4 rounded-lg border px-4 py-3 text-sm" style={{ borderColor: 'var(--accent)', color: 'var(--foreground)' }}>
              {activeEstimateDate ? <>
                <p className="font-medium">
                  {t('deliveryEstimate', { date: formatDeliveryDate(locale, new Date(`${activeEstimateDate}T00:00:00.000Z`)) })}
                </p>
                <p className="mt-1 text-xs" style={{ color: 'var(--muted-fg)' }}>
                  {t(baseShipping.zone === 'EXTRA_EU' ? 'deliveryTransitExtraEu' : 'deliveryTransitItEu')}
                </p>
                {productionDays > 0 && (
                  <p className="mt-1 text-xs" style={{ color: 'var(--muted-fg)' }}>
                    {t('deliveryProductionDays', { days: productionDays })}
                  </p>
                )}
                {activeEstimate?.productionDays === null && (
                  <p className="mt-1 text-xs" style={{ color: 'var(--muted-fg)' }}>{t('deliveryProductionUnknown')}</p>
                )}
              </> : <>
                <p className="font-medium">{t('deliveryEstimateUnavailable')}</p>
                {activeEstimate?.needsConfirmation && (
                  <button
                    type="button"
                    className="mt-2 underline"
                    onClick={() => setEstimateState((previous) => (
                      previous.shown
                        ? { ...previous, shown: { ...previous.shown, needsConfirmation: false } }
                        : previous
                    ))}
                  >
                    {t('deliveryEstimateConfirmWithoutDate')}
                  </button>
                )}
              </>}
            </div>
          )}
          {/* Una stima nuova non prende il posto di quella gia' mostrata se non
              con un clic: fino ad allora il pagamento resta disabilitato. */}
          {pendingForCart && !christmasDeliveryWindow && (
            <div className="mb-4 rounded-lg border px-4 py-3 text-sm" style={{ borderColor: 'var(--accent)', color: 'var(--foreground)' }}>
              <p className="font-medium">
                {pendingForCart.date
                  ? t('deliveryEstimate', { date: formatDeliveryDate(locale, new Date(`${pendingForCart.date}T00:00:00.000Z`)) })
                  : t('deliveryEstimateUnavailable')}
              </p>
              <button type="button" className="mt-2 underline" onClick={acceptPendingEstimate}>
                {pendingForCart.date ? t('deliveryEstimateConfirmChangedDate') : t('deliveryEstimateConfirmWithoutDate')}
              </button>
            </div>
          )}
          <div className="space-y-4">
            {items.map((item) => (
              <div key={item.sku} className="flex gap-4 p-4 rounded-lg border" style={{ borderColor: 'var(--border)', backgroundColor: 'var(--card)' }}>
                {item.image && (
                  <div className="w-16 h-16 rounded overflow-hidden flex-shrink-0 relative border" style={{ backgroundColor: 'var(--muted)', border: '1px solid var(--surface-3)' }}>
                    <Image src={cmsImageUrl(item.image)} alt={item.productName} fill className="object-cover" sizes="64px" />
                  </div>
                )}
                <div className="flex-1 min-w-0">
                  <div className="flex items-center gap-2 flex-wrap">
                    <p className="font-medium text-sm">{item.productName}</p>
                    {item.packName && (
                      <span
                        className="text-label px-1.5 py-0.5 rounded border"
                        style={{
                          backgroundColor: 'rgba(200,169,126,0.08)',
                          borderColor: 'rgba(200,169,126,0.2)',
                          color: 'var(--accent)',
                        }}
                      >
                        {item.packName}
                      </span>
                    )}
                  </div>
                  <p className="text-xs mt-0.5" style={{ color: 'var(--muted-fg)' }}>{item.variantLabel}</p>
                  {Object.keys(item.selectedAttrs).length > 0 && (
                    <div className="text-xs mt-1 space-y-0.5">
                      {Object.entries(item.selectedAttrs).map(([key, val]) => (
                        <p key={key} style={{ color: 'var(--muted-fg)' }}>
                          <span className="capitalize">{key.replace(/_/g, ' ')}</span>: <span className="capitalize">{val.replace(/-/g, ' ')}</span>
                        </p>
                      ))}
                    </div>
                  )}
                  <div className="flex items-center gap-3 mt-2">
                    <div className="flex items-center gap-1 border rounded" style={{ borderColor: 'var(--border)' }}>
                      <button className="w-7 h-7 flex items-center justify-center text-sm" onClick={() => updateQty(item.sku, item.quantity - 1)}>−</button>
                      <span className="w-6 text-center text-sm">{item.quantity}</span>
                      <button className="w-7 h-7 flex items-center justify-center text-sm" onClick={() => updateQty(item.sku, item.quantity + 1)}>+</button>
                    </div>
                    <button
                      onClick={() => remove(item.sku)}
                      className="text-xs transition-colors"
                      style={{ color: 'var(--muted-fg)', transitionDuration: 'var(--dur-fast)' }}
                      onMouseEnter={(e) => { (e.currentTarget as HTMLElement).style.color = 'var(--limited)' }}
                      onMouseLeave={(e) => { (e.currentTarget as HTMLElement).style.color = 'var(--muted-fg)' }}
                    >
                      <span aria-hidden>✕</span> {t('promoRemove')}
                    </button>
                  </div>
                </div>
                <div className="text-right flex-shrink-0 flex flex-col justify-start gap-0.5">
                  {item.originalUnitPrice && (
                    <span className="text-xs line-through" style={{ color: 'var(--muted-fg)', opacity: 0.5 }}>
                      {formatEuro(locale, item.originalUnitPrice * item.quantity)}
                    </span>
                  )}
                  <span className="text-mono font-semibold text-sm">
                    {formatEuro(locale, item.price * item.quantity)}
                  </span>
                </div>
              </div>
            ))}
          </div>

          {/* Shipping form */}
          <div className="mt-8 space-y-4">
            <h2 className="font-semibold text-lg">{t('shippingTitle')}</h2>

            {/* Country */}
            <select
              value={country}
              onChange={(e) => { setCountry(e.target.value); setPostalCodeError(false); setProvinceError(false) }}
              onFocus={() => setFocusedField('country')}
              onBlur={() => setFocusedField(null)}
              className={inputBase}
              style={inputStyle('country', !!country)}
            >
              <option value="" disabled>{t('shippingTitle')}</option>
              {ALLOWED_SHIPPING_COUNTRIES.map((code) => (
                <option key={code} value={code}>{t(`countries.${code}`)}</option>
              ))}
            </select>

            {/* Recipient name: Italy collects first and last name separately */}
            {country === 'IT' ? (
              <div className="grid grid-cols-2 gap-3">
                <div className="relative">
                  <input
                    type="text"
                    placeholder={t('fields.firstName')}
                    value={form.firstName}
                    onChange={(e) => setForm(f => ({ ...f, firstName: e.target.value }))}
                    onFocus={() => setFocusedField('firstName')}
                    onBlur={() => setFocusedField(null)}
                    className={inputBase}
                    style={inputStyle('firstName', !!form.firstName)}
                    autoComplete="given-name"
                  />
                  {form.firstName && (
                    <CheckCircle size={14} className="absolute right-3 top-1/2 -translate-y-1/2 pointer-events-none" style={{ color: '#5a9c52' }} />
                  )}
                </div>
                <div className="relative">
                  <input
                    type="text"
                    placeholder={t('fields.lastName')}
                    value={form.lastName}
                    onChange={(e) => setForm(f => ({ ...f, lastName: e.target.value }))}
                    onFocus={() => setFocusedField('lastName')}
                    onBlur={() => setFocusedField(null)}
                    className={inputBase}
                    style={inputStyle('lastName', !!form.lastName)}
                    autoComplete="family-name"
                  />
                  {form.lastName && (
                    <CheckCircle size={14} className="absolute right-3 top-1/2 -translate-y-1/2 pointer-events-none" style={{ color: '#5a9c52' }} />
                  )}
                </div>
              </div>
            ) : (
              <div className="relative">
                <input
                  type="text"
                  placeholder={t('fields.name')}
                  value={form.name}
                  onChange={(e) => setForm(f => ({ ...f, name: e.target.value }))}
                  onFocus={() => setFocusedField('name')}
                  onBlur={() => setFocusedField(null)}
                  className={inputBase}
                  style={inputStyle('name', !!form.name)}
                  autoComplete="name"
                />
                {form.name && (
                  <CheckCircle size={14} className="absolute right-3 top-1/2 -translate-y-1/2 pointer-events-none" style={{ color: '#5a9c52' }} />
                )}
              </div>
            )}

            {/* Email + MX check */}
            <div>
              <div className="relative">
                <input
                  type="email"
                  placeholder={t('fields.email')}
                  value={form.email}
                  onChange={(e) => { setForm(f => ({ ...f, email: e.target.value })); if (emailStatus !== 'idle') setEmailStatus('idle') }}
                  onFocus={() => setFocusedField('email')}
                  onBlur={(e) => { setFocusedField(null); checkEmail(e.target.value) }}
                  className={`${inputBase} pr-8`}
                  style={inputStyle('email')}
                />
                {emailStatus === 'checking' && <Loader2 size={14} className="absolute right-3 top-1/2 -translate-y-1/2 animate-spin pointer-events-none" style={{ color: 'var(--muted-fg)' }} />}
                {emailStatus === 'invalid' && <XCircle size={14} className="absolute right-3 top-1/2 -translate-y-1/2 pointer-events-none" style={{ color: 'var(--limited)' }} />}
                {emailStatus === 'valid' && <CheckCircle size={14} className="absolute right-3 top-1/2 -translate-y-1/2 pointer-events-none" style={{ color: '#5a9c52' }} />}
              </div>
              {emailStatus === 'invalid' && (
                <p className="text-xs mt-1" style={{ color: 'var(--limited)' }}>{t('emailInvalidRecheck')}</p>
              )}
            </div>

            {/* Phone */}
            <div>
              <div className="relative">
                <input
                  type="tel"
                  placeholder={t('fields.phone')}
                  value={form.phone}
                  onChange={(e) => { setForm(f => ({ ...f, phone: e.target.value })); if (phoneError) setPhoneError(false) }}
                  onFocus={() => setFocusedField('phone')}
                  onBlur={(e) => { setFocusedField(null); if (e.target.value) setPhoneError(!validatePhone(e.target.value)) }}
                  className={`${inputBase} pr-8`}
                  style={inputStyle('phone')}
                />
                {phoneError && <XCircle size={14} className="absolute right-3 top-1/2 -translate-y-1/2 pointer-events-none" style={{ color: 'var(--limited)' }} />}
                {!phoneError && form.phone && <CheckCircle size={14} className="absolute right-3 top-1/2 -translate-y-1/2 pointer-events-none" style={{ color: '#5a9c52' }} />}
              </div>
              {phoneError && (
                <p className="text-xs mt-1" style={{ color: 'var(--limited)' }}>{t('phoneInvalid')}</p>
              )}
            </div>

            {/* Address + Nominatim autocomplete */}
            <div className="relative">
              <input
                type="text"
                placeholder={t('fields.address')}
                value={form.address}
                onChange={(e) => handleAddressChange(e.target.value)}
                onBlur={() => { setFocusedField(null); setTimeout(() => setShowSuggestions(false), 150) }}
                onFocus={() => { setFocusedField('address'); if (suggestions.length > 0) setShowSuggestions(true) }}
                className={inputBase}
                style={inputStyle('address', !!form.address)}
                autoComplete="off"
              />
              {form.address && (
                <CheckCircle size={14} className="absolute right-3 top-1/2 -translate-y-1/2 pointer-events-none" style={{ color: '#5a9c52' }} />
              )}
              {showSuggestions && suggestions.length > 0 && (
                <div
                  className="absolute z-50 w-full mt-1 rounded border shadow-lg overflow-hidden"
                  style={{ backgroundColor: 'var(--card)', borderColor: 'var(--border)' }}
                >
                  {suggestions.map((s, i) => (
                    <button
                      key={i}
                      type="button"
                      onMouseDown={() => selectSuggestion(s)}
                      className="w-full text-left px-3 py-2 text-xs transition-opacity hover:opacity-70 border-b last:border-b-0"
                      style={{ borderColor: 'var(--border)', color: 'var(--foreground)', backgroundColor: 'var(--card)' }}
                    >
                      {s.label}
                    </button>
                  ))}
                </div>
              )}
            </div>

            {/* City */}
            <div className="relative">
              <input
                type="text"
                placeholder={t('fields.city')}
                value={form.city}
                onChange={(e) => setForm(f => ({ ...f, city: e.target.value }))}
                onFocus={() => setFocusedField('city')}
                onBlur={() => setFocusedField(null)}
                className={inputBase}
                style={inputStyle('city', !!form.city)}
              />
              {form.city && (
                <CheckCircle size={14} className="absolute right-3 top-1/2 -translate-y-1/2 pointer-events-none" style={{ color: '#5a9c52' }} />
              )}
            </div>

            {/* Postal code + format validation */}
            <div>
              <div className="relative">
                <input
                  type="text"
                  placeholder={t('fields.postalCode')}
                  value={form.postalCode}
                  onChange={(e) => { setForm(f => ({ ...f, postalCode: e.target.value })); if (postalCodeError) setPostalCodeError(false) }}
                  onFocus={() => setFocusedField('postalCode')}
                  onBlur={() => { setFocusedField(null); handlePostalCodeBlur() }}
                  className={inputBase}
                  style={inputStyle('postalCode')}
                />
                {postalCodeError && <XCircle size={14} className="absolute right-3 top-1/2 -translate-y-1/2 pointer-events-none" style={{ color: 'var(--limited)' }} />}
                {!postalCodeError && form.postalCode && <CheckCircle size={14} className="absolute right-3 top-1/2 -translate-y-1/2 pointer-events-none" style={{ color: '#5a9c52' }} />}
              </div>
              {postalCodeError && (
                <p className="text-xs mt-1" style={{ color: 'var(--limited)' }}>{t('postalCodeInvalidFor', { country })}</p>
              )}
            </div>

            {/* Provincia — Italia. Facoltativa: senza sigla l'ordine parte lo
                stesso, e il server la salva vuota invece di inventarla. */}
            {country === 'IT' && (
              <div>
                <div className="relative">
                  <input
                    type="text"
                    maxLength={2}
                    placeholder={t('fields.province')}
                    value={form.province}
                    onChange={(e) => {
                      setForm(f => ({ ...f, province: e.target.value.toUpperCase() }))
                      if (provinceError) setProvinceError(false)
                    }}
                    onFocus={() => setFocusedField('province')}
                    onBlur={() => { setFocusedField(null); handleProvinceBlur() }}
                    className={inputBase}
                    style={inputStyle('province', !!form.province && !provinceError)}
                    autoComplete="address-level1"
                  />
                  {form.province && !provinceError && (
                    <CheckCircle size={14} className="absolute right-3 top-1/2 -translate-y-1/2 pointer-events-none" style={{ color: '#5a9c52' }} />
                  )}
                </div>
                {provinceError && (
                  <p className="text-xs mt-1" style={{ color: 'var(--limited)' }}>{t('provinceInvalid')}</p>
                )}
              </div>
            )}

            {/* Codice Fiscale / P.IVA — Italy only */}
            {country === 'IT' && (
              <div className="relative">
                <input
                  type="text"
                  placeholder={t('fields.fiscalCode')}
                  value={fiscalCode}
                  onChange={(e) => setFiscalCode(e.target.value.toUpperCase())}
                  onFocus={() => setFocusedField('fiscalCode')}
                  onBlur={() => setFocusedField(null)}
                  className={inputBase}
                  style={inputStyle('fiscalCode', !!fiscalCode)}
                />
                {fiscalCode && (
                  <CheckCircle size={14} className="absolute right-3 top-1/2 -translate-y-1/2 pointer-events-none" style={{ color: '#5a9c52' }} />
                )}
              </div>
            )}
          </div>

          {/* Billing address */}
          <div className="mt-6 space-y-3">
            <label className="flex items-center gap-2 cursor-pointer text-sm select-none">
              <input
                type="checkbox"
                checked={!billingDifferent}
                onChange={(e) => setBillingDifferent(!e.target.checked)}
                className="rounded"
              />
              {t('billingSameAsShipping')}
            </label>

            {billingDifferent && (
              <div className="space-y-3 p-4 rounded-lg border" style={{ borderColor: 'var(--border)', backgroundColor: 'var(--muted)' }}>
                <h3 className="font-medium text-sm">{t('billingTitle')}</h3>

                <input
                  type="text"
                  placeholder={t('fields.name')}
                  value={billing.name}
                  onChange={(e) => setBilling(b => ({ ...b, name: e.target.value }))}
                  className={inputBase}
                  style={{ backgroundColor: 'var(--card)', borderColor: 'var(--border)', color: 'var(--foreground)' }}
                />
                <input
                  type="text"
                  placeholder={t('fields.address')}
                  value={billing.address}
                  onChange={(e) => setBilling(b => ({ ...b, address: e.target.value }))}
                  className={inputBase}
                  style={{ backgroundColor: 'var(--card)', borderColor: 'var(--border)', color: 'var(--foreground)' }}
                />
                <div className="grid grid-cols-2 gap-3">
                  <input
                    type="text"
                    placeholder={t('fields.city')}
                    value={billing.city}
                    onChange={(e) => setBilling(b => ({ ...b, city: e.target.value }))}
                    className={inputBase}
                    style={{ backgroundColor: 'var(--card)', borderColor: 'var(--border)', color: 'var(--foreground)' }}
                  />
                  <input
                    type="text"
                    placeholder={t('fields.postalCode')}
                    value={billing.postalCode}
                    onChange={(e) => setBilling(b => ({ ...b, postalCode: e.target.value }))}
                    className={inputBase}
                    style={{ backgroundColor: 'var(--card)', borderColor: 'var(--border)', color: 'var(--foreground)' }}
                  />
                </div>
                <select
                  value={billing.country}
                  onChange={(e) => setBilling(b => ({ ...b, country: e.target.value }))}
                  className={inputBase}
                  style={{ backgroundColor: 'var(--card)', borderColor: 'var(--border)', color: 'var(--foreground)' }}
                >
                  {ALLOWED_SHIPPING_COUNTRIES.map((code) => (
                    <option key={code} value={code}>{t(`countries.${code}`)}</option>
                  ))}
                </select>
              </div>
            )}
          </div>
        </div>

        {/* Order summary — sticky sidebar */}
        <div className="sticky top-20 h-fit">
          <div className="rounded-lg border p-5 space-y-3" style={{ borderColor: 'var(--border)', backgroundColor: 'var(--card)' }}>
            <h2 className="font-semibold">{t('summaryTitle')}</h2>

            {/* Riepilogo */}
            <div className="space-y-0 mb-3">
              <p className="text-label mb-3" style={{ color: 'var(--muted-fg)' }}>{t('orderSummary')}</p>

              <div className="flex justify-between py-2" style={{ borderBottom: '1px solid var(--surface-3)' }}>
                <span className="text-sm" style={{ color: 'var(--muted-fg)' }}>{t('labelSubtotal')}</span>
                <span className="text-mono text-sm">{formatEuroCents(locale, cartTotalCents)}</span>
              </div>

              <div className="flex justify-between py-2" style={{ borderBottom: '1px solid var(--surface-3)' }}>
                <span className="text-sm" style={{ color: 'var(--muted-fg)' }}>{country ? t('labelShipping', { country }) : t('shippingTitle')}</span>
                <span className="text-mono text-sm" style={{ color: shipping.isFree ? '#5a9c52' : 'var(--foreground)' }}>
                  {/* Senza paese non esiste una tariffa di zona da mostrare: un
                      importo qui sarebbe il prezzo di una destinazione inventata. */}
                  {!country
                    ? '—'
                    : activeBlock
                    ? t('shippingQuoteRequired')
                    : baseShipping.requiresQuote
                    ? t('shippingQuoteRequired')
                    : shipping.isFree ? t('labelFree') : formatEuroCents(locale, shippingDisplayCents)}
                </span>
              </div>

              {/* Scelta DAP / DDP: due modalita' dichiarate dal servizio, con il
                  prezzo di ciascuna. Il cliente sceglie QUI, e la scelta viaggia
                  con l'ordine (`import_mode`) fino alla pratica di spedizione.
                  Con una sola modalita' acquistabile non c'e' niente da
                  scegliere: resta la sua etichetta, che dice chi paga i dazi. */}
              {isExtraEuDestination && !activeBlock && (selectableModes.length > 0 || singleMode !== null) && (
                <div className="pb-2 space-y-2">
                  <p className="text-xs font-medium" style={{ color: 'var(--foreground)' }}>{t('importModeTitle')}</p>
                  {selectableModes.length > 1 && selectableModes.map((block) => (
                    <label key={block.mode} className="flex items-start gap-2 cursor-pointer">
                      <input
                        type="radio"
                        name="import-mode"
                        value={block.mode}
                        checked={effectiveImportMode === block.mode}
                        onChange={() => setChosenImportMode(block.mode)}
                        className="mt-1"
                      />
                      <span className="text-xs" style={{ color: 'var(--muted-fg)' }}>
                        {t(block.mode === 'dap' ? 'importModeDapLabel' : 'importModeDdpLabel')}
                        {' '}
                        <span className="text-mono" style={{ color: 'var(--foreground)' }}>
                          {formatEuroCents(locale, block.priceCents ?? 0)}
                        </span>
                      </span>
                    </label>
                  ))}
                  {singleMode !== null && (
                    <p className="text-xs" style={{ color: 'var(--muted-fg)' }}>
                      {t(singleMode === 'dap' ? 'importModeDapLabel' : 'importModeDdpLabel')}
                    </p>
                  )}
                </div>
              )}

              {activeBlock && (
                <p className="text-xs pb-2" style={{ color: 'var(--foreground)' }}>
                  {t(activeBlock.code === 'uk_below_threshold' ? 'importModeUkBelowThresholdNote' : 'importModeUnavailableNote')}
                </p>
              )}

              {showImportDutiesBadge && !dutiesIncludedInPrice && (
                <>
                  <p className="text-xs font-medium pb-1" style={{ color: 'var(--foreground)' }}>
                    {tFreeShippingBadge(freeShippingBadge.titleKey)}
                  </p>
                  <p className="text-xs pb-1" style={{ color: 'var(--muted-fg)' }}>
                    {tFreeShippingBadge(freeShippingBadge.bodyKey)}
                  </p>
                  <p className="text-xs pb-2" style={{ color: 'var(--muted-fg)' }}>
                    {shippingPriceVerified
                      ? t('shippingVerifiedNote')
                      : t('shippingPrudentialNote')}
                  </p>
                </>
              )}

              {/* Destinazione da quotare: nessun prezzo esiste, quindi niente badge
                  «dazi e IVA inclusi». La spiegazione sta nel banner sopra il
                  carrello (`shippingQuoteRequiredNote`), una volta sola: qui il
                  riepilogo mostra gia' «Da quotare» nella riga spedizione. */}

              {proDiscount > 0 && (
                <div className="flex justify-between py-2" style={{ borderBottom: '1px solid var(--surface-3)' }}>
                  <span className="text-sm" style={{ color: 'var(--muted-fg)' }}>
                    {promoData?.discountPercent
                      ? t('labelDiscountPercent', { percent: promoData.discountPercent })
                      : t('labelDiscount')}
                  </span>
                  <span className="text-mono text-sm" style={{ color: '#5a9c52' }}>−{formatEuroCents(locale, proDiscountCents)}</span>
                </div>
              )}
            </div>

            {/* Divider */}
            <div className="h-px mb-3" style={{ backgroundColor: 'var(--border)' }} />

            {/* Totale */}
            <div className="flex justify-between items-baseline mb-4">
              <span className="text-sm font-medium">{t('labelTotalVatIncluded')}</span>
              <span className="text-mono font-bold" style={{ fontSize: 22, color: 'var(--accent)', letterSpacing: '-0.01em' }}>
                {formatEuroCents(locale, grandTotalCents)}
              </span>
            </div>

            {/* Promo code */}
            <div className="border-t pt-3" style={{ borderColor: 'var(--border)' }}>
              <div className="flex gap-2 mb-2">
                <input
                  className={`${inputBase} flex-1 text-mono uppercase`}
                  style={inputStyle('promo')}
                  placeholder={t('promoCodePlaceholder')}
                  value={promoCode}
                  onChange={(e) => setPromoCode(e.target.value.toUpperCase())}
                  onFocus={() => setFocusedField('promo')}
                  onBlur={() => setFocusedField(null)}
                  disabled={promoIsValidForCart}
                />
                <button
                  onClick={applyPromo}
                  disabled={promoStatus === 'loading' || promoIsValidForCart || !promoCode.trim()}
                  className="text-label px-4 rounded-lg border flex-shrink-0 transition-[border-color,background-color] disabled:opacity-40"
                  style={{
                    borderColor: 'rgba(200,169,126,0.2)',
                    color: 'var(--accent)',
                    transitionDuration: 'var(--dur-fast)',
                  }}
                >
                  {promoStatus === 'loading' ? <Loader2 size={14} className="animate-spin" /> : t('promoApply')}
                </button>
              </div>
              {promoIsValidForCart && (
                <div
                  className="flex items-center justify-between p-3 rounded-lg border text-sm"
                  style={{
                    backgroundColor: 'rgba(45,140,39,0.08)',
                    borderColor: 'rgba(45,140,39,0.2)',
                    color: '#5a9c52',
                  }}
                >
                  <span className="flex items-center gap-2">
                    <CheckCircle size={14} />
                    {promoCode} · {
                      promoData?.discountPercent
                        ? `−${promoData.discountPercent}%`
                        : promoType === 'amount' && promoData?.discountAmount
                        ? `−${formatEuro(locale, promoData.discountAmount)}`
                        : freeShippingByPromo
                        ? t('promoFreeShippingShort')
                        : t('promoFreeShippingNotApplicable')
                    }
                  </span>
                  <button onClick={removePromo} className="text-label" style={{ color: 'var(--muted-fg)' }}>
                    {t('promoRemove')}
                  </button>
                </div>
              )}
              {promoStatus === 'invalid' && (
                <p className="flex items-center gap-1.5 text-xs mt-1" style={{ color: 'var(--limited)' }}>
                  <XCircle size={12} /> {t('promoInvalidExpired')}
                </p>
              )}
            </div>

            <button
              onClick={handlePayment}
              disabled={!canPay}
              className="relative w-full overflow-hidden rounded-lg text-label font-semibold flex items-center justify-center gap-2 transition-opacity disabled:opacity-40"
              style={{ height: 56, backgroundColor: 'var(--accent)', color: '#080808' }}
            >
              <span
                className="absolute inset-0 pointer-events-none"
                style={{ background: 'linear-gradient(135deg, rgba(255,255,255,0.18) 0%, transparent 55%)' }}
                aria-hidden
              />
              {loading
                ? <Loader2 size={18} className="animate-spin" />
                : <>{t('pay', { amount: formatMoneyCents(locale, grandTotalCents) })}</>
              }
            </button>
            <p className="text-center mt-2.5 text-xs" style={{ color: 'var(--muted-fg)' }}>
              <span aria-hidden>🔒</span> {t('securePaymentNote')}
            </p>
          </div>
        </div>
      </div>
    </div>
  )
}
