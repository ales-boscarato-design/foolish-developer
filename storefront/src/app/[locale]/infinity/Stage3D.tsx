'use client'

import { useCallback, useEffect, useRef, useState, useSyncExternalStore } from 'react'

type Pose = 'top' | 'orbit' | 'rear'

interface ViewerHandle {
  pose: (p: Pose) => void
  update: () => void
  clear: () => void
  setFrameColor: (color: string) => void
}

interface ViewerModule {
  mount: (opts: {
    stage: HTMLElement
    container: HTMLElement
    url: string
    readLayout: () => number[]
    readFrameColor: () => string
    onLost: () => void
  }) => Promise<ViewerHandle>
}

const VIEWER_URL = '/infinity/viewer.mjs'
const MODEL_URL = '/infinity/infinity-kit.glb'

/**
 * Import a runtime, fuori dal bundle: `viewer.mjs` (con Three.js già incluso) non deve
 * entrare nel bundle iniziale, e il GLB deve partire solo dopo il click.
 */
async function importViewer(url: string): Promise<ViewerModule> {
  // `webpackIgnore`/`turbopackIgnore`: il modulo resta un import nativo a runtime, così
  // Three.js e il loader non finiscono nel bundle iniziale. La CSP dello storefront
  // consente `script-src 'self'` (niente `unsafe-eval`), quindi il percorso deve essere
  // un import di modulo, non `new Function`.
  preferImageTexturePath()
  const mod = (await import(/* webpackIgnore: true */ /* turbopackIgnore: true */ url)) as ViewerModule
  if (typeof mod?.mount !== 'function') throw new Error('Modulo 3D privo di mount().')
  return mod
}

/**
 * La CSP condivisa dello storefront concede `img-src blob:` ma non `connect-src blob:`.
 * Three.js (dentro `viewer.mjs`) decodifica le texture incorporate nel GLB da un object
 * URL: se `createImageBitmap` è disponibile usa `fetch()` e la CSP lo blocca, lasciando
 * il modello senza texture. Disattivandolo si forza il percorso `<img>` (TextureLoader),
 * consentito. La modifica vale solo per questa pagina di anteprima, senza deroghe CSP
 * al resto del sito.
 */
function preferImageTexturePath() {
  if ('createImageBitmap' in window) {
    Object.defineProperty(window, 'createImageBitmap', { value: undefined, configurable: true })
  }
}

const readLayout = (): number[] => {
  const checked = document.querySelector<HTMLInputElement>('[name=layout]:checked')
  return (checked?.value ?? '1,1').split(',').map(Number)
}
const readFrameColor = () => document.querySelector<HTMLInputElement>('[name=frame-color]:checked')?.value ?? 'grafite'

/** Nessuna sorgente esterna da osservare: serve solo a distinguere server e client. */
const noopSubscribe = () => () => {}

