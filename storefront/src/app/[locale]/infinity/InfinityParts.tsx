'use client'

import { useEffect, useState, useSyncExternalStore } from 'react'
import { useCart } from '@/lib/cart'
import type { Product } from '@/lib/cms'
import { formatMoneyCents } from '@/lib/money'
import {
  INFINITY_DEFAULT_FINISH_ID,
  INFINITY_FINISHES,
  infinityPartSelection,
  type InfinityFinishId,
  type InfinityPartPrice,
} from '@/lib/infinity-kit'

const subscribe = () => () => {}

/**
 * Pelle e ricambi acquistabili dalla stessa pagina, con la finitura scelta per la cornice.
 *
 * La finitura non è una nota libera: cambia lo SKU (`INF-BASE-RIC-AVO` contro `-GRA`), quindi
 * arriva al fulfillment dentro la riga d'ordine. Il prezzo mostrato è quello del catalogo,
 * letto per la finitura attiva; una finitura non acquistabile disabilita il pulsante invece
 * di aggiungere al carrello un articolo che il checkout rifiuterebbe.
 */
export function InfinityParts({ product, parts, locale }: { product: Product; parts: InfinityPartPrice[]; locale: string }) {
  const mounted = useSyncExternalStore(subscribe, () => true, () => false)
  const [finishId, setFinishId] = useState<InfinityFinishId>(INFINITY_DEFAULT_FINISH_ID)
  const [added, setAdded] = useState<string | null>(null)
  const add = useCart(state => state.add)

  useEffect(() => {
    const fieldset = document.getElementById('sizes')
    const update = () => {
      const value = fieldset?.querySelector<HTMLInputElement>('[name="frame-color"]:checked')?.value ?? INFINITY_DEFAULT_FINISH_ID
      const known = Object.keys(INFINITY_FINISHES).includes(value) ? value as InfinityFinishId : INFINITY_DEFAULT_FINISH_ID
      setFinishId(known)
      setAdded(null)
    }
    update()
    fieldset?.addEventListener('change', update)
    return () => fieldset?.removeEventListener('change', update)
  }, [])

  const finish = INFINITY_FINISHES[finishId]

  const addPart = (part: InfinityPartPrice) => {
    const selection = infinityPartSelection(product, part.id, finishId)
    if (selection.state !== 'orderable' || !selection.variant) return
    add(product, selection.variant, { colore: finishId }, 1)
    setAdded(part.id)
  }

  return <>
    <p className="infinity-parts-finish" role="status">
      Finitura selezionata: <strong>{finish.label}</strong> — vale per cornice e basi. La pelle mantiene il suo colore.
    </p>
    <dl aria-label="Pelle e ricambi acquistabili">
      {parts.map(part => {
        const selection = infinityPartSelection(product, part.id, finishId)
        const orderable = selection.state === 'orderable' && selection.variant !== null
        return <div key={part.id}>
          <dt>{part.label}<small>{part.detail}</small></dt>
          <dd>
            <span>{selection.priceCents === null ? formatMoneyCents('it', part.priceCents) : formatMoneyCents('it', selection.priceCents)}€</span>
            <button type="button" onClick={() => addPart(part)} disabled={!mounted || !orderable}>
              {orderable ? 'Aggiungi al carrello' : 'Non disponibile'}
            </button>
          </dd>
        </div>
      })}
    </dl>
    {added && <p className="infinity-parts-added"><a href={`/${locale}/checkout`}>Vai al checkout</a></p>}
  </>
}
