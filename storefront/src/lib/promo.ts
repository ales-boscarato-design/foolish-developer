import {
  calculateShipping,
  getShippingZone,
  isAllowedShippingCountry,
  type AllowedShippingCountry,
} from './shipping'
import { prudentialExtraEuPriceCents } from './landed-cost-price'
import { formatMachineMoneyCents } from './money'
import {
  encodeCheckoutItemsMetadata,
  ITEMS_METADATA_CHUNK_PREFIX,
  MAX_CHECKOUT_ITEMS,
  MAX_ITEM_PRICE_CENTS,
  MAX_ITEM_QUANTITY,
  MAX_STRIPE_METADATA_VALUE_LENGTH,
} from './checkout-items-metadata'

// I tetti del carrello vivono nel modulo che serializza le righe nei metadata:
// qui restano esportati perche' li importano catalogo, affiliati e test.
export {
  MAX_CHECKOUT_ITEMS,
  MAX_ITEM_PRICE_CENTS,
  MAX_ITEM_QUANTITY,
  MAX_STRIPE_METADATA_VALUE_LENGTH,
} from './checkout-items-metadata'

export type PromoType = 'free_shipping' | 'percent_pro' | 'percent' | 'amount' | 'percent_tiered'

export interface PromoRecord {
  id?: unknown
  code?: unknown
  type?: unknown
  active?: unknown
  discountPercent?: unknown
  discountAmount?: unknown
  minSubtotalCents?: unknown
  tier2SubtotalCents?: unknown
  tier2DiscountPercent?: unknown
  expiresAt?: unknown
}

export interface CheckoutCartItem {
  productName: string
  variantLabel: string
  price: number
  quantity: number
  sku: string
}

export interface CheckoutCustomer {
  email: string
  firstName: string
  lastName: string
  name: string
  country: AllowedShippingCountry
  address: string
  city: string
  postalCode: string
  /** Sigla provincia (IT) o stato/regione, quando il percorso la conosce. Mai obbligatoria. */
  province: string | null
  phone: string
  /**
   * `true` quando nome e cognome NON sono stati raccolti separatamente ma ricavati
   * da `name` (prima parola = nome, resto = cognome). Serve a distinguere i due
   * percorsi: il checkout li raccoglie, il riordino di un ordine storico ha solo
   * il nome completo.
   */
  nameDerived: boolean
}

export interface NormalizeCheckoutCustomerOptions {
  /**
   * `true` per i percorsi che RACCOLGONO i campi strutturati (pagina checkout): un
   * valore presente ma malformato viene rifiutato, invece di essere scartato.
   *
   * I percorsi che non li raccolgono (riordino di un ordine storico) non devono
   * rifiutare un ordine leggibile: la' la provincia si scarta, non si blocca.
   * In nessun percorso la provincia e' obbligatoria.
   */
  structuredAddressCollected?: boolean
}

export interface ChargedProductLine {
  sku: string
  qty: number
  name: string
  variantLabel: string
  price: number
  unitAmountCents: number
}

export interface ValidatedPromo {
  code: string
  type: PromoType
  discountAmountCents: number
  discountPercent?: number
  freeShipping: boolean
  label: string
}

export type CheckoutPromoResult =
  | { status: 'none' }
  | { status: 'invalid' }
  | { status: 'valid'; promo: ValidatedPromo; cartSubtotalCents: number }

const PROMO_CODE_RE = /^[A-Z0-9][A-Z0-9_-]{0,63}$/
export const MAX_CART_SUBTOTAL_CENTS = 99_999_999
export const MAX_STRIPE_METADATA_KEY_LENGTH = 40

const CUSTOMER_FIELD_LIMITS = {
  email: 254,
  name: 120,
  firstName: 80,
  lastName: 80,
  address: 180,
  city: 100,
  postalCode: 32,
  province: 40,
  phone: 40,
} as const

/** Sigla di provincia italiana: due lettere, niente punti ne' spazi. */
const IT_PROVINCE_RE = /^[A-Z]{2}$/

const ITEM_FIELD_LIMITS = {
  productName: 120,
  variantLabel: 80,
  sku: 100,
} as const

