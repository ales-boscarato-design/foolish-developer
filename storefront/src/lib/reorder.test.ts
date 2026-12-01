import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import test from 'node:test'
import type { CatalogProductFetcher } from './catalog'
import {
  resolveExtraEuShippingOutcome,
  type ExtraEuShippingResolution,
  type ResolveExtraEuShippingArgs,
} from './landed-cost'
import { handleReorder, planReorder } from './reorder'
import { readCheckoutItemsMetadata } from './checkout-items-metadata'

const SESSION_EMAIL = 'cliente@example.test'

function product(overrides: Record<string, unknown> = {}) {
  return {
    id: 'product-1',
    name: 'Foglio Test',
    active: true,
    variants: [{
      sku: 'SKU-1',
      label: 'A4',
      price: 12.5,
      stockStatus: 'available',
    }],
    packs: [],
    ...overrides,
  }
}

function catalogFetcher(document: unknown = product()): CatalogProductFetcher {
  return async () => ({ status: 'found', product: document })
}

/** Un documento per SKU: serve agli ordini con piu` righe distinte. */
function multiSkuFetcher(skus: string[], overrides: Record<string, unknown> = {}): CatalogProductFetcher {
  return async ({ sku }) => {
    if (!sku || !skus.includes(sku)) return { status: 'not-found' }
    return {
      status: 'found',
      product: product({
        id: `product-${sku}`,
        variants: [{ sku, label: 'A4', price: 12.5, stockStatus: 'available' }],
        ...overrides,
      }),
    }
  }
}

function order(overrides: Record<string, unknown> = {}) {
  return {
    orderNumber: 'ORD-1',
    customerEmail: SESSION_EMAIL,
    customerCountry: 'IT',
    customerPhone: '+390000000000',
    shippingAddress: {
      name: 'Mario Rossi',
      address1: 'Via Test 1',
      city: 'Torino',
      postalCode: '10100',
      country: 'IT',
    },
    lineItems: [{
      sku: 'SKU-1',
      name: 'Foglio',
      variantLabel: 'A4',
      quantity: 2,
      unitPrice: 12.5,
    }],
    ...overrides,
  }
}

function withVariantPrice(price: number) {
  return product({
    variants: [{ sku: 'SKU-1', label: 'A4', price, stockStatus: 'available' }],
  })
}

const SHIPPING_RESOLUTION: ExtraEuShippingResolution = {
  costCents: 5_224,
  source: 'price_table',
  // Il percorso prudenziale (tabella/profilo) parte da una base SDOGANATA:
  // la modalita' che quel prezzo acquista e' DDP, e il servizio non dichiara
  // le due modalita' (`modes: null`).
  mode: 'ddp',
  modeChosen: true,
  modes: null,
  parcel: null,
  basisCostCents: 4_749,
  marginCents: 475,
  minChargeCents: 4_800,
  minimumChargeApplied: false,
  quote: null,
  verified: false,
  quoteFailure: 'disabled',
  profileCostCents: 4_729,
  tableCostCents: 4_749,
}

test('listino corrente diverso dallo storico: prezzo_cambiato con le due cifre', async () => {
  const plan = await planReorder({
    order: order(),
    sessionEmail: SESSION_EMAIL,
    fetchProduct: catalogFetcher(withVariantPrice(16)),
  })

  assert.equal(plan.status, 'refused')
  if (plan.status !== 'refused') return
  assert.equal(plan.code, 'prezzo_cambiato')
  assert.equal(plan.httpStatus, 409)
  assert.deepEqual(plan.rows, [{
    sku: 'SKU-1',
    previousTotalCents: 2_500,
    currentTotalCents: 3_200,
  }])
})

test('prezzi uguali: ok con metadata canonici, items_json e riga Spedizione', async () => {
  const plan = await planReorder({
    order: order(),
    sessionEmail: SESSION_EMAIL,
    fetchProduct: catalogFetcher(),
  })

  assert.equal(plan.status, 'ok')
  if (plan.status !== 'ok') return
  // Il numero d'ordine non deriva piu' dal tempo: e' generato (40 caratteri).
  assert.match(plan.orderRef, /^FOOLISH-[0-9a-f]{32}$/)
  assert.equal(plan.orderRef.length, 40)
  assert.equal(plan.sessionParams.mode, 'payment')
  assert.equal(plan.sessionParams.customer_email, SESSION_EMAIL)
  assert.deepEqual(plan.sessionParams.shipping_address_collection, {
    allowed_countries: ['IT'],
  })

  const metadata = plan.sessionParams.metadata as Record<string, string>
  for (const key of [
    'order_ref',
    'customer_name',
    'customer_country',
    'customer_address',
    'customer_phone',
    'items_json',
    'shipping_source',
  ]) {
    assert.ok(key in metadata, `manca la chiave metadata ${key}`)
  }
  assert.equal(metadata.order_ref, plan.orderRef)
  assert.equal(metadata.shipping_source, 'carrier_flat')

  assert.deepEqual(JSON.parse(metadata.items_json), [{
    sku: 'SKU-1',
    qty: 2,
    name: 'Foglio Test',
    variantLabel: 'A4',
    price: 12.5,
  }])

  const lineItems = plan.sessionParams.line_items as Array<{
    price_data: { unit_amount: number; product_data: { name: string; metadata?: { sku: string } } }
    quantity: number
  }>
  assert.equal(lineItems.length, 2)
  assert.deepEqual(lineItems[0]!.price_data.product_data.metadata, { sku: 'SKU-1' })
  const shipping = lineItems.find((line) => line.price_data.product_data.name === 'Spedizione')
  assert.ok(shipping, 'manca la riga Spedizione')
  assert.equal(shipping.price_data.unit_amount, 765)
  assert.equal(shipping.quantity, 1)
})

