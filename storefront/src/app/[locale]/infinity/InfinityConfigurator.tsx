'use client'

import { useEffect, useState, useSyncExternalStore } from 'react'
import { useTranslations } from 'next-intl'
import { useCart } from '@/lib/cart'
import type { Product } from '@/lib/cms'
import { INFINITY_DEFAULT_FINISH_ID, INFINITY_FINISHES, INFINITY_FORMATS, readInfinitySelection } from '@/lib/infinity-kit'

const subscribe = () => () => {}
export function InfinityConfigurator({ product, locale }: { product: Product; locale: string }) {
  const t = useTranslations('infinity')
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
  const color = selection.color as keyof typeof INFINITY_FINISHES
  const inFinishes = Boolean(INFINITY_FINISHES[color])
  const availability = resolved.variant?.stockStatus === 'low'
    ? (resolved.variant.limitedQty !== undefined ? t('builder.lowStock', { count: resolved.variant.limitedQty }) : t('builder.lowStockNoQty'))
    : t('builder.available')
  const status = resolved.state !== 'orderable' || !resolved.variant
    ? t('builder.unavailable')
    : `${availability} · ${format?.cells} · ${inFinishes ? t(`finishes.${color}`) : selection.color}`
  return <div className="actions infinity-cart-actions" hidden={!mounted}>
    <p role="status">{status}</p>
    {resolved.state === 'orderable' ? <button type="button" onClick={clickAdd}>{t('builder.addToCart')}</button> : <button type="button" disabled>{t('builder.unavailable')}</button>}
    {added && <a href={`/${locale}/checkout`}>{t('builder.checkout')}</a>}
  </div>
}