function isPlainObject(value: unknown): value is Record<string, unknown> {
  if (value === null || typeof value !== 'object' || Array.isArray(value)) return false
  const prototype = Object.getPrototypeOf(value)
  return prototype === Object.prototype || prototype === null
}

function boundedString(value: unknown, maxLength: number): string | null {
  if (typeof value !== 'string') return null
  const normalized = value.trim()
  return normalized.length > 0 && normalized.length <= maxLength ? normalized : null
}

export function normalizePromoCode(value: unknown): string | null {
  if (typeof value !== 'string') return null
  const code = value.trim().toUpperCase()
  return PROMO_CODE_RE.test(code) ? code : null
}

export function parsePromoCodes(value: unknown): Record<string, string> {
  if (typeof value !== 'string') return {}

  try {
    const parsed: unknown = JSON.parse(value)
    if (!isPlainObject(parsed)) return {}

    return Object.fromEntries(
      Object.entries(parsed).filter((entry): entry is [string, string] => typeof entry[1] === 'string'),
    )
  } catch {
    return {}
  }
}

export function moneyToCents(value: unknown): number | null {
  if (typeof value !== 'number' || !Number.isFinite(value) || value < 0) return null
  const cents = Math.round(value * 100)
  return Number.isSafeInteger(cents) ? cents : null
}

/**
 * Divide un nome completo raccolto come un'unica stringa ("Mario Rossi") nelle
 * due parti che il CMS espone separatamente. Prima parola = nome, il resto =
 * cognome: e' l'unica lettura che non inventa dati. Un nome di una parola sola
 * lascia il cognome vuoto, invece di duplicarlo.
 */
export function splitFullName(fullName: string): { firstName: string; lastName: string } {
  const parts = fullName.trim().split(/\s+/).filter(Boolean)
  if (parts.length === 0) return { firstName: '', lastName: '' }
  return { firstName: parts[0]!, lastName: parts.slice(1).join(' ') }
}

export function normalizeCheckoutCustomer(
  value: unknown,
  options: NormalizeCheckoutCustomerOptions = {},
): CheckoutCustomer | null {
  if (!isPlainObject(value)) return null

  const email = boundedString(value.email, CUSTOMER_FIELD_LIMITS.email)
  const countryValue = boundedString(value.country, 2)
  const address = boundedString(value.address, CUSTOMER_FIELD_LIMITS.address)
  const city = boundedString(value.city, CUSTOMER_FIELD_LIMITS.city)
  const postalCode = boundedString(value.postalCode, CUSTOMER_FIELD_LIMITS.postalCode)
  const phone = value.phone === undefined ? '' : boundedString(value.phone, CUSTOMER_FIELD_LIMITS.phone)

  // Il nome completo e' il ripiego universale: il riordino di un ordine storico
  // ha solo quello. Nome e cognome separati, quando ci sono, vincono.
  const fullName = boundedString(value.name, CUSTOMER_FIELD_LIMITS.name)
  const rawFirstName = boundedString(value.firstName, CUSTOMER_FIELD_LIMITS.firstName)
  const rawLastName = boundedString(value.lastName, CUSTOMER_FIELD_LIMITS.lastName)
  const derivedParts = splitFullName(fullName ?? '')
  const firstName = rawFirstName ?? derivedParts.firstName
  const lastName = rawLastName ?? derivedParts.lastName
  const name = fullName ?? [firstName, lastName].filter(Boolean).join(' ')
  const nameDerived = !(rawFirstName && rawLastName)

  // La provincia e' un'informazione in piu', mai un requisito: gli ordini
  // storici e i paesi che non la usano non ce l'hanno. Un valore presente ma
  // malformato viene rifiutato solo dove la pagina lo raccoglie davvero (li' un
  // errore e' un errore del client); altrove si scarta, perche' bloccare un
  // riordino leggibile per una sigla sarebbe peggio che perdere la sigla.
  const rawProvince = value.province
  let province: string | null = null
  if (rawProvince !== undefined && rawProvince !== null && rawProvince !== '') {
    const candidate = boundedString(rawProvince, CUSTOMER_FIELD_LIMITS.province)
    if (candidate === null) {
      if (options.structuredAddressCollected) return null
    } else {
      const normalizedProvince = candidate.toUpperCase()
      if (IT_PROVINCE_RE.test(normalizedProvince)) {
        province = normalizedProvince
      } else if (options.structuredAddressCollected) {
        return null
      }
    }
  }

  const normalizedCountry = countryValue?.toUpperCase()
  if (
    !email
    || !name
    || !firstName
    || !normalizedCountry
    || !isAllowedShippingCountry(normalizedCountry)
    || !address
    || !city
    || !postalCode
    || phone === null
  ) {
    return null
  }

  return {
    email,
    firstName,
    lastName,
    name,
    country: normalizedCountry,
    address,
    city,
    postalCode,
    province,
    phone,
    nameDerived,
  }
}