test('sku non piu a catalogo, variante unavailable o prodotto inactive: righe_non_disponibili', async () => {
  const cases: Array<[string, CatalogProductFetcher]> = [
    ['sku assente', async () => ({ status: 'not-found' })],
    ['variante unavailable', catalogFetcher(product({
      variants: [{ sku: 'SKU-1', label: 'A4', price: 12.5, stockStatus: 'unavailable' }],
    }))],
    ['prodotto inactive', catalogFetcher(product({ active: false }))],
    ['prodotto unlisted anche se inactive', catalogFetcher(product({ active: false, unlisted: true }))],
  ]

  for (const [label, fetchProduct] of cases) {
    const plan = await planReorder({ order: order(), sessionEmail: SESSION_EMAIL, fetchProduct })
    assert.equal(plan.status, 'refused', label)
    if (plan.status !== 'refused') continue
    assert.equal(plan.code, 'righe_non_disponibili', label)
    assert.equal(plan.httpStatus, 409, label)
    assert.deepEqual(plan.skus, ['SKU-1'], label)
  }
})

test('catalogo irraggiungibile: catalogo_non_disponibile 503', async () => {
  const plan = await planReorder({
    order: order(),
    sessionEmail: SESSION_EMAIL,
    fetchProduct: async () => ({ status: 'unavailable' }),
  })

  assert.equal(plan.status, 'refused')
  if (plan.status !== 'refused') return
  assert.equal(plan.code, 'catalogo_non_disponibile')
  assert.equal(plan.httpStatus, 503)
})

test('extra-UE senza base di prezzo: spedizione_da_quotare, con base: ok e metadata spedizione', async () => {
  const extraEuOrder = order({
    customerCountry: 'CH',
    shippingAddress: {
      name: 'Mario Rossi',
      address1: 'Via Test 1',
      city: 'Basel',
      postalCode: '4058',
      country: 'CH',
    },
    lineItems: [{ sku: 'SKU-1', name: 'Foglio', variantLabel: 'A4', quantity: 1, unitPrice: 12.5 }],
  })

  const refused = await planReorder({
    order: extraEuOrder,
    sessionEmail: SESSION_EMAIL,
    fetchProduct: catalogFetcher(),
    resolveExtraEuOutcome: async () => ({ status: 'no_price_base' }),
  })
  assert.equal(refused.status, 'refused')
  if (refused.status === 'refused') {
    assert.equal(refused.code, 'spedizione_da_quotare')
    assert.equal(refused.httpStatus, 409)
  }

  let seenDestination: { zip?: string; city?: string } | null = null
  const plan = await planReorder({
    order: extraEuOrder,
    sessionEmail: SESSION_EMAIL,
    fetchProduct: catalogFetcher(),
    resolveExtraEuOutcome: async (args) => {
      seenDestination = args.destination ?? null
      return { status: 'ok', resolution: SHIPPING_RESOLUTION }
    },
  })

  assert.deepEqual(seenDestination, { zip: '4058', city: 'Basel' })
  assert.equal(plan.status, 'ok')
  if (plan.status !== 'ok') return
  const metadata = plan.sessionParams.metadata as Record<string, string>
  assert.equal(metadata.shipping_source, 'price_table')
  assert.equal(metadata.shipping_basis_cents, '4749')
  const lineItems = plan.sessionParams.line_items as Array<{
    price_data: { unit_amount: number; product_data: { name: string } }
  }>
  const shipping = lineItems.find((line) => line.price_data.product_data.name === 'Spedizione')
  assert.equal(shipping?.price_data.unit_amount, 5_224)
})

// ------------------------------------- modalita' doganale del riordino extra-UE

const CH_BOTH: unknown = JSON.parse(
  readFileSync(join(process.cwd(), 'src', 'lib', '__fixtures__', 'import-modes', 'ch-both.json'), 'utf8'),
)
const QUOTE_STUB_CONFIG = {
  url: 'http://quote.invalid/landed-cost/v1/quote',
  secret: 'synthetic',
  enabled: true,
}

