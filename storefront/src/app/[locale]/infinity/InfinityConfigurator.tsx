'use client'

import { useEffect, useState, useSyncExternalStore } from 'react'
import { useCart } from '@/lib/cart'
import type { Product } from '@/lib/cms'
import { INFINITY_DEFAULT_FINISH_ID, INFINITY_FINISHES, INFINITY_FORMATS, readInfinitySelection } from '@/lib/infinity-kit'

const subscribe = () => () => {}
export function InfinityConfigurator({ product, locale }: { product: Product; locale: string }) {
  const mounted = useSyncExternalStore(subscribe, () => true, () => false)
  const [selection, setSelection] = useState({ format: 'single', color: INFINITY_DEFAULT_FINISH_ID as string })
  const [added, setAdded] = useState(false)
  const add = useCart(state => state.add)
  const resolved = readInfinitySelection(product, selection.format, selection.color)
  useEffect(() => {
    const fieldset = document.getElementById('sizes')
    const update = () => {
      const format = fieldset?.querySelector<HTMLInputElement>('[name="layout"]:checked')?.id ?? 'single'
      const color = fieldset?.querySelector<HTMLInputElement>('[name="frame-color"]:checked')?.value ?? INFINITY_DEFAULT_FINISH_ID
      setSelection({ format, color })
      setAdded(false)
    }
    fieldset?.addEventListener('change', update)
    return () => fieldset?.removeEventListener('change', update)
  }, [])
  const clickAdd = () => {
    if (resolved.state !== 'orderable' || !resolved.variant) return
    add(product, resolved.variant, { colore: selection.color }, 1)
    setAdded(true)
  }
  const format = INFINITY_FORMATS[selection.format as keyof typeof INFINITY_FORMATS]
  const color = INFINITY_FINISHES[selection.color as keyof typeof INFINITY_FINISHES]
  const status = resolved.state !== 'orderable' || !resolved.variant
    ? 'Non disponibile'
    : `${resolved.variant.stockStatus === 'low' ? (resolved.variant.limitedQty !== undefined ? `Ultimi ${resolved.variant.limitedQty} pezzi` : 'Ultimi pezzi') : 'Disponibile'} · ${format?.cells} · ${color?.label ?? selection.color}`
  return <div className="actions infinity-cart-actions" hidden={!mounted}>
    <p role="status">{status}</p>
    {resolved.state === 'orderable' ? <button type="button" onClick={clickAdd}>Aggiungi al carrello</button> : <button type="button" disabled>Non disponibile</button>}
    {added && <a href={`/${locale}/checkout`}>Vai al checkout</a>}
  </div>
}
