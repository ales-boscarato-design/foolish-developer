'use client'

import { useEffect, useState } from 'react'
import { useLocale } from 'next-intl'
import { getPromoBarPhase, nextPromoBarBoundary, promoBarCopy } from '@/lib/promo-bar'

export function usePromoBarPhase(onPhaseSync?: (phase: ReturnType<typeof getPromoBarPhase>) => void) {
  const [phase, setPhase] = useState<ReturnType<typeof getPromoBarPhase>>(null)


  useEffect(() => {
    let timer: ReturnType<typeof setTimeout>
    const update = () => {
      clearTimeout(timer)
      const now = new Date()
      const nextPhase = getPromoBarPhase(now)
      setPhase(nextPhase)
      onPhaseSync?.(nextPhase)
      const nextBoundary = nextPromoBarBoundary(now)
      if (nextBoundary !== null) {
        const timeout = Math.min(nextBoundary - now.getTime() + 50, 2_147_483_647)
        timer = setTimeout(update, Math.max(0, timeout))
      }
    }
    const wake = () => update()
    const frame = requestAnimationFrame(update)
    window.addEventListener('focus', wake)
    window.addEventListener('pageshow', wake)
    document.addEventListener('visibilitychange', wake)
    return () => {
      cancelAnimationFrame(frame)
      clearTimeout(timer)
      window.removeEventListener('focus', wake)
      window.removeEventListener('pageshow', wake)
      document.removeEventListener('visibilitychange', wake)
    }
  }, [onPhaseSync])

  return phase
}

export function PromoBar() {
  const locale = useLocale() as keyof typeof promoBarCopy
  const phase = usePromoBarPhase()

  if (!phase || phase === 'ended') return null
  const [firstLine, secondLine] = promoBarCopy[locale] ?? promoBarCopy.it

  return (
    <aside
      aria-label={secondLine}
      className="flex min-h-9 flex-col items-center justify-center gap-1 bg-[var(--accent)] px-3 py-2 text-center text-xs font-semibold text-black"
    >
      {phase === 'before-cutoff' && <span>{firstLine}</span>}
      <span>{secondLine}</span>
    </aside>
  )
}