/**
 * Il resolver VERO del checkout, contro la fixture del servizio: la modalita'
 * la legge l'ordine, non il test. Il test inietta solo la risposta della Pi.
 */
function quoteFixtureResolver(body: unknown) {
  return (args: ResolveExtraEuShippingArgs) => resolveExtraEuShippingOutcome({
    ...args,
    quoteConfig: QUOTE_STUB_CONFIG,
    fetchImpl: async () => new Response(JSON.stringify(body), {
      status: 200,
      headers: { 'content-type': 'application/json' },
    }),
  })
}

function chOrder(importMode?: 'dap' | 'ddp' | null) {
  return order({
    customerCountry: 'CH',
    ...(importMode === undefined ? {} : { importMode }),
    shippingAddress: {
      name: 'Mario Rossi',
      address1: 'Via Test 1',
      city: 'Basel',
      postalCode: '4058',
      country: 'CH',
    },
    lineItems: [{ sku: 'SKU-1', name: 'Foglio', variantLabel: 'A4', quantity: 1, unitPrice: 12.5 }],
  })
}

function shippingUnitAmount(plan: { sessionParams: Record<string, unknown> }): number | undefined {
  const lineItems = plan.sessionParams.line_items as Array<{
    price_data: { unit_amount: number; product_data: { name: string } }
  }>
  return lineItems.find((line) => line.price_data.product_data.name === 'Spedizione')?.price_data.unit_amount
}

test('riordino extra-UE DAP: la modalita\' dell\'ordine originale viaggia nel nuovo ordine', async () => {
  const plan = await planReorder({
    order: chOrder('dap'),
    sessionEmail: SESSION_EMAIL,
    fetchProduct: catalogFetcher(),
    resolveExtraEuOutcome: quoteFixtureResolver(CH_BOTH),
  })
  assert.equal(plan.status, 'ok')
  if (plan.status !== 'ok') return
  const metadata = plan.sessionParams.metadata as Record<string, string>
  assert.equal(metadata.import_mode, 'dap')
  assert.equal(metadata.shipping_source, 'live_quote')
  assert.equal(shippingUnitAmount(plan), 2_102)
})

test('riordino extra-UE DDP: si addebita e si dichiara il DDP dell\'ordine originale', async () => {
  const plan = await planReorder({
    order: chOrder('ddp'),
    sessionEmail: SESSION_EMAIL,
    fetchProduct: catalogFetcher(),
    resolveExtraEuOutcome: quoteFixtureResolver(CH_BOTH),
  })
  assert.equal(plan.status, 'ok')
  if (plan.status !== 'ok') return
  const metadata = plan.sessionParams.metadata as Record<string, string>
  assert.equal(metadata.import_mode, 'ddp')
  assert.equal(shippingUnitAmount(plan), 4_729)
})

test('riordino extra-UE senza modalita\' nell\'ordine: motivo dedicato, nessuna sessione Stripe', async () => {
  const plan = await planReorder({
    order: chOrder(),
    sessionEmail: SESSION_EMAIL,
    fetchProduct: catalogFetcher(),
    resolveExtraEuOutcome: quoteFixtureResolver(CH_BOTH),
  })
  assert.equal(plan.status, 'refused')
  if (plan.status !== 'refused') return
  assert.equal(plan.code, 'modalita_doganale_mancante')
  assert.equal(plan.httpStatus, 409)
  // Non e' «destinazione da quotare»: e' una scelta che l'ordine non dichiara.
  assert.notEqual(plan.code, 'spedizione_da_quotare')

  let createCalls = 0
  const response = await handleReorder({
    orderId: 'ORD-1',
    sessionEmail: SESSION_EMAIL,
    findOrder: async () => chOrder(),
    fetchProduct: catalogFetcher(),
    resolveExtraEuOutcome: quoteFixtureResolver(CH_BOTH),
    createCheckoutSession: async () => {
      createCalls += 1
      return { url: 'https://stripe.test/session' }
    },
  })
  assert.equal(response.status, 409)
  assert.equal(((await response.json()) as { error: string }).error, 'modalita_doganale_mancante')
  assert.equal(createCalls, 0, 'una scelta mancante non apre una sessione')
})

test('riordino extra-UE: se il servizio non espone piu\' la modalita\' scelta, non si cambia dogana in silenzio', async () => {
  // Servizio sul contratto vecchio (nessun `modes`): il suo prezzo e' DDP.
  // L'ordine pero' era DAP: incassarlo come DDP sarebbe un prodotto diverso.
  const legacyBody = {
    status: 'ok',
    goods_value: 12.5,
    parcel: { weight: 1, width: 20, height: 10, length: 30, packages: 1 },
    services: [],
  }
  const plan = await planReorder({
    order: chOrder('dap'),
    sessionEmail: SESSION_EMAIL,
    fetchProduct: catalogFetcher(),
    resolveExtraEuOutcome: quoteFixtureResolver(legacyBody),
  })
  assert.equal(plan.status, 'refused')
  if (plan.status !== 'refused') return
  assert.equal(plan.code, 'modalita_doganale_mancante')
})