export function normalizeCheckoutItems(items: unknown): CheckoutCartItem[] | null {
  if (!Array.isArray(items) || items.length === 0 || items.length > MAX_CHECKOUT_ITEMS) return null

  const normalizedItems: CheckoutCartItem[] = []
  let subtotalCents = 0
  for (const item of items) {
    if (!isPlainObject(item)) return null

    const candidate = item as {
      productName?: unknown
      variantLabel?: unknown
      price?: unknown
      quantity?: unknown
      sku?: unknown
    }
    const priceCents = moneyToCents(candidate.price)
    const quantity = candidate.quantity
    if (
      typeof candidate.productName !== 'string'
      || typeof candidate.variantLabel !== 'string'
      || typeof candidate.sku !== 'string'
      || candidate.productName.trim().length === 0
      || candidate.productName.length > ITEM_FIELD_LIMITS.productName
      || candidate.variantLabel.trim().length === 0
      || candidate.variantLabel.length > ITEM_FIELD_LIMITS.variantLabel
      || candidate.sku.trim().length === 0
      || candidate.sku.length > ITEM_FIELD_LIMITS.sku
      || priceCents === null
      || priceCents <= 0
      || priceCents > MAX_ITEM_PRICE_CENTS
      || typeof quantity !== 'number'
      || !Number.isSafeInteger(quantity)
      || quantity <= 0
      || quantity > MAX_ITEM_QUANTITY
    ) return null

    const lineCents = priceCents * quantity
    if (
      !Number.isSafeInteger(lineCents)
      || !Number.isSafeInteger(subtotalCents + lineCents)
      || subtotalCents + lineCents > MAX_CART_SUBTOTAL_CENTS
    ) return null
    subtotalCents += lineCents
    normalizedItems.push({
      productName: candidate.productName.trim(),
      variantLabel: candidate.variantLabel.trim(),
      price: priceCents / 100,
      quantity,
      sku: candidate.sku.trim(),
    })
  }

  return subtotalCents > 0 ? normalizedItems : null
}

export function cartSubtotalCents(items: unknown): number | null {
  const normalizedItems = normalizeCheckoutItems(items)
  if (!normalizedItems) return null

  return normalizedItems.reduce((subtotalCents, item) => {
    const priceCents = moneyToCents(item.price)!
    return subtotalCents + priceCents * item.quantity
  }, 0)
}

