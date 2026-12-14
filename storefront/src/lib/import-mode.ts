/**
 * Scelta DAP / DDP per le destinazioni extra-UE — contratto e guardie PURE.
 *
 * Perche' esiste: il servizio di quota dichiara, per ogni destinazione extra-UE,
 * DUE modalita' con il proprio prezzo (`modes`, card t_53cd34a8). Il negozio non
 * deduce, non sottrae componenti e non ricalcola dazi: legge cio' che il servizio
 * dichiara e addebita il `price_cents` della modalita' scelta.
 *
 * Le due modalita' non sono due arrotondamenti dello stesso prezzo:
 *
 *  - DAP, la modalita' normale: qui si paga il trasporto (piu' l'assicurazione);
 *    dazi e IVA all'importazione li paga il destinatario alla consegna.
 *  - DDP, che dichiara solo UPS e costa molto: il prezzo comprende dazi, IVA
 *    all'importazione e la fee DDP.
 *
 * Perche' la scelta si PERSISTE (`import_mode`) e perche' manca il default: il
 * costo dell'errore e' asimmetrico e misurato. Creare una pratica DDP per un
 * ordine DAP ci fa pagare i dazi al posto del cliente (ordine 31, Basilea:
 * 47,72 EUR di costo contro 14,99 incassati). Un valore assente, doppio o
 * ignorato non si interpreta: si fallisce chiuso.
 *
 * Questo modulo non ha credenziali e non fa rete: gira anche nel browser, e la
 * pagina di checkout usa gli stessi tipi e le stesse regole del server.
 */

export const IMPORT_MODES = ['dap', 'ddp'] as const

export type ImportMode = (typeof IMPORT_MODES)[number]

/** Una modalita' come la dichiara il servizio di quota. */
export interface ImportModeQuote {
  mode: ImportMode
  available: boolean
  /** Prezzo della modalita', in CENTESIMI INTERI. `null` quando non disponibile. */
  priceCents: number | null
  carrier: string | null
  /** Perche' non e' disponibile (`carrier_without_ddp`, `missing_profile`, ...). */
  reason: string | null
}

/** Una modalita' non disponibile non porta un prezzo: il contratto lo vieta. */
export function isImportMode(value: unknown): value is ImportMode {
  return value === 'dap' || value === 'ddp'
}

function boundedString(value: unknown, maxLength: number): string | null {
  if (typeof value !== 'string') return null
  const trimmed = value.trim()
  if (trimmed.length === 0 || trimmed.length > maxLength) return null
  return trimmed
}

function positiveIntCents(value: unknown): number | null {
  if (typeof value !== 'number' || !Number.isSafeInteger(value) || value <= 0) return null
  return value
}

/**
 * Legge il campo `modes` della risposta del servizio di quota.
 *
 * Restituisce `null` quando il servizio NON espone le due modalita' (versione
 * precedente del contratto): in quel caso non si inventa niente, il negozio
 * resta sul percorso a una sola opzione. Una risposta che dichiara `modes` in
 * una forma che il contratto non ammette (una modalita' sola, un doppione, una
 * modalita' non disponibile CON un prezzo, un prezzo non intero) viene scartata
 * per intero: e' un guasto del servizio, non un prezzo da incassare.
 */
export function parseQuoteModes(value: unknown): ImportModeQuote[] | null {
  if (!value || typeof value !== 'object') return null
  const raw = (value as Record<string, unknown>).modes
  if (!Array.isArray(raw) || raw.length !== 2) return null

  const parsed: ImportModeQuote[] = []
  for (const entry of raw) {
    if (!entry || typeof entry !== 'object') return null
    const block = entry as Record<string, unknown>
    if (!isImportMode(block.mode)) return null
    if (typeof block.available !== 'boolean') return null

    if (block.available) {
      const priceCents = positiveIntCents(block.price_cents)
      const carrier = boundedString(block.carrier, 40)
      // Una modalita' "disponibile" senza prezzo intero o senza corriere non e'
      // acquistabile: il contratto la rifiuta e il negozio non la mostra.
      if (priceCents === null || carrier === null) return null
      if (block.reason !== null && block.reason !== undefined) return null
      parsed.push({ mode: block.mode, available: true, priceCents, carrier, reason: null })
      continue
    }

    // `available:false` OBBLIGA `price_cents:null` e una ragione dichiarata.
    if (block.price_cents !== null && block.price_cents !== undefined) return null
    const reason = boundedString(block.reason, 60)
    if (reason === null) return null
    parsed.push({ mode: block.mode, available: false, priceCents: null, carrier: null, reason })
  }

  const modes = parsed.map((block) => block.mode).sort().join(',')
  if (modes !== 'dap,ddp') return null
  return parsed
}

