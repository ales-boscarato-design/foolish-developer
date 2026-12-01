'use client'

import { useEffect, useRef, useSyncExternalStore } from 'react'
import { useTranslations } from 'next-intl'

const src = '/infinity/ogiva-montaggio-1x1.mp4'
const subscribe = () => () => {}
export function AssemblyPlayer() {
  const t = useTranslations('infinity.assembly')
  const ref = useRef<HTMLVideoElement>(null)
  const hydrated = useSyncExternalStore(subscribe, () => true, () => false)
  useEffect(() => {
    const video = ref.current
    const assembly = video?.closest<HTMLDetailsElement>('.assembly-details')
    if (!video || !assembly) return
    const pauseWhenClosed = () => { if (!assembly.open) video.pause() }
    assembly.addEventListener('toggle', pauseWhenClosed)
    return () => assembly.removeEventListener('toggle', pauseWhenClosed)
  }, [])
  return (
    <>
      <details className="ogiva-player" hidden={!hydrated} onToggle={event => {
        const video = ref.current
        if (!video) return
        if (event.currentTarget.open && !video.getAttribute('src')) video.src = src
        if (!event.currentTarget.open) video.pause()
      }}>
        <summary>{t('videoSummary')}</summary>
        <video ref={ref} controls playsInline preload="none" poster="/infinity/ogiva-esploso.webp" aria-label={t('videoLabel')} />
      </details>
      <noscript><a href={src}>{t('noscript')}</a></noscript>
    </>
  )
}