// --------------------------------------------- regola fiscale UK sul riordino

/**
 * Il riordino e' il secondo scrittore di pagamenti: la regola UK ≤ £135 deve
 * valere anche qui, altrimenti un ordine GB creato prima del blocco si riordina
 * e si incassa, aggirando la regola fiscale senza nessun segnale.
 */
function gbOrder(unitPrice: number, importMode: 'dap' | 'ddp' | null = 'ddp') {
  return order({
    customerCountry: 'GB',
    ...(importMode === null ? {} : { importMode }),
    shippingAddress: {
      name: 'Mario Rossi',
      address1: '10 Downing Street',
      city: 'London',
      postalCode: 'SW1A 1AA',
      country: 'GB',
    },
    lineItems: [{ sku: 'SKU-1', name: 'Foglio', variantLabel: 'A4', quantity: 1, unitPrice }],
  })
}

async function withUkRate<T>(rate: string | null, run: () => Promise<T>): Promise<T> {
  const saved = process.env.UK_GBP_EUR_RATE
  if (rate === null) delete process.env.UK_GBP_EUR_RATE
  else process.env.UK_GBP_EUR_RATE = rate
  try {
    return await run()
  } finally {
    if (saved === undefined) delete process.env.UK_GBP_EUR_RATE
    else process.env.UK_GBP_EUR_RATE = saved
  }
}

test('riordino GB sotto £135 di merce: rifiuto dedicato, nessuna quota, nessuna sessione', async () => {
  // 12,50 EUR * 0,8588 = 10,73 GBP, sotto la soglia di 135 GBP: e' lo stesso
  // ordine con cui il checkout e la quota rifiutano.
  let resolveCalls = 0
  await withUkRate('0.8588', async () => {
    const plan = await planReorder({
      order: gbOrder(12.5),
      sessionEmail: SESSION_EMAIL,
      fetchProduct: catalogFetcher(withVariantPrice(12.5)),
      resolveExtraEuOutcome: async () => {
        resolveCalls += 1
        return { status: 'ok', resolution: SHIPPING_RESOLUTION }
      },
    })
    assert.equal(plan.status, 'refused')
    if (plan.status !== 'refused') return
    assert.equal(plan.code, 'uk_sotto_soglia_merce')
    assert.equal(plan.httpStatus, 409)
    // Non e' «destinazione da quotare»: e' una regola fiscale.
    assert.notEqual(plan.code, 'spedizione_da_quotare')

    let createCalls = 0
    const response = await handleReorder({
      orderId: 'ORD-1',
      sessionEmail: SESSION_EMAIL,
      findOrder: async () => gbOrder(12.5),
      fetchProduct: catalogFetcher(withVariantPrice(12.5)),
      resolveExtraEuOutcome: async () => ({ status: 'ok', resolution: SHIPPING_RESOLUTION }),
      createCheckoutSession: async () => {
        createCalls += 1
        return { url: 'https://stripe.test/session' }
      },
    })
    assert.equal(response.status, 409)
    assert.equal(((await response.json()) as { error: string }).error, 'uk_sotto_soglia_merce')
    assert.equal(createCalls, 0, 'una destinazione che non si vende non apre una sessione')
  })
  assert.equal(resolveCalls, 0, 'il rifiuto e` fiscale: non serve una quota doganale')
})

test('riordino GB sopra £135 di merce: si vende', async () => {
  await withUkRate('0.8588', async () => {
    const plan = await planReorder({
      order: gbOrder(200),
      sessionEmail: SESSION_EMAIL,
      fetchProduct: catalogFetcher(withVariantPrice(200)),
      resolveExtraEuOutcome: async () => ({ status: 'ok', resolution: SHIPPING_RESOLUTION }),
    })
    assert.equal(plan.status, 'ok')
    if (plan.status !== 'ok') return
    assert.equal(shippingUnitAmount(plan), 5_224)
  })
})

test('riordino GB senza cambio dichiarato: non si vende (uk_rate_unavailable)', async () => {
  await withUkRate(null, async () => {
    let createCalls = 0
    const plan = await planReorder({
      order: gbOrder(200),
      sessionEmail: SESSION_EMAIL,
      fetchProduct: catalogFetcher(withVariantPrice(200)),
      resolveExtraEuOutcome: async () => ({ status: 'ok', resolution: SHIPPING_RESOLUTION }),
    })
    assert.equal(plan.status, 'refused')
    if (plan.status !== 'refused') return
    assert.equal(plan.code, 'uk_rate_unavailable')
    assert.equal(plan.httpStatus, 503)

    const response = await handleReorder({
      orderId: 'ORD-1',
      sessionEmail: SESSION_EMAIL,
      findOrder: async () => gbOrder(200),
      fetchProduct: catalogFetcher(withVariantPrice(200)),
      resolveExtraEuOutcome: async () => ({ status: 'ok', resolution: SHIPPING_RESOLUTION }),
      createCheckoutSession: async () => {
        createCalls += 1
        return { url: 'https://stripe.test/session' }
      },
    })
    assert.equal(response.status, 503)
    assert.equal(createCalls, 0)
  })
})