/** Le modalita' realmente acquistabili, nell'ordine DAP/DDP del contratto. */
export function purchasableModes(modes: readonly ImportModeQuote[] | null): ImportModeQuote[] {
  if (!modes) return []
  return modes.filter((block) => block.available && block.priceCents !== null)
}

export function modeQuote(modes: readonly ImportModeQuote[] | null, mode: ImportMode): ImportModeQuote | null {
  if (!modes) return null
  return modes.find((block) => block.mode === mode) ?? null
}

export type ImportModeDecision =
  /** Il servizio non espone le modalita': nessuna scelta da fare. */
  | { status: 'legacy' }
  /** Nessuna delle due modalita' e' quotabile: non si vende (contatti). */
  | { status: 'none_available' }
  /** Due (o piu') modalita' disponibili e nessuna scelta: si chiede. */
  | { status: 'required' }
  /** La modalita' chiesta non esiste nel contratto. */
  | { status: 'unknown'; requested: unknown }
  /** La modalita' chiesta non e' quotabile per questa destinazione. */
  | { status: 'unavailable'; requested: ImportMode }
  | { status: 'ok'; mode: ImportMode; quote: ImportModeQuote; autoSelected: boolean }

/**
 * Sceglie la modalita' da addebitare. Fail-closed: nessun default quando c'e'
 * una scelta da fare. L'unica selezione automatica ammessa e' quella in cui il
 * servizio dichiara UNA sola modalita' acquistabile — li' non c'e' alternativa e
 * il prezzo esiste solo per quella.
 */
export function decideImportMode(
  requested: unknown,
  modes: readonly ImportModeQuote[] | null,
): ImportModeDecision {
  if (modes === null) return { status: 'legacy' }

  const purchasable = purchasableModes(modes)
  if (purchasable.length === 0) return { status: 'none_available' }

  const hasRequest = requested !== undefined && requested !== null && requested !== ''
  if (hasRequest) {
    if (!isImportMode(requested)) return { status: 'unknown', requested }
    const quote = purchasable.find((block) => block.mode === requested) ?? null
    if (!quote) return { status: 'unavailable', requested }
    return { status: 'ok', mode: requested, quote, autoSelected: false }
  }

  if (purchasable.length === 1) {
    const only = purchasable[0]!
    return { status: 'ok', mode: only.mode, quote: only, autoSelected: true }
  }
  return { status: 'required' }
}

/**
 * Soglia fiscale britannica: sotto £135 di valore merce una vendita dal proprio
 * sito impone al venditore di registrarsi alla VAT UK e incassarla al checkout.
 * Non e' una scelta doganale (sopra £135 si paga all'importazione) e non
 * dipende dalla modalita' scelta: si rifiuta in entrambe.
 *
 * La soglia e' scritta in sterline, quindi il confronto si fa in GBP con un
 * cambio DICHIARATO (`UK_GBP_EUR_RATE`, GBP per 1 EUR). Senza cambio non si
 * vende: `uk_rate_unavailable`, mai un tasso a memoria.
 */
export const UK_VAT_THRESHOLD_GBP_CENTS = 13_500
export const UK_GBP_EUR_RATE_ENV = 'UK_GBP_EUR_RATE'

