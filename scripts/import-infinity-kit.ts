// Importa il prodotto active: false e unlisted: true per costruzione (fail-closed).
// Attivare richiede active: true, unlisted: false e stockStatus verificato nel CMS: la fixture non è stock.
import { infinityPartsFixture } from '../storefront/src/lib/infinity-kit.fixture'

async function main() {
  const base = process.env.PAYLOAD_PUBLIC_URL
  const secret = process.env.STOREFRONT_API_SECRET
  const allowRemote = process.argv.includes('--allow-remote')
  if (!base || !secret) throw new Error('PAYLOAD_PUBLIC_URL e STOREFRONT_API_SECRET sono obbligatori')
  const url = new URL(base)
  if (!allowRemote && !['localhost', '127.0.0.1'].includes(url.hostname)) throw new Error(`Rifiutato host remoto ${url.hostname}: usare --allow-remote solo con approvazione`)
  const headers = { 'content-type': 'application/json', 'x-storefront-secret': secret }
  const query = new URL('/api/products?where[slug][equals]=foolish-infinity&limit=1', url)
  const existingResponse = await fetch(query, { headers })
  if (!existingResponse.ok) throw new Error(`Lettura CMS fallita: HTTP ${existingResponse.status}`)
  const existing = await existingResponse.json() as { docs?: Array<{ id: string }> }
  const payload = { ...infinityPartsFixture, active: false, unlisted: true }
  const target = existing.docs?.[0]
  const endpoint = target ? new URL(`/api/products/${encodeURIComponent(target.id)}`, url) : new URL('/api/products', url)
  const response = await fetch(endpoint, { method: target ? 'PATCH' : 'POST', headers, body: JSON.stringify(payload) })
  if (!response.ok) throw new Error(`Scrittura CMS fallita: HTTP ${response.status}`)
  console.log(`Import Infinity completato: ${url.toString()} · ${payload.variants.length} varianti scritte (15 kit + 12 ricambi, un ricambio per finitura).`)
}

main().catch(error => {
  console.error(error instanceof Error ? error.message : error)
  process.exitCode = 1
})
