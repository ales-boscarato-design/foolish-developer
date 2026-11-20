'use client'

/**
 * Riga «produzione» nella scheda prodotto e nel carrello.
 *
 * PERCHE' UN COMPONENTE SOLO. Scheda prodotto e carrello devono mostrare la
 * stessa promessa: se ognuno la calcolasse per conto suo, la scheda potrebbe
 * dire 3 giorni e il carrello 5 per lo stesso ordine. Qui c'e' una sola lettura
 * (la rotta server `GET /api/produzione/coda`) e una sola regola di resa
 * (`buildProductionEtaView`).
 *
 * NIENTE STIME IN OTTICA OTTIMISTICA. La richiesta e' `no-store` e non esiste un
 * valore di ripiego inventato nel browser: se la risposta non arriva o non e'
 * valida, si mostra il tempo base dichiarato dal prodotto (quando la pagina lo
 * conosce) e si dice che la stima puo' variare. Nessuna data.
 */

import { useEffect, useState } from 'react'
import { useLocale, useTranslations } from 'next-intl'
import {
  buildProductionEtaView,
  formatPromisedDate,
  parseProductionEtaResponse,
  type ProductionEtaViewInput,
} from '@/lib/production-eta'

export interface ProductionEtaLineInput {
  sku: string
  quantity: number
}

interface ProductionEtaNoteProps {
  lines: ProductionEtaLineInput[]
  /** Tempi base dichiarati dal prodotto (scheda prodotto). Nel carrello e' ignoto. */
  baseProductionDays?: number | null
  className?: string
}

const REQUEST_DEBOUNCE_MS = 250

export function ProductionEtaNote({ lines, baseProductionDays, className }: ProductionEtaNoteProps) {
  const t = useTranslations('productionEta')
  const locale = useLocale()
  // La risposta e' legata alla richiesta che l'ha prodotta (`key`): un carrello
  // cambiato non eredita la stima precedente, nemmeno per un render.
  const [answer, setAnswer] = useState<{ key: string; estimate: ProductionEtaViewInput | null } | null>(null)

  // La chiave raccoglie SKU e quantita': il carrello e' un array nuovo a ogni
  // render e non deve rilanciare la richiesta.
  const requestKey = lines
    .filter((line) => line.sku && Number.isSafeInteger(line.quantity) && line.quantity > 0)
    .map((line) => `${line.sku}:${line.quantity}`)
    .join('|')

  useEffect(() => {
    const requested = requestKey
      ? requestKey.split('|').map((entry) => {
          const separator = entry.lastIndexOf(':')
          return { sku: entry.slice(0, separator), quantity: Number(entry.slice(separator + 1)) }
        })
      : []

    if (requested.length === 0) return

    const controller = new AbortController()
    const timer = setTimeout(() => {
      const params = new URLSearchParams()
      for (const line of requested) params.append('sku', line.sku)
      for (const line of requested) params.append('pieces', String(line.quantity))

      fetch(`/api/produzione/coda?${params.toString()}`, {
        signal: controller.signal,
        // Mai una risposta stantia per sembrare piu' veloci: la data promessa
        // dipende da quanti pezzi sono gia' in coda oggi.
        cache: 'no-store',
      })
        .then(async (response) => (response.ok ? parseProductionEtaResponse(await response.json()) : null))
        .then((parsed) => {
          if (controller.signal.aborted) return
          setAnswer({ key: requestKey, estimate: parsed })
        })
        .catch(() => {
          if (controller.signal.aborted) return
          setAnswer({ key: requestKey, estimate: null })
        })
    }, REQUEST_DEBOUNCE_MS)

    return () => {
      controller.abort()
      clearTimeout(timer)
    }
  }, [requestKey])

  // Prima della risposta non si mostra niente: meglio nessuna riga che una riga
  // che cambia sotto gli occhi del cliente. Con il carrello vuoto non c'e'
  // nulla da promettere.
  const settled = answer !== null && answer.key === requestKey
  if (!settled || !requestKey) return null

  const view = buildProductionEtaView({ estimate: answer.estimate, baseProductionDays })

  return (
    <div
      className={className ?? 'rounded-xl px-4 py-3 text-sm border'}
      style={{ backgroundColor: 'var(--card)', borderColor: 'var(--border)' }}
      data-production-eta={view.kind}
    >
      {view.kind === 'estimate' ? (
        <>
          <p className="font-semibold mb-0.5" style={{ color: 'var(--foreground)' }}>
            {t('title')}
          </p>
          <p className="text-xs leading-relaxed" style={{ color: 'var(--muted-fg)' }}>
            {t('estimate', {
              days: view.days,
              date: formatPromisedDate(locale, view.promisedDate),
            })}
          </p>
        </>
      ) : (
        <>
          <p className="font-semibold mb-0.5" style={{ color: 'var(--foreground)' }}>
            {t('title')}
          </p>
          <p className="text-xs leading-relaxed" style={{ color: 'var(--muted-fg)' }}>
            {view.baseDays !== null
              ? t('fallbackWithBase', { days: view.baseDays })
              : t('fallbackUnknown')}
          </p>
          <p className="text-xs leading-relaxed mt-1" style={{ color: 'var(--muted-fg)' }}>
            {t('fallbackWarning')}
          </p>
        </>
      )}
    </div>
  )
}