export function calculateServerShippingCostCents(
  items: unknown,
  country: unknown,
  freeShipping: boolean,
): number | null {
  const normalizedItems = normalizeCheckoutItems(items)
  const normalizedCountry = boundedString(country, 2)
  if (!normalizedItems || !normalizedCountry) return null

  const uppercaseCountry = normalizedCountry.toUpperCase()
  if (!isAllowedShippingCountry(uppercaseCountry)) return null

  const subtotalCents = cartSubtotalCents(normalizedItems)
  if (subtotalCents === null) return null

  // Extra-UE: UN SOLO prezzo, e non e' questo modulo a deciderlo. La catena
  // (quota live -> tabella in casa -> profilo del PAESE, poi margine e
  // pavimento) vive in `landed-cost-price.ts`, che e' la stessa aritmetica usata
  // da `resolveExtraEuShipping` nel checkout: qui si CHIAMA quella funzione,
  // cosi' i due percorsi non possono piu' divergere. Una seconda autorita' di
  // prezzo — come la stima sincrona del solo profilo che stava qui prima — sta
  // sotto il prezzo incassato ogni volta che la tabella o la quota lo superano
  // (misurato l'11/11/2026 su un carrello da 99,00: NO 76,54 contro 81,22,
  // GB 63,83 contro 66,51, JP 105,05 contro 111,65).
  //
  // La promo "spedizione gratuita" qui non entra: su extra-UE azzererebbe anche
  // dazi, IVA all'importazione e fee DDP, che non sono sconto.
  if (getShippingZone(uppercaseCountry) === 'EXTRA_EU') {
    return prudentialExtraEuPriceCents(uppercaseCountry, subtotalCents)
  }

  const baseShipping = calculateShipping(subtotalCents / 100, uppercaseCountry)

  // Rete di sicurezza: una destinazione che va quotata a mano non deve mai
  // uscire da qui con un numero. Oggi tutte le destinazioni con
  // `requiresQuote` sono extra-UE (gestite sopra); il controllo resta perche'
  // una zona nuova non passi muta.
  if (baseShipping.requiresQuote) return null

  const baseShippingCostCents = moneyToCents(baseShipping.cost)
  if (baseShippingCostCents === null) return null

  // La promo "spedizione gratuita" azzera la tariffa solo dove la tariffa e' il
  // solo trasporto (`freeShippingPromoAllowed`, vera per IT/EU e falsa per
  // extra-UE): quello che il cliente paga per dazi, IVA all'importazione e fee
  // DDP non e' sconto.
  const freeShippingApplied = freeShipping && baseShipping.freeShippingPromoAllowed
  return freeShippingApplied ? 0 : baseShippingCostCents
}

function isExpired(expiresAt: unknown, now: Date): boolean {
  if (expiresAt === null || expiresAt === undefined || expiresAt === '') return false
  if (typeof expiresAt !== 'string' && !(expiresAt instanceof Date)) return true

  const expiry = expiresAt instanceof Date ? expiresAt : new Date(expiresAt)
  return Number.isNaN(expiry.getTime()) || expiry.getTime() <= now.getTime()
}

function finitePositiveNumber(value: unknown): number | null {
  return typeof value === 'number' && Number.isFinite(value) && value > 0 ? value : null
}

function makeLabel(type: PromoType, discountPercent?: number): string {
  if (type === 'free_shipping') return 'Spedizione gratuita'
  if (type === 'percent_pro') return `Sconto Foolish Pro ${discountPercent}%`
  if (type === 'percent') return `Sconto ${discountPercent}%`
  if (type === 'percent_tiered') return `Sconto progressivo ${discountPercent}%`
  return 'Sconto promozionale'
}