// ------------------------------------------------------- guardia preventivo BR

test('destinazione in preventivo (BR): spedizione_da_quotare prima della spedizione, nessuna sessione', async () => {
  const brOrder = order({
    customerCountry: 'BR',
    shippingAddress: {
      name: 'Mario Rossi',
      address1: 'Rua Test 1',
      city: 'Sao Paulo',
      postalCode: '01000-000',
      country: 'BR',
    },
    lineItems: [{ sku: 'SKU-1', name: 'Foglio', variantLabel: 'A4', quantity: 1, unitPrice: 12.5 }],
  })

  let resolveCalls = 0
  const direct = await planReorder({
    order: brOrder,
    sessionEmail: SESSION_EMAIL,
    fetchProduct: catalogFetcher(),
    resolveExtraEuOutcome: async () => {
      resolveCalls += 1
      return { status: 'ok', resolution: SHIPPING_RESOLUTION }
    },
  })
  assert.equal(direct.status, 'refused')
  if (direct.status === 'refused') {
    assert.equal(direct.code, 'spedizione_da_quotare')
    assert.equal(direct.httpStatus, 409)
    // Stesso testo del checkout canonico.
    assert.equal(
      direct.message,
      'Per questa destinazione calcoliamo la spedizione con lo sdoganamento incluso: scrivici e la quotiamo prima del pagamento.',
    )
  }
  // La guardia sta PRIMA della risoluzione: nessun profilo prudenziale puo`
  // produrre una riga Spedizione per un pacco che non parte.
  assert.equal(resolveCalls, 0)

  let createCalls = 0
  const response = await handleReorder({
    orderId: 'ORD-1',
    sessionEmail: SESSION_EMAIL,
    findOrder: async () => brOrder,
    fetchProduct: catalogFetcher(),
    createCheckoutSession: async () => {
      createCalls += 1
      return { url: 'https://stripe.test/session' }
    },
  })
  assert.equal(response.status, 409)
  assert.equal(((await response.json()) as { error: string }).error, 'spedizione_da_quotare')
  assert.equal(createCalls, 0)
})

test('7 righe distinte: la sessione si crea e le righe restano tutte e sette', async () => {
  // Con il formato a un solo valore sette righe andavano oltre i 500 caratteri e
  // il riordino usciva con `ordine_troppo_grande`. Le righe corte di questo
  // carrello ora stanno in un valore; con etichette lunghe viaggerebbero a blocchi.
  const skus = ['SKU-1', 'SKU-2', 'SKU-3', 'SKU-4', 'SKU-5', 'SKU-6', 'SKU-7']
  const sevenLineOrder = order({
    lineItems: skus.map((sku) => ({
      sku,
      name: 'Foglio',
      variantLabel: 'A4',
      quantity: 1,
      unitPrice: 12.5,
    })),
  })
  const fetchProduct = multiSkuFetcher(skus)

  const plan = await planReorder({
    order: sevenLineOrder,
    sessionEmail: SESSION_EMAIL,
    fetchProduct,
  })
  assert.equal(plan.status, 'ok')
  if (plan.status !== 'ok') return

  const metadata = plan.sessionParams.metadata as Record<string, string>
  const read = readCheckoutItemsMetadata({ metadata })
  assert.equal(read.status, 'ok')
  if (read.status !== 'ok') return
  assert.deepEqual(read.items.map((item) => item.sku), skus)
  assert.deepEqual(read.items.map((item) => item.price), skus.map(() => 12.5))

  let createCalls = 0
  const response = await handleReorder({
    orderId: 'ORD-1',
    sessionEmail: SESSION_EMAIL,
    findOrder: async () => sevenLineOrder,
    fetchProduct,
    createCheckoutSession: async () => {
      createCalls += 1
      return { url: 'https://stripe.test/session' }
    },
  })
  assert.equal(response.status, 200)
  assert.equal(createCalls, 1)
})

