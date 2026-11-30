'use client'

import { useEffect, useRef } from 'react'

interface HeroHandle { render(progress: number): void; clear(): void }
interface HeroModule { mountHero: (options: {container: HTMLElement; url: string; model: ArrayBuffer; onLost: () => void}) => Promise<HeroHandle> }
const MODEL = '/infinity/hero-ogiva.glb'
const SCRIPT = '/infinity/hero-ogiva.mjs'
const APPROACH_END = .14 // Matches the first camera beat in the renderer.
const REST = .0006
const PACE = .90

export function HeroScroll() {
  const containerRef = useRef<HTMLDivElement>(null)
  useEffect(() => {
    const canvas = containerRef.current
    const section = canvas?.closest<HTMLElement>('.scroll-hero')
    const sticky = section?.querySelector<HTMLElement>('.scroll-hero-sticky')
    if (!section || !sticky || !canvas) return
    const node = section, renderBox = canvas, pin = sticky
    const reduced = matchMedia('(prefers-reduced-motion: reduce)')
    const connection = (navigator as Navigator & {connection?: {saveData?: boolean}}).connection
    let staticByPreference = reduced.matches || Boolean(connection?.saveData)
    let loading = false, failed = false, stopped = false, raf = 0, warmRaf = 0
    let shown = 0, velocity = 0, lastTick = 0
    let scene: HeroHandle | null = null
    let pending: AbortController | null = null

    function measure() {
      const r = node.getBoundingClientRect()
      const span = Math.max(1, node.offsetHeight - pin.offsetHeight)
      return {visible: r.bottom > 0 && r.top < innerHeight, progress: Math.min(1, Math.max(0, -r.top / span))}
    }
    function allowed() {
      return !stopped && !document.hidden && !reduced.matches && !connection?.saveData && !failed
    }
    function schedule() {
      if (!raf) raf = requestAnimationFrame(update)
    }
    function paint() {
      const approach = Math.min(1, shown / APPROACH_END)
      const ease = approach * approach * (3 - 2 * approach)
      node.style.setProperty('--hero-chrome', String(1 - ease))
      if (!scene) node.style.setProperty('--hero-still-scale', String(1 + .24 * ease))
      scene?.render(shown)
    }
    function update(now: number) {
      raf = 0
      if (!allowed()) {
        lastTick = velocity = 0
        return
      }
      const {visible, progress} = measure()
      if (!visible) {
        lastTick = velocity = 0
        return
      }
      // Native scroll sets the destination only. It never waits for the 3D.
      if (!scene && progress > .005 && (progress < 1 || !location.hash)) void begin()
      const target = scene ? progress : Math.min(progress, APPROACH_END)
      const error = target - shown
      const previous = shown
      if (Math.abs(error) <= REST) {
        shown = target; lastTick = velocity = 0
      } else {
        const dt = lastTick ? Math.min(.12, (now - lastTick) / 1000) : 1 / 60
        lastTick = now
        if (velocity * error < 0) velocity = 0
        const wanted = PACE * Math.max(-.55, Math.min(.40, 6 * error))
        velocity = wanted + (velocity - wanted) * Math.exp(-dt / .09)
        // Never overshoot when the fingers change direction or when a small movement settles.
        shown += Math.sign(error) * Math.min(Math.abs(error), Math.abs(velocity * dt))
        schedule()
      }
      if (shown !== previous) paint()
      if (scene && shown > 0 && node.dataset.motion !== 'ready') node.dataset.motion = 'ready'
    }
    async function begin() {
      if (!allowed() || scene || loading) return
      loading = true
      const attempt = new AbortController()
      pending = attempt
      try {
        // After the poster, fetch the model and import the renderer concurrently.
        const [{ mountHero }, model] = await Promise.all([
          import(/* webpackIgnore: true */ /* turbopackIgnore: true */ SCRIPT) as Promise<HeroModule>,
          fetch(MODEL, { signal: attempt.signal }).then(response => {
            if (!response.ok) throw new Error('Modello Ogiva non disponibile')
            return response.arrayBuffer()
          }),
        ])
        if (!allowed() || attempt.signal.aborted) return
        const ready = await mountHero({container: renderBox, url: MODEL, model, onLost: () => {
          failed = true; scene = null; node.dataset.motion = 'static'
        }})
        if (stopped || failed || attempt.signal.aborted || reduced.matches || connection?.saveData) {ready.clear();return}
        scene = ready
        if (!document.hidden && measure().visible) {
          paint()
          if (shown > 0) node.dataset.motion = 'ready'
        }
        schedule()
      } catch {
        if (!stopped && !attempt.signal.aborted) {failed = true; node.dataset.motion = 'static'}
      } finally {
        const cancelled = attempt.signal.aborted
        attempt.abort()
        pending = null
        loading = false
        if (cancelled && allowed()) resume()
      }
    }
    function warmAfterPoster() {
      if (!allowed() || location.hash || scene || loading || warmRaf) return
      const poster = node.querySelector<HTMLImageElement>('.scroll-hero-poster')
      // Give the lightweight poster a paint before preparing the hidden WebGL scene.
      void (poster?.decode() ?? Promise.resolve()).catch(() => {}).then(() => {
        if (!allowed() || warmRaf || scene || loading || location.hash) return
        warmRaf = requestAnimationFrame(() => {
          warmRaf = requestAnimationFrame(() => {
            warmRaf = 0
            if (!location.hash && measure().visible) void begin()
          })
        })
      })
    }
    function resume() { schedule(); warmAfterPoster() }
    function syncPreference() {
      const useStill = reduced.matches || Boolean(connection?.saveData)
      if (useStill === staticByPreference) return
      staticByPreference = useStill
      if (useStill) {
        pending?.abort()
        scene?.clear(); scene = null; node.dataset.motion = 'static'
        shown = lastTick = velocity = 0
        node.style.removeProperty('--hero-chrome')
        node.style.removeProperty('--hero-still-scale')
      } else if (!failed) {node.dataset.motion = 'armed'; resume()}
    }
    window.addEventListener('scroll', schedule, {passive: true})
    window.addEventListener('resize', schedule, {passive: true})
    document.addEventListener('visibilitychange', resume)
    reduced.addEventListener('change', syncPreference)
    if (connection instanceof EventTarget) connection.addEventListener('change', syncPreference)
    node.dataset.motion = staticByPreference ? 'static' : 'armed'
    warmAfterPoster()
    return () => {
      stopped = true; pending?.abort(); cancelAnimationFrame(raf); cancelAnimationFrame(warmRaf)
      window.removeEventListener('scroll', schedule); window.removeEventListener('resize', schedule)
      document.removeEventListener('visibilitychange', resume)
      reduced.removeEventListener('change', syncPreference); scene?.clear()
      if (connection instanceof EventTarget) connection.removeEventListener('change', syncPreference)
    }
  }, [])

  return <div className="scroll-hero-canvas" ref={containerRef} aria-hidden="true" />
}
