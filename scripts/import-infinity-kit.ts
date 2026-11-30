// Importa il prodotto active: false e unlisted: true per costruzione (fail-closed).
// Attivare richiede active: true, unlisted: false e stockStatus verificato nel CMS: la fixture non è stock.
//
// Autenticazione: `CMS_API_KEY` (utente Payload, `users API-Key`) per le scritture di catalogo,
// oppure `STOREFRONT_API_SECRET` per gli ambienti in cui lo scope servizio ha `products.create`
// (in produzione lo scope storefront NON ce l'ha: products è del solo scope catalog).
//
// `INFINITY_IMAGE_ID` è l'id di un media già caricato: la collezione richiede almeno un'immagine,
// e il prodotto non viene creato senza.
import { infinityPartsFixture } from '../storefront/src/lib/infinity-kit.fixture'

async function main() {
  const base = process.env.PAYLOAD_PUBLIC_URL
  const apiKey = process.env.CMS_API_KEY
  const secret = process.env.STOREFRONT_API_SECRET
  const allowRemote = process.argv.includes('--allow-remote')
  if (!base || (!apiKey && !secret)) throw new Error('PAYLOAD_PUBLIC_URL e CMS_API_KEY (o STOREFRONT_API_SECRET) sono obbligatori')
  const url = new URL(base)
  if (!allowRemote && !['localhost', '127.0.0.1'].includes(url.hostname)) throw new Error(`Rifiutato host remoto ${url.hostname}: usare --allow-remote solo con approvazione`)
  const headers: Record<string, string> = {
    'content-type': 'application/json',
    ...(apiKey ? { authorization: `users API-Key ${apiKey}` } : { 'x-storefront-secret': secret as string }),
  }
  const query = new URL('/api/products?where[slug][equals]=foolish-infinity&limit=1', url)
  const existingResponse = await fetch(query, { headers })
  if (!existingResponse.ok) throw new Error(`Lettura CMS fallita: HTTP ${existingResponse.status}`)
  const existing = await existingResponse.json() as { docs?: Array<{ id: string }> }
  const target = existing.docs?.[0]
  const imageId = process.env.INFINITY_IMAGE_ID
  if (!target && !imageId) throw new Error('INFINITY_IMAGE_ID obbligatorio per creare il prodotto: la collezione richiede almeno un\'immagine')
  const { id: _fixtureId, ...fields } = infinityPartsFixture
  const payload = {
    ...fields,
    active: false,
    unlisted: true,
    ...(imageId ? { images: [{ image: /^\d+$/.test(imageId) ? Number(imageId) : imageId, alt: 'FOOLISH INFINITY — cornice Ogiva' }] } : {}),
  }
  const endpoint = target ? new URL(`/api/products/${encodeURIComponent(target.id)}`, url) : new URL('/api/products', url)
  const response = await fetch(endpoint, { method: target ? 'PATCH' : 'POST', headers, body: JSON.stringify(payload) })
  if (!response.ok) {
    const detail = await response.text().catch(() => '')
    throw new Error(`Scrittura CMS fallita: HTTP ${response.status} ${detail.slice(0, 400)}`)
  }
  const saved = await response.json() as { doc?: { id?: string | number } }
  console.log(`Import Infinity completato: ${url.toString()} · ${target ? 'PATCH' : 'POST'} id=${saved.doc?.id} · ${payload.variants.length} varianti (15 kit + 12 ricambi) · active=false unlisted=true`)
}

main().catch(error => {
  console.error(error instanceof Error ? error.message : error)
  process.exitCode = 1
})