export type UkImportCheck =
  | { status: 'not_uk' }
  | { status: 'ok'; goodsGbpCents: number }
  | { status: 'refused'; code: 'uk_below_threshold'; goodsGbpCents: number }
  | { status: 'refused'; code: 'uk_rate_unavailable' }

/**
 * Decide se una spedizione verso il Regno Unito si puo' vendere.
 *
 * `gbpPerEur` e' il cambio dichiarato (quanti GBP vale 1 EUR). Un valore
 * assente, non finito, non positivo o fuori da un intervallo plausibile non e'
 * un cambio: si rifiuta il percorso UK invece di applicare un numero inventato.
 */
export function checkUkImportRule(args: {
  countryCode: string
  goodsCents: number
  gbpPerEur: number | null
}): UkImportCheck {
  const country = String(args.countryCode ?? '').trim().toUpperCase()
  if (country !== 'GB') return { status: 'not_uk' }

  const rate = args.gbpPerEur
  if (typeof rate !== 'number' || !Number.isFinite(rate) || rate <= 0 || rate > 10) {
    return { status: 'refused', code: 'uk_rate_unavailable' }
  }

  const goods = Number.isFinite(args.goodsCents) ? Math.max(0, Math.round(args.goodsCents)) : 0
  const goodsGbpCents = Math.round(goods * rate)
  if (goodsGbpCents <= UK_VAT_THRESHOLD_GBP_CENTS) {
    return { status: 'refused', code: 'uk_below_threshold', goodsGbpCents }
  }
  return { status: 'ok', goodsGbpCents }
}

/**
 * Il cambio dichiarato per la soglia UK. Sta in una variabile d'ambiente
 * perche' e' una misura con una data, non una costante di codice: si aggiorna
 * senza un deploy.
 */
export function ukGbpPerEurRate(): number | null {
  const raw = (process.env[UK_GBP_EUR_RATE_ENV] || '').trim()
  if (raw.length === 0) return null
  const value = Number(raw)
  if (!Number.isFinite(value)) return null
  // Un cambio si scrive con il punto decimale. `Number('0,8588')` e' NaN, ma
  // `Number('0.8588 ')` e' 0.8588: il trim sopra e' gia' l'unica tolleranza.
  return value
}

/**
 * `import_mode` di una sessione/ordine: le uniche due forme ammesse. Un valore
 * assente, doppio, in maiuscolo o sconosciuto non si interpreta — chi chiama
 * decide di fallire chiuso.
 */
export function parseImportMode(value: unknown): ImportMode | null {
  return isImportMode(value) ? value : null
}

/**
 * Sorgenti di prezzo che significano "destinazione extra-UE con sdoganamento".
 * Le scrive il negozio nei metadata Stripe (`buildExtraEuShippingMetadata`); una
 * sessione che ne dichiara una DEVE dichiarare anche `import_mode`, altrimenti
 * non si sa se la pratica va creata DAP o DDP.
 */
export const EXTRA_EU_SHIPPING_SOURCES = ['live_quote', 'price_table', 'profile'] as const

export type SessionImportModeCheck =
  | { status: 'not_required' }
  | { status: 'ok'; mode: ImportMode }
  | { status: 'missing' }
  | { status: 'invalid'; value: unknown }

/**
 * Guardia del webhook: un ordine extra-UE senza `import_mode` non si crea.
 *
 * Il motivo e' contabile: la modalita' decide chi paga i dazi. Dedurla dalla
 * sola forma dei metadata e' esattamente il default che questa regola vieta.
 */
export function checkSessionImportMode(metadata: Record<string, unknown> | null | undefined): SessionImportModeCheck {
  const source = typeof metadata?.shipping_source === 'string' ? metadata.shipping_source : null
  if (source === null || !(EXTRA_EU_SHIPPING_SOURCES as readonly string[]).includes(source)) {
    return { status: 'not_required' }
  }
  const raw = metadata?.import_mode
  if (raw === undefined || raw === null || raw === '') return { status: 'missing' }
  const mode = parseImportMode(raw)
  return mode ? { status: 'ok', mode } : { status: 'invalid', value: raw }
}
