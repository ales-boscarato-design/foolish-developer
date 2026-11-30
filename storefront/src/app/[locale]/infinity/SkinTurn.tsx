'use client'

import { useEffect, useRef, useState, useSyncExternalStore } from 'react'

type Face = 'front' | 'rear'
interface SkinHandle {
  pose: (face: Face, animate?: boolean) => void
  clear: () => void
}
interface SkinModule {
  mountSkin: (options: {stage: HTMLElement; container: HTMLElement; url: string; onLost: () => void}) => Promise<SkinHandle>
}
const subscribe = () => () => {}
const viewerUrl = '/infinity/viewer.mjs'
const modelUrl = '/infinity/infinity-kit.glb'

export function SkinTurn() {
  const hydrated = useSyncExternalStore(subscribe, () => true, () => false)
  const [face, setFace] = useState<Face>('front')
  const [mode, setMode] = useState<'static' | 'loading' | 'ready'>('static')
  const [status, setStatus] = useState('')
  const stageRef = useRef<HTMLDivElement>(null)
  const canvasRef = useRef<HTMLDivElement>(null)
  const handle = useRef<SkinHandle | null>(null)
  const request = useRef(false)
  const faceRef = useRef<Face>('front')
  const changed = useRef(false)

  useEffect(() => () => { handle.current?.clear(); handle.current = null }, [])

  function select(next: Face) {
    if (request.current) changed.current = true
    faceRef.current = next
    setFace(next)
    handle.current?.pose(next)
  }

  async function toggle() {
    if (request.current) return
    if (handle.current) {
      handle.current.clear()
      handle.current = null
      setMode('static')
      setStatus('Vista renderizzata.')
      return
    }
    const stage = stageRef.current, container = canvasRef.current
    if (!stage || !container) return
    request.current = true
    changed.current = false
    const beganAt = faceRef.current
    setMode('loading')
    setStatus('Caricamento della pelle in 3D…')
    try {
      // Same image decoding path as Stage3D, within this preview's CSP.
      if ('createImageBitmap' in window) {
        Object.defineProperty(window, 'createImageBitmap', { value: undefined, configurable: true })
      }
      const { mountSkin } = await import(/* webpackIgnore: true */ /* turbopackIgnore: true */ viewerUrl) as SkinModule
      const nextHandle = await mountSkin({ stage, container, url: modelUrl, onLost: () => {
        handle.current = null
        setMode('static')
        setStatus('3D interrotto. Fronte e retro restano visibili nei render.')
      } })
      if (!stage.isConnected) { nextHandle.clear(); return }
      const desired = changed.current ? faceRef.current : 'rear'
      handle.current = nextHandle
      nextHandle.pose(beganAt, false)
      faceRef.current = desired
      setFace(desired)
      setMode('ready')
      if (desired !== beganAt) nextHandle.pose(desired)
      setStatus('Usa Fronte e Retro per girare la pelle.')
    } catch {
      if (!stage.isConnected) return
      if (!changed.current) { faceRef.current = 'rear'; setFace('rear') }
      setMode('static')
      setStatus('3D non disponibile qui. Puoi vedere il logo nel render del retro.')
    } finally {
      request.current = false
    }
  }

  return (
    <fieldset className="skin-turn">
      <legend>Fronte e retro</legend>
      <input type="radio" name="skin-face" id="skin-front" checked={face === 'front'} onChange={() => select('front')} />
      <input type="radio" name="skin-face" id="skin-rear" checked={face === 'rear'} onChange={() => select('rear')} />
      <div className="skin-view" ref={stageRef} data-mode={mode}>
        <figure className="skin-front-view">
          {/* eslint-disable-next-line @next/next/no-img-element */}
          <img src="/infinity/pelle-fronte.webp" width={1000} height={840} loading="lazy" alt="Fronte della pelle sintetica rosata in luce radente, con gli incastri lungo i bordi" />
        </figure>
        <figure className="skin-rear-view">
          {/* eslint-disable-next-line @next/next/no-img-element */}
          <img src="/infinity/pelle-retro.webp" width={1000} height={840} loading="lazy" alt="Retro della pelle con il marchio FOOLISH inciso" />
        </figure>
        <div className="skin-canvas" ref={canvasRef} hidden={mode !== 'ready'} aria-hidden="true" />
        <span className="skin-frame-index skin-front-view">Fronte</span>
        <span className="skin-frame-index skin-rear-view">Retro</span>
      </div>
      <div className="skin-actions">
        <label htmlFor="skin-front">Fronte</label>
        <label htmlFor="skin-rear">Retro · Logo</label>
        <button type="button" id="skin-3d" hidden={!hydrated} aria-disabled={mode === 'loading'} aria-busy={mode === 'loading'} onClick={toggle}>
          {mode === 'ready' ? 'Torna ai render' : 'Ruota in 3D'}
        </button>
      </div>
      <p className="caption" role="status">{status}</p>
    </fieldset>
  )
}
