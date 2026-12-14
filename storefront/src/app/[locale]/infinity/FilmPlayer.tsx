'use client'

import { useRef, useSyncExternalStore } from 'react'
import { useTranslations } from 'next-intl'

const FILM_SRC = '/infinity/sala-infinity.mp4'
const subscribe = () => () => {}

/**
 * Il film parte solo su richiesta: il `<video>` non ha `src` finché il `<details>`
 * non viene aperto, quindi al primo paint non esiste alcuna richiesta del file.
 */
export function FilmPlayer() {
  const t = useTranslations('infinity.gallery')
  const videoRef = useRef<HTMLVideoElement | null>(null)
  const hydrated = useSyncExternalStore(subscribe, () => true, () => false)

  const onToggle = (event: React.SyntheticEvent<HTMLDetailsElement>) => {
    const isOpen = event.currentTarget.open
    const video = videoRef.current
    if (!video) return
    if (isOpen) {
      if (!video.getAttribute('src')) video.src = FILM_SRC
    } else {
      video.pause()
    }
  }

  return (
    <details id="film" hidden={!hydrated} onToggle={onToggle}>
      <summary>{t('filmSummary')}</summary>
      <video ref={videoRef} controls playsInline preload="none" aria-label={t('filmLabel')} poster="/infinity/sala-mobile.webp" />
      <small>{t('filmNote')}</small>
    </details>
  )
}