export function calculatePromoDiscount(
  code: string,
  record: PromoRecord,
  cartSubtotalCents: number,
  now = new Date(),
): ValidatedPromo | null {
  const normalizedCode = normalizePromoCode(code)
  if (!normalizedCode || !Number.isSafeInteger(cartSubtotalCents) || cartSubtotalCents < 0) return null
  const recordCode = normalizePromoCode(record.code)
  if (!recordCode || recordCode !== normalizedCode) return null
  if (record.active !== true) return null
  if (isExpired(record.expiresAt, now)) return null

  const type = record.type
  if (type !== 'free_shipping' && type !== 'percent_pro' && type !== 'percent' && type !== 'amount' && type !== 'percent_tiered') {
    return null
  }

  if (type === 'free_shipping') {
    return {
      code: normalizedCode,
      type,
      discountAmountCents: 0,
      freeShipping: true,
      label: makeLabel(type),
    }
  }

  let discountPercent = type === 'percent_pro'
    ? (cartSubtotalCents >= 40_000 ? 20 : 15)
    : finitePositiveNumber(record.discountPercent)

  if (type === 'percent_tiered') {
    const minimum = record.minSubtotalCents
    const secondTier = record.tier2SubtotalCents
    const secondPercent = finitePositiveNumber(record.tier2DiscountPercent)
    const firstPercent = discountPercent
    if (
      !Number.isSafeInteger(minimum) || (minimum as number) <= 0
      || !Number.isSafeInteger(secondTier) || (secondTier as number) <= (minimum as number)
      || firstPercent === null || firstPercent > 100
      || secondPercent === null || secondPercent > 100
      // Progressivo: il secondo livello deve essere strettamente maggiore del primo.
      || secondPercent <= firstPercent
      || cartSubtotalCents < (minimum as number)
    ) return null
    discountPercent = cartSubtotalCents > (secondTier as number) ? secondPercent : firstPercent
  }

  if (type === 'percent_pro' || type === 'percent' || type === 'percent_tiered') {
    if (discountPercent === null || discountPercent > 100 || cartSubtotalCents <= 0) return null
    const discountAmountCents = Math.round((cartSubtotalCents * discountPercent) / 100)
    if (discountAmountCents < 0 || discountAmountCents > cartSubtotalCents) return null

    return {
      code: normalizedCode,
      type,
      discountAmountCents,
      discountPercent,
      freeShipping: false,
      label: makeLabel(type, discountPercent),
    }
  }

  const configuredAmount = finitePositiveNumber(record.discountAmount)
  const discountAmountCents = configuredAmount === null ? null : moneyToCents(configuredAmount)
  if (discountAmountCents === null || discountAmountCents <= 0 || discountAmountCents > cartSubtotalCents) return null

  return {
    code: normalizedCode,
    type,
    discountAmountCents,
    freeShipping: false,
    label: makeLabel(type),
  }
}

function chargedProductLine(
  item: CheckoutCartItem,
  qty: number,
  unitAmountCents: number,
): ChargedProductLine {
  return {
    sku: item.sku,
    qty,
    name: item.productName,
    variantLabel: item.variantLabel,
    price: unitAmountCents / 100,
    unitAmountCents,
  }
}

export function allocateProductDiscount(
  items: unknown,
  discountAmountCents: number,
): ChargedProductLine[] | null {
  const normalizedItems = normalizeCheckoutItems(items)
  if (
    !normalizedItems
    || !Number.isSafeInteger(discountAmountCents)
    || discountAmountCents < 0
  ) return null

  const subtotalCents = cartSubtotalCents(normalizedItems)
  if (subtotalCents === null || discountAmountCents > subtotalCents) return null

  const chargedLines: ChargedProductLine[] = []
  let remainingDiscountCents = discountAmountCents
  let remainingSubtotalCents = subtotalCents

  for (let index = 0; index < normalizedItems.length; index += 1) {
    const item = normalizedItems[index]!
    const unitPriceCents = moneyToCents(item.price)!
    const lineSubtotalCents = unitPriceCents * item.quantity
    const lineDiscountCents = index === normalizedItems.length - 1
      ? remainingDiscountCents
      // BigInt keeps proportional allocation exact even for large safe integer inputs.
      : Number((BigInt(remainingDiscountCents) * BigInt(lineSubtotalCents)) / BigInt(remainingSubtotalCents))
    const lowReductionCents = Math.floor(lineDiscountCents / item.quantity)
    const highReductionCents = Math.ceil(lineDiscountCents / item.quantity)
    const highReductionQty = lineDiscountCents % item.quantity
    const lowReductionQty = item.quantity - highReductionQty

    if (highReductionCents > unitPriceCents) return null
    if (lowReductionQty > 0) {
      chargedLines.push(chargedProductLine(item, lowReductionQty, unitPriceCents - lowReductionCents))
    }
    if (highReductionQty > 0) {
      chargedLines.push(chargedProductLine(item, highReductionQty, unitPriceCents - highReductionCents))
    }

    remainingDiscountCents -= lineDiscountCents
    remainingSubtotalCents -= lineSubtotalCents
  }

  if (remainingDiscountCents !== 0) return null
  return chargedLines
}