test('troppe righe per una lettura completa da ogni lettore: ordine_troppo_grande, nessuna sessione', async () => {
  // Il tetto non e' il numero di righe del prodotto: e' la dimensione della copia
  // ridotta che i lettori della release precedente sanno leggere. Oltre quella
  // soglia il riordino rifiuta invece di scrivere una sessione a meta'.
  const skus = Array.from({ length: 30 }, (_, index) => `SKU-LUNGO-${String(index).padStart(3, '0')}-X`)
  const hugeOrder = order({
    lineItems: skus.map((sku) => ({
      sku,
      name: 'Foglio Test con nome lungo',
      variantLabel: 'A4 — variante lunga',
      quantity: 1,
      unitPrice: 12.5,
    })),
  })
  const fetchProduct = multiSkuFetcher(skus)

  const plan = await planReorder({
    order: hugeOrder,
    sessionEmail: SESSION_EMAIL,
    fetchProduct,
  })
  assert.equal(plan.status, 'refused')
  if (plan.status === 'refused') {
    assert.equal(plan.code, 'ordine_troppo_grande')
    assert.equal(plan.httpStatus, 409)
    assert.match(plan.message, /troppe righe/)
  }

  let createCalls = 0
  const response = await handleReorder({
    orderId: 'ORD-1',
    sessionEmail: SESSION_EMAIL,
    findOrder: async () => hugeOrder,
    fetchProduct,
    createCheckoutSession: async () => {
      createCalls += 1
      return { url: 'https://stripe.test/session' }
    },
  })
  assert.equal(response.status, 409)
  assert.equal(((await response.json()) as { error: string }).error, 'ordine_troppo_grande')
  assert.equal(createCalls, 0)
})

test('riga pack: prezzo scontato dal pack e quantita multipla', async () => {
  const packProduct = product({
    packs: [{ id: 'p3', name: 'Pack 3', quantity: 3, discountPercent: 10 }],
  })
  // Listino 12,50 EUR; pack -10% => 11,25 EUR per unita`; 6 pezzi = 67,50 EUR.
  const packOrder = order({
    lineItems: [{
      sku: 'SKU-1-pack-p3',
      name: 'Foglio',
      variantLabel: 'A4',
      quantity: 6,
      unitPrice: 11.25,
    }],
  })

  const plan = await planReorder({
    order: packOrder,
    sessionEmail: SESSION_EMAIL,
    fetchProduct: catalogFetcher(packProduct),
  })
  assert.equal(plan.status, 'ok')
  if (plan.status !== 'ok') return

  const metadata = plan.sessionParams.metadata as Record<string, string>
  assert.deepEqual(JSON.parse(metadata.items_json), [{
    sku: 'SKU-1-pack-p3',
    qty: 6,
    name: 'Foglio Test',
    variantLabel: 'A4',
    price: 11.25,
  }])

  const lineItems = plan.sessionParams.line_items as Array<{
    price_data: { unit_amount: number; product_data: { name: string; metadata?: { sku: string } } }
    quantity: number
  }>
  const packLine = lineItems.find(
    (line) => line.price_data.product_data.metadata?.sku === 'SKU-1-pack-p3',
  )
  assert.ok(packLine, 'manca la riga prodotto del pack')
  assert.equal(packLine.price_data.unit_amount, 1_125)
  assert.equal(packLine.quantity, 6)
  assert.equal(packLine.price_data.product_data.name, 'Foglio Test — A4')
})

test('ordine pagato con promo (prezzi netti sotto listino): prezzo_cambiato', async () => {
  // 2 x 10,00 EUR incassati con promo; il listino corrente e` 12,50.
  const discountedOrder = order({
    lineItems: [{ sku: 'SKU-1', name: 'Foglio', variantLabel: 'A4', quantity: 2, unitPrice: 10 }],
  })

  const plan = await planReorder({
    order: discountedOrder,
    sessionEmail: SESSION_EMAIL,
    fetchProduct: catalogFetcher(),
  })
  assert.equal(plan.status, 'refused')
  if (plan.status !== 'refused') return
  assert.equal(plan.code, 'prezzo_cambiato')
  assert.equal(plan.httpStatus, 409)
  assert.deepEqual(plan.rows, [{
    sku: 'SKU-1',
    previousTotalCents: 2_000,
    currentTotalCents: 2_500,
  }])
})

test('indirizzo vecchio inutilizzabile (paese non ammesso): dati_ordine_non_validi', async () => {
  const plan = await planReorder({
    order: order({
      customerCountry: 'ZZ',
      shippingAddress: {
        name: 'Mario Rossi',
        address1: 'Via Test 1',
        city: 'Torino',
        postalCode: '10100',
        country: 'ZZ',
      },
    }),
    sessionEmail: SESSION_EMAIL,
    fetchProduct: catalogFetcher(),
  })

  assert.equal(plan.status, 'refused')
  if (plan.status !== 'refused') return
  assert.equal(plan.code, 'dati_ordine_non_validi')
  assert.equal(plan.httpStatus, 409)
})

