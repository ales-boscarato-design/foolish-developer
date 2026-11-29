#!/usr/bin/env node
// Stub locale per sviluppo e test: non è uno staging e non rappresenta stock reale.
import { createServer } from 'node:http'

const cents = { '1X1': 2195, '3X1': 5738, '2X2': 6560, '3X2': 9200, '3X3': 12188 }
const formats = Object.keys(cents)
const dimensions = { '1X1': '15 × 15 cm', '3X1': '45 × 15 cm', '2X2': '30 × 30 cm', '3X2': '45 × 30 cm', '3X3': '45 × 45 cm' }
const colors = { GRA: 'Nero grafite', AVO: 'Avorio', OSS: 'Rosso ossido' }
const product = {
  id: 'infinity-fixture', name: 'FOOLISH INFINITY — Kit tela componibile', slug: 'foolish-infinity', section: 'tattoo', active: true, unlisted: false, limitedStock: false, order: 0, basePrice: 21.95, images: [], attributes: [],
  variants: formats.flatMap(format => Object.entries(colors).map(([color, label]) => ({ sku: `INF-${format}-${color}`, label: `${format} · ${label}`, price: cents[format] / 100, stockStatus: 'available', dimensions: dimensions[format], validCombinations: [] }))),
}
const server = createServer((req, res) => {
  const url = new URL(req.url ?? '/', 'http://localhost')
  res.setHeader('content-type', 'application/json; charset=utf-8')
  if (req.method === 'GET' && url.pathname === '/api/products' && url.searchParams.get('where[slug][equals]') === product.slug) return res.end(JSON.stringify({ docs: [product] }))
  if (req.method === 'GET' && url.pathname === '/api/products/infinity-fixture') return res.end(JSON.stringify(product))
  if (req.method === 'GET' && url.pathname === '/api/orders' && url.searchParams.get('limit') === '1') return res.end(JSON.stringify({ docs: [] }))
  res.statusCode = 404
  res.end(JSON.stringify({ docs: [], error: 'not_found' }))
})
server.listen(Number(process.env.PORT ?? 4011), '127.0.0.1', () => console.log(`Fixture CMS locale in ascolto su http://127.0.0.1:${process.env.PORT ?? 4011}`))
