// Server-only builders shared by the canonical checkout and the account reorder.
// Keeping the Stripe line items and the shipping metadata in one place means the
// webhook sees the same contract from both flows: a change here cannot drift
// between "buy now" and "reorder".
import type { ExtraEuShippingResolution } from './landed-cost'
import type { ChargedProductLine } from './promo'

export interface StripeCheckoutLineItem {
  price_data: {
    currency: 'eur'
    unit_amount: number
    product_data: {
      name: string
      metadata?: { sku: string }
    }
  }
  quantity: number
}

/**
 * The exact line items the canonical checkout sends to Stripe: product rows
 * named `${name} — ${variantLabel}` with the SKU in `product_data.metadata`,
 * plus the single `Spedizione` row when shipping costs something.
 */
export function buildStripeLineItems(
  lines: ChargedProductLine[],
  shippingCostCents: number,
): StripeCheckoutLineItem[] {
  const productLines: StripeCheckoutLineItem[] = lines.map((item) => ({
    price_data: {
      currency: 'eur',
      unit_amount: item.unitAmountCents,
      product_data: {
        name: `${item.name} — ${item.variantLabel}`,
        metadata: { sku: item.sku },
      },
    },
    quantity: item.qty,
  }))

  const shippingLines: StripeCheckoutLineItem[] = shippingCostCents > 0
    ? [{
        price_data: {
          currency: 'eur',
          unit_amount: shippingCostCents,
          product_data: { name: 'Spedizione' },
        },
        quantity: 1,
      }]
    : []

  return [...productLines, ...shippingLines]
}

/** Metadata for an IT/EU flat carrier rate. */
export function buildCarrierShippingMetadata(): Record<string, string> {
  return { shipping_source: 'carrier_flat' }
}

/**
 * Metadata for a landed-cost (extra-EU) resolution. Same keys and same parcel
 * JSON shape as the canonical checkout, so the webhook and the shipping
 * pipeline read one contract.
 */
export function buildExtraEuShippingMetadata(
  resolution: ExtraEuShippingResolution,
): Record<string, string> {
  // Un'ANTEPRIMA di sola visualizzazione non e' una scelta: scrivere
  // `import_mode` su una sessione senza scelta creerebbe una pratica doganale
  // che nessuno ha deciso (DDP su un ordine DAP = paghiamo i dazi al posto del
  // cliente). Fail-closed: il metadata non si costruisce.
  if (resolution.modeChosen !== true) {
    throw new Error('import_mode senza scelta del cliente: metadata non costruito')
  }
  const metadata: Record<string, string> = {
    shipping_source: resolution.source,
    shipping_basis_cents: String(resolution.basisCostCents),
    // La modalita' doganale addebitata viaggia con l'ordine: il webhook rifiuta
    // un ordine extra-UE senza `import_mode` (creare una pratica DDP per un
    // ordine DAP ci fa pagare i dazi al posto del cliente).
    import_mode: resolution.mode,
  }
  if (resolution.quote?.checkoutInvoiceNumber) {
    metadata.shipping_quote_ref = resolution.quote.checkoutInvoiceNumber
  }
  // Il collo puo' arrivare dalla risposta anche senza una quota DDP (modalita'
  // DAP: nessuna fattura doganale, nessun `services`).
  const parcel = resolution.parcel ?? resolution.quote?.parcel ?? null
  if (parcel) {
    metadata.shipping_parcel_json = JSON.stringify({
      weight: parcel.weightKg,
      length: parcel.lengthCm,
      width: parcel.widthCm,
      height: parcel.heightCm,
      packages: parcel.packages,
    })
  }
  return metadata
}