test('ownership: ordine di un altro cliente -> order_not_found, nessuna sessione', async () => {
  // Il planner e' il confine che decide se si puo' incassare: deve rifiutare
  // anche quando viene chiamato direttamente, non solo tramite la rotta.
  const direct = await planReorder({
    order: order({ customerEmail: 'altro@example.test' }),
    sessionEmail: SESSION_EMAIL,
    fetchProduct: catalogFetcher(),
  })
  assert.equal(direct.status, 'refused')
  if (direct.status === 'refused') {
    assert.equal(direct.code, 'order_not_found')
    assert.equal(direct.httpStatus, 404)
  }

  let createCalls = 0
  const response = await handleReorder({
    orderId: 'ORD-1',
    sessionEmail: SESSION_EMAIL,
    findOrder: async () => order({ customerEmail: 'altro@example.test' }),
    fetchProduct: catalogFetcher(),
    createCheckoutSession: async () => {
      createCalls += 1
      return { url: 'https://stripe.test/session' }
    },
  })

  assert.equal(response.status, 404)
  assert.deepEqual(await response.json(), {
    error: 'order_not_found',
    message: 'Ordine non trovato.',
  })
  assert.equal(createCalls, 0)
})

test('encoding: un orderId che prova a iniettare where non emette alcuna query', async () => {
  const originalFetch = globalThis.fetch
  let queries = 0
  globalThis.fetch = (async () => {
    queries += 1
    return new Response(JSON.stringify({ docs: [] }), { status: 200 })
  }) as typeof fetch

  try {
    const response = await handleReorder({
      orderId: 'ORD-1&where[customerEmail][equals]=vittima@example.test',
      sessionEmail: SESSION_EMAIL,
      fetchProduct: catalogFetcher(),
    })
    assert.equal(response.status, 404)
    assert.equal(queries, 0)
  } finally {
    globalThis.fetch = originalFetch
  }
})

test('la query CMS codifica entrambi i valori e usa l esatto contratto', async () => {
  const originalFetch = globalThis.fetch
  const originalCmsUrl = process.env.NEXT_PUBLIC_CMS_URL
  const originalSecret = process.env.PAYLOAD_API_SECRET
  const calls: Array<{ url: string; init?: RequestInit }> = []
  process.env.NEXT_PUBLIC_CMS_URL = 'https://cms.example.test'
  process.env.PAYLOAD_API_SECRET = 'test-secret'
  globalThis.fetch = (async (input, init) => {
    calls.push({ url: String(input), init })
    return new Response(JSON.stringify({ docs: [order()] }), {
      status: 200,
      headers: { 'content-type': 'application/json' },
    })
  }) as typeof fetch

  try {
    const response = await handleReorder({
      orderId: 'ORD-1',
      sessionEmail: SESSION_EMAIL,
      fetchProduct: catalogFetcher(),
      createCheckoutSession: async () => ({ url: 'https://stripe.test/session' }),
    })
    assert.equal(response.status, 200)
    assert.deepEqual(await response.json(), { url: 'https://stripe.test/session' })
    assert.equal(calls.length, 1)
    assert.equal(
      calls[0]!.url,
      'https://cms.example.test/api/orders'
        + '?where[orderNumber][equals]=ORD-1'
        + '&where[customerEmail][equals]=cliente%40example.test'
        + '&depth=0&limit=1',
    )
    assert.equal(
      (calls[0]!.init?.headers as Record<string, string>)['x-storefront-secret'],
      'test-secret',
    )
  } finally {
    globalThis.fetch = originalFetch
    if (originalCmsUrl === undefined) delete process.env.NEXT_PUBLIC_CMS_URL
    else process.env.NEXT_PUBLIC_CMS_URL = originalCmsUrl
    if (originalSecret === undefined) delete process.env.PAYLOAD_API_SECRET
    else process.env.PAYLOAD_API_SECRET = originalSecret
  }
})

test('handleReorder: 401 senza email di sessione', async () => {
  const response = await handleReorder({ orderId: 'ORD-1', sessionEmail: '' })
  assert.equal(response.status, 401)
})

test('handleReorder: 404 se il CMS non restituisce un ordine, nessuna sessione', async () => {
  let createCalls = 0
  const response = await handleReorder({
    orderId: 'ORD-1',
    sessionEmail: SESSION_EMAIL,
    findOrder: async () => null,
    createCheckoutSession: async () => {
      createCalls += 1
      return { url: 'https://stripe.test/session' }
    },
  })
  assert.equal(response.status, 404)
  assert.equal(createCalls, 0)
})

test('handleReorder: 409 prezzo cambiato, nessuna sessione', async () => {
  let createCalls = 0
  const response = await handleReorder({
    orderId: 'ORD-1',
    sessionEmail: SESSION_EMAIL,
    findOrder: async () => order(),
    fetchProduct: catalogFetcher(withVariantPrice(16)),
    createCheckoutSession: async () => {
      createCalls += 1
      return { url: 'https://stripe.test/session' }
    },
  })
  assert.equal(response.status, 409)
  assert.equal(((await response.json()) as { error: string }).error, 'prezzo_cambiato')
  assert.equal(createCalls, 0)
})

test('handleReorder: 503 se il CMS e irraggiungibile, nessuna sessione', async () => {
  let createCalls = 0
  const response = await handleReorder({
    orderId: 'ORD-1',
    sessionEmail: SESSION_EMAIL,
    findOrder: async () => {
      throw new Error('CMS down')
    },
    createCheckoutSession: async () => {
      createCalls += 1
      return { url: 'https://stripe.test/session' }
    },
  })
  assert.equal(response.status, 503)
  assert.equal(createCalls, 0)
})