export function calculateCheckoutPromo(args: {
  promoCode?: unknown
  items: unknown
  record?: PromoRecord | null
  now?: Date
}): CheckoutPromoResult {
  const normalizedCode = normalizePromoCode(args.promoCode)
  if (args.promoCode === undefined || args.promoCode === null || args.promoCode === '') return { status: 'none' }
  if (!normalizedCode) return { status: 'invalid' }

  const subtotal = cartSubtotalCents(args.items)
  if (subtotal === null || !args.record) return { status: 'invalid' }

  const promo = calculatePromoDiscount(normalizedCode, args.record, subtotal, args.now)
  return promo ? { status: 'valid', promo, cartSubtotalCents: subtotal } : { status: 'invalid' }
}

export function buildCheckoutMetadata(args: {
  orderRef: string
  customer: CheckoutCustomer
  chargedProductLines: ChargedProductLine[]
  promo?: ValidatedPromo | null
  deliveryEstimateDate?: string
}): Record<string, string> | null {
  // Le righe viaggiano in `items_json` finche' ci stanno in un valore; oltre,
  // il modulo condiviso le divide in blocchi e lascia in `items_json` una copia
  // completa (SKU, quantita', prezzo) per i lettori della versione precedente.
  // `null` = nessuna forma leggibile per intero: il chiamante rifiuta l'ordine.
  const itemsMetadata = encodeCheckoutItemsMetadata(args.chargedProductLines)
  if (!itemsMetadata) return null

  const metadata: Record<string, string> = {
    order_ref: args.orderRef,
    customer_name: args.customer.name,
    // Nome e cognome separati: e' l'informazione che il CMS salva in due campi
    // (etichette di spedizione, corriere, fattura). Il nome completo resta per i
    // consumatori storici e per i percorsi che hanno solo quello.
    customer_first_name: args.customer.firstName,
    customer_last_name: args.customer.lastName,
    customer_country: args.customer.country,
    customer_address: `${args.customer.address}|${args.customer.city}|${args.customer.postalCode}`,
    customer_phone: args.customer.phone,
    items_json: itemsMetadata.itemsJson,
  }

  if (itemsMetadata.chunks) {
    metadata.items_json_format = 'chunks_v1'
    metadata.items_json_chunks = String(itemsMetadata.chunks.length)
    itemsMetadata.chunks.forEach((chunk, index) => {
      metadata[`${ITEMS_METADATA_CHUNK_PREFIX}${index + 1}`] = chunk
    })
  }

  // La provincia esiste solo quando il paese la usa e il cliente l'ha scritta:
  // una chiave con stringa vuota sarebbe un dato finto ("provincia: ''"), e
  // Stripe conserva i metadata vuoti come se fossero un valore.
  if (args.customer.province) metadata.customer_province = args.customer.province
  if (args.deliveryEstimateDate && /^\d{4}-\d{2}-\d{2}$/.test(args.deliveryEstimateDate)) {
    metadata.delivery_estimate_date = args.deliveryEstimateDate
  }

  if (args.promo) {
    metadata.promo_code = args.promo.code
    metadata.promo_type = args.promo.type
    metadata.promo_discount_amount_cents = String(args.promo.discountAmountCents)
    metadata.promo_discount_amount = formatMachineMoneyCents(args.promo.discountAmountCents)
    metadata.promo_free_shipping = String(args.promo.freeShipping)
    metadata.promo_discount_snapshot = JSON.stringify({
      type: args.promo.type,
      discountAmountCents: args.promo.discountAmountCents,
      discountAmount: formatMachineMoneyCents(args.promo.discountAmountCents),
      discountPercent: args.promo.discountPercent ?? null,
      freeShipping: args.promo.freeShipping,
    })
  }

  const metadataEntries = Object.entries(metadata)
  if (
    metadataEntries.length > 50
    || metadataEntries.some(([key, value]) => (
      key.length > MAX_STRIPE_METADATA_KEY_LENGTH
      || value.length > MAX_STRIPE_METADATA_VALUE_LENGTH
    ))
  ) return null

  return metadata
}

export function parseEnvPromoType(value: unknown): PromoType | null {
  return value === 'free_shipping' || value === 'percent_pro' ? value : null
}
