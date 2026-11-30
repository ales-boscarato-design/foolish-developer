#!/usr/bin/env node
// Stub locale per sviluppo e test: non è uno staging e non rappresenta stock reale.
// Gli SKU dei ricambi sono il mapping di attivazione (storefront/docs/infinity-listino.md),
// con i prezzi approvati, ma la disponibilità è inventata: serve solo a vedere il percorso.
import { createServer } from 'node:http'

const cents = { '1X1': 2195, '3X1': 5738, '2X2': 6560, '3X2': 9200, '3X3': 12188 }
const dimensions = { '1X1': '15 × 15 cm', '3X1': '45 × 15 cm', '2X2': '30 × 30 cm', '3X2': '45 × 30 cm', '3X3': '45 × 45 cm' }
const finishes = { GRA: 'Nero opaco', AVO: 'Bianco avorio', LEG: 'Legno chiaro' }
const parts = { 'INF-PELLA-BASE': [1450, 'Pelle Infinity con base'], 'INF-BASE-RIC': [400, 'Base di ricambio'], 'INF-LATO-OGIVA': [200, 'Lato Ogiva con fissaggi'], 'INF-ANGOLO-OGIVA': [200, 'Angolo Ogiva'] }
const finishLabels = Object.entries(finishes)
const product = {
  id: 'infinity-fixture', name: 'FOOLISH INFINITY — Kit tela componibile', slug: 'foolish-infinity', section: 'tattoo', active: true, unlisted: false, madeToOrder: true, productionDays: 2, shippingDays: 2, limitedStock: false, order: 0, basePrice: 21.95, images: [], attributes: [],
  variants: [
    ...Object.entries(cents).flatMap(([format, price]) => Object.entries(finishes).map(([finish, label]) => ({ sku: `INF-${format}-${finish}`, label: `${format} · ${label}`, price: price / 100, stockStatus: 'available', dimensions: dimensions[format], validCombinations: [] }))),
    ...Object.entries(parts).flatMap(([stem, [price, label]]) => finishLabels.map(([finish, finishLabel]) => ({ sku: `${stem}-${finish}`, label: `${label} · ${finishLabel}`, price: price / 100, stockStatus: 'available', dimensions: '', validCombinations: [] }))),
  ],
}
const server = createServer((req, res) => {
  const url = new URL(req.url ?? '/', 'http://localhost')
  res.setHeader('content-type', 'application/json; charset=utf-8')
  if (req.method === 'GET' && url.pathname === '/api/products' && url.searchParams.get('where[slug][equals]') === product.slug) return res.end(JSON.stringify({ docs: [product] }))
  if (req.method === 'GET' && url.pathname === '/api/products/infinity-fixture') return res.end(JSON.stringify(product))
  if (req.method === 'GET' && url.pathname === '/api/orders' && url.searchParams.get('limit') === '1') return res.end(JSON.stringify({ docs: [] }))
  if (req.method === 'POST' && url.pathname === '/api/products') {
    let body = ''
    req.on('data', chunk => { body += chunk })
    req.on('end', () => {
      const doc = JSON.parse(body)
      console.log(`POST /api/products ricevuto: slug=${doc.slug} active=${doc.active} unlisted=${doc.unlisted} madeToOrder=${doc.madeToOrder} productionDays=${doc.productionDays} shippingDays=${doc.shippingDays} varianti=${doc.variants.length}`)
      const skus = doc.variants.map(variant => variant.sku)
      console.log(`SKU univoci: ${new Set(skus).size} · primo: ${skus[0]} · ultimo: ${skus[skus.length - 1]} · OSS presenti: ${skus.filter(sku => sku.endsWith('-OSS')).length}`)
      res.statusCode = 201
      res.end(JSON.stringify({ doc: { id: 'local-draft', ...doc } }))
    })
    return
  }
  if (req.method === 'PATCH' && url.pathname.startsWith('/api/products/')) {
    let body = ''
    req.on('data', chunk => { body += chunk })
    req.on('end', () => {
      const doc = JSON.parse(body)
      console.log(`PATCH ${url.pathname}: active=${doc.active} unlisted=${doc.unlisted} varianti=${doc.variants.length}`)
      res.end(JSON.stringify({ doc: { id: 'local-draft', ...doc } }))
    })
    return
  }
  res.statusCode = 404
  res.end(JSON.stringify({ docs: [], error: 'not_found' }))
})
server.listen(Number(process.env.PORT ?? 4011), '127.0.0.1', () => console.log(`Fixture CMS locale in ascolto su http://127.0.0.1:${process.env.PORT ?? 4011}`))