test('handleReorder: 503 se STRIPE_SECRET_KEY manca, senza chiamare Stripe', async () => {
  const original = process.env.STRIPE_SECRET_KEY
  delete process.env.STRIPE_SECRET_KEY
  try {
    const response = await handleReorder({
      orderId: 'ORD-1',
      sessionEmail: SESSION_EMAIL,
      findOrder: async () => order(),
      fetchProduct: catalogFetcher(),
    })
    assert.equal(response.status, 503)
  } finally {
    if (original === undefined) delete process.env.STRIPE_SECRET_KEY
    else process.env.STRIPE_SECRET_KEY = original
  }
})

test('handleReorder: 502 su errore Stripe senza far trapelare il messaggio', async () => {
  const response = await handleReorder({
    orderId: 'ORD-1',
    sessionEmail: SESSION_EMAIL,
    findOrder: async () => order(),
    fetchProduct: catalogFetcher(),
    createCheckoutSession: async () => {
      throw new Error('errore-provider-con-dettagli-interni')
    },
  })
  assert.equal(response.status, 502)
  const body = (await response.json()) as { error: string; message: string }
  assert.equal(body.error, 'pagamento_non_disponibile')
  assert.doesNotMatch(body.message, /dettagli-interni/)
})

// ── Indirizzo strutturato: fallback, non obbligo ────────────────────────────
//
// Il riordino parte da un ordine che il cliente ha gia' ricevuto. Quell'ordine
// puo' essere storico (solo `name`, nessun campo strutturato) e deve restare
// riordinabile: la pagina checkout raccoglie nome, cognome e provincia, ma chi
// non li ha non deve incontrare un 409.

test('riordino di un ordine con il solo nome: 200, campi derivati, nessun 409', async () => {
  const legacyOrder = order()

  const plan = await planReorder({
    order: legacyOrder,
    sessionEmail: SESSION_EMAIL,
    fetchProduct: catalogFetcher(),
  })

  assert.equal(plan.status, 'ok')
  if (plan.status !== 'ok') return
  const metadata = plan.sessionParams.metadata as Record<string, string>
  assert.equal(metadata.customer_name, 'Mario Rossi')
  assert.equal(metadata.customer_first_name, 'Mario')
  assert.equal(metadata.customer_last_name, 'Rossi')
  // Nessuna provincia: non c'era e non si inventa.
  assert.equal('customer_province' in metadata, false)

  let created = 0
  const response = await handleReorder({
    orderId: 'ORD-1',
    sessionEmail: SESSION_EMAIL,
    findOrder: async () => legacyOrder,
    fetchProduct: catalogFetcher(),
    createCheckoutSession: async () => {
      created += 1
      return { url: 'https://stripe.test/session' }
    },
  })

  assert.equal(response.status, 200)
  assert.equal(created, 1)
  assert.deepEqual(await response.json(), { url: 'https://stripe.test/session' })
})

test('riordino di un ordine con indirizzo strutturato: nome, cognome e provincia restano', async () => {
  const structuredOrder = order({
    shippingAddress: {
      name: 'Mario Rossi',
      firstName: 'Mario',
      lastName: 'Rossi',
      address1: 'Via Test 1',
      city: 'Torino',
      postalCode: '10100',
      province: 'TO',
      country: 'IT',
    },
  })

  const plan = await planReorder({
    order: structuredOrder,
    sessionEmail: SESSION_EMAIL,
    fetchProduct: catalogFetcher(),
  })

  assert.equal(plan.status, 'ok')
  if (plan.status !== 'ok') return
  const metadata = plan.sessionParams.metadata as Record<string, string>
  assert.equal(metadata.customer_first_name, 'Mario')
  assert.equal(metadata.customer_last_name, 'Rossi')
  assert.equal(metadata.customer_province, 'TO')
})

test('ordine storico senza alcun campo strutturato: nessun rifiuto per dati mancanti', async () => {
  // Cliente non italiano, nessuna provincia possibile: il percorso non deve
  // introdurre obblighi che il paese non conosce.
  const foreignOrder = order({
    customerCountry: 'FR',
    shippingAddress: {
      name: 'Jean Dupont',
      address1: '1 Rue de Test',
      city: 'Paris',
      postalCode: '75001',
      country: 'FR',
    },
  })

  const plan = await planReorder({
    order: foreignOrder,
    sessionEmail: SESSION_EMAIL,
    fetchProduct: catalogFetcher(),
  })

  assert.equal(plan.status, 'ok')
  if (plan.status !== 'ok') return
  const metadata = plan.sessionParams.metadata as Record<string, string>
  assert.equal(metadata.customer_first_name, 'Jean')
  assert.equal(metadata.customer_last_name, 'Dupont')
  assert.equal('customer_province' in metadata, false)
})