export function Stage3D() {
  // Il blocco azioni resta nascosto nell'HTML servito: senza JavaScript non deve
  // comparire un bottone inerte (stessa scelta dell'artefatto approvato). Lo snapshot
  // server è `false`, quello client `true`: nessun setState in un effetto.
  const mounted = useSyncExternalStore(
    noopSubscribe,
    () => true,
    () => false,
  )
  const [mode, setMode] = useState<'static' | 'loading' | 'ready'>('static')
  const [status, setStatus] = useState('')
  const handleRef = useRef<ViewerHandle | undefined>(undefined)
  const enableRef = useRef<HTMLButtonElement | null>(null)
  // Disabilitare il bottone durante il caricamento toglie il focus (Chrome lo porta
  // su BODY): ricordiamo se il focus era nostro per restituirlo a fine azione, ma
  // solo se l'utente non l'ha spostato nel frattempo.
  const restoreFocusRef = useRef(false)
  const busyRef = useRef(false)

  // Il blocco azioni resta nascosto nell'HTML servito: senza JavaScript non deve
  // comparire un bottone inerte (stessa scelta dell'artefatto approvato).
  const stage = () => document.getElementById('stage')
  const canvasBox = () => document.getElementById('canvas')

  const goStatic = useCallback(() => {
    handleRef.current?.clear()
    handleRef.current = undefined
    const box = canvasBox()
    if (box) box.hidden = true
    const el = stage()
    if (el) {
      el.dataset.mode = 'static'
      delete el.dataset.objects
      delete el.dataset.bases
    }
    setMode('static')
  }, [])

  useEffect(() => {
    const sizes = document.getElementById('sizes')
    const onChange = (event: Event) => {
      if (event.target instanceof HTMLInputElement && event.target.name === 'frame-color') {
        handleRef.current?.setFrameColor(readFrameColor())
      } else {
        handleRef.current?.update()
      }
    }
    sizes?.addEventListener('change', onChange)
    return () => {
      sizes?.removeEventListener('change', onChange)
      handleRef.current?.clear()
      handleRef.current = undefined
    }
  }, [])

  // Durante il caricamento il bottone è disabilitato: un gesto di navigazione
  // dell'utente (pointer, Tab, frecce, Esc) annulla la restituzione del focus, così
  // non glielo si riprende se l'ha già spostato.
  useEffect(() => {
    if (mode !== 'loading') return
    const onPointer = () => {
      restoreFocusRef.current = false
    }
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Tab' || e.key === 'ArrowUp' || e.key === 'ArrowDown' || e.key === 'Escape') {
        restoreFocusRef.current = false
      }
    }
    document.addEventListener('pointerdown', onPointer, true)
    document.addEventListener('keydown', onKey, true)
    return () => {
      document.removeEventListener('pointerdown', onPointer, true)
      document.removeEventListener('keydown', onKey, true)
    }
  }, [mode])

  /**
   * Riabilita il bottone a fine azione (successo o fallback). Se il focus era nostro
   * e l'utente non l'ha mosso, lo si restituisce al bottone: l'anello
   * `:focus-visible` torna visibile e la posizione in pagina resta prevedibile.
   */
  const releaseToggle = useCallback(() => {
    const el = enableRef.current
    if (el) el.disabled = false
    if (!restoreFocusRef.current) return
    restoreFocusRef.current = false
    const active = document.activeElement
    if (!active || active === document.body) el?.focus({ preventScroll: true })
  }, [])

  const toggle = async () => {
    if (handleRef.current) {
      goStatic()
      setStatus('Vista da fermo.')
      return
    }
    const stageEl = stage()
    const box = canvasBox()
    const enable = enableRef.current
    if (!stageEl || !box) return
    // Una sola richiesta per volta: niente import/GLB duplicati.
    if (busyRef.current) return
    busyRef.current = true
    setMode('loading')
    setStatus('Caricamento del modello…')
    if (enable) {
      restoreFocusRef.current = document.activeElement === enable
      enable.disabled = true
    }
    try {
      const { mount } = await importViewer(VIEWER_URL)
      const handle = await mount({
        stage: stageEl,
        container: box,
        url: MODEL_URL,
        readLayout,
        readFrameColor,
        onLost: () => {
          handleRef.current = undefined
          const target = stage()
          if (target) {
            target.dataset.mode = 'static'
            delete target.dataset.objects
            delete target.dataset.bases
          }
          const container = canvasBox()
          if (container) container.hidden = true
          setMode('static')
          setStatus('3D interrotto. Le viste del prodotto restano disponibili.')
        },
      })
      handleRef.current = handle
      stageEl.dataset.mode = 'ready'
      setMode('ready')
      setStatus('Trascina per girare il quadro.')
    } catch {
      goStatic()
      setStatus('Il 3D non è disponibile. Puoi continuare con le immagini.')
    } finally {
      busyRef.current = false
      releaseToggle()
    }
  }

  return (
    <div className="actions" id="actions" hidden={!mounted}>
      <button type="button" id="enable" ref={enableRef} onClick={toggle} aria-busy={mode === 'loading'}>
        {mode === 'loading' ? 'Caricamento 3D…' : mode === 'ready' ? 'Torna alle immagini' : 'Guarda in 3D'}
      </button>
      <button
        type="button"
        id="top"
        hidden={mode !== 'ready'}
        onClick={() => handleRef.current?.pose('top')}
      >
        Dall’alto
      </button>
      <button
        type="button"
        id="orbit"
        hidden={mode !== 'ready'}
        onClick={() => handleRef.current?.pose('orbit')}
      >
        Tre quarti
      </button>
      <button type="button" id="rear" hidden={mode !== 'ready'} onClick={() => handleRef.current?.pose('rear')}>
        Da dietro
      </button>
      <p id="status" role="status">
        {status}
      </p>
    </div>
  )
}
