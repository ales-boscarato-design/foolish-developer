const clamp = p => Math.max(0, Math.min(1, p))
function attach(stage) {
  if(!stage)return
  const reduced = matchMedia('(prefers-reduced-motion: reduce)')
  const surface=stage.querySelector('[data-infinity-surface]')
  if (!surface || reduced.matches || navigator.connection?.saveData || !('IntersectionObserver' in window)) return
  const abort = new AbortController()
  const asset = u => new URL(u,import.meta.url)
  let viewer, loading=false, active=false, failed=false, mounted=false, raf=0, shown=0, previous=0
  let scrollOrigin=window.scrollY, moved=false, resize
  const viewport=window.visualViewport
  function progress(){
    const height=viewport?.height || window.innerHeight
    const rect=surface.getBoundingClientRect()
    const top=rect.top-(viewport?.offsetTop || 0)
    // Let the whole stage enter with breathing room. On short screens that
    // cannot fit it all, start only once most of the viewport shows the stage.
    const start=Math.max(height*.26,height-rect.height-Math.min(42,height*.05))
    const span=Math.min(height*.55,Math.max(260,stage.offsetHeight*.8),start-height*.14)
    return clamp((start-top)/span)
  }
  function detach(){
    if(failed)return
    failed=true;abort.abort();cancelAnimationFrame(raf)
    visibility.disconnect();resize?.disconnect()
    reduced.removeEventListener('change',detach)
    stage.dataset.motion='poster';viewer?.dispose()
  }
  function draw(now){
    raf=0
    if(!viewer || !active || failed) return
    const target=mounted && moved ? progress() : 0
    const dt=previous?Math.min((now-previous)/1000,.09):1/60
    previous=now
    const gap=target-shown
    shown+=Math.sign(gap)*Math.min(Math.abs(gap)*(1-Math.exp(-7*dt)),.93*dt)
    if(Math.abs(target-shown)<.0015) shown=target
    try{viewer.render(shown)}catch{detach();return}
    if(!mounted){
      mounted=true;stage.dataset.motion='live'
      // Even if scrolling beat the download, show the original pose first.
      if(moved && progress()>0) schedule()
    }
    stage.dataset.progress=shown.toFixed(3)
    if(target!==shown) schedule()
  }
  function schedule(){if(!raf && viewer && active && !failed) raf=requestAnimationFrame(draw)}
  function wake(){
    if(Math.abs(scrollOrigin-window.scrollY)>2) moved=true
    schedule()
  }
  async function load(){
    if(loading || failed || !active || !moved) return
    loading=true
    try{
      const [mod, res]=await Promise.all([
        import(asset('./home-render.mjs').href),fetch(asset('./home-skin.glb'),{signal:abort.signal})
      ])
      if(!res.ok) throw Error('Home asset unavailable')
      const data=await res.arrayBuffer()
      if(failed || reduced.matches)return
      viewer=mod.drawHome(surface,data)
      viewer.canvas.addEventListener('webglcontextlost',detach,{once:true})
      if('ResizeObserver' in window){resize=new ResizeObserver(schedule);resize.observe(surface)}
      schedule()
    }catch{detach()}
  }
  function wakeAndLoad(){wake();if(active)void load()}
  const visibility=new IntersectionObserver(([entry])=>{
    active=entry.isIntersecting
    if(active){previous=0;void load();schedule()}
  },{threshold:.01})
  visibility.observe(surface)
  window.addEventListener('scroll',wakeAndLoad,{passive:true,signal:abort.signal})
  window.addEventListener('resize',schedule,{passive:true,signal:abort.signal})
  viewport?.addEventListener('resize',schedule,{passive:true,signal:abort.signal})
  reduced.addEventListener('change',detach)
  return detach
}
if (!customElements.get('foolish-home-motion')) customElements.define('foolish-home-motion',class extends HTMLElement {
  connectedCallback(){ queueMicrotask(()=>{if(this.isConnected && !this.detach)this.detach=attach(this.querySelector('[data-infinity-home]'))}) }
  disconnectedCallback(){this.detach?.();this.detach=undefined}
})
