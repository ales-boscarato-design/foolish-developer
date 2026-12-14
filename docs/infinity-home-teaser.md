# FOOLISH INFINITY — teaser della home

Un solo gesto sotto l’hero esistente: la seconda pelle si avvicina e si posa sulle linguette della prima. L’immagine e il link sono presenti nell’HTML; il 3D non è un prerequisito per navigare. Il sorgente Blender non viene modificato e il render web non va presentato come prova della consistenza.

## Preview e rilascio

- Il teaser è attivo in tutte e cinque le lingue della home e punta a `/<locale>/infinity` con il testo di `messages/<locale>.json` (`infinity.teaser`). Per disattivarlo senza cambiare codice, imposta `FOOLISH_INFINITY_HOME=0` sullo storefront e ridistribuisci il servizio.
- Il rollout richiede approvazione dell’anteprima e verifica live della landing commerciale con il prodotto ordinabile. Non puntare mai la home pubblica a Tailscale. Non cambiare CSP, checkout o catalogo per integrare il teaser.
- Il menu è in carico separatamente (`t_a4266bf7`, prerequisito `t_5ac907b8`). Il teaser non modifica `Nav.tsx` e non blocca il lancio commerciale.
- La replica privata contiene l’hero e il teaser della home reale, senza runtime di acquisto, prodotti/CMS o tracciamenti. In quella copia il CTA porta alla landing privata.

## Sorgenti e rigenerazione

Il `.glb` (una mesh, una deformazione temporanea, pose campionate) proviene da `~/.hermes/profiles/stampa3d/workspace/foolish-infinity/masters-silicone/FOOLISH-INFINITY-02-Innesto-Rosato.blend`. Eseguire `blender -b -noaudio <master.blend> --python-exit-code 2 --python scripts/infinity-home/export-home.py -- public/infinity-home/home-skin.glb` dalla cartella `storefront`. Verificare che il primo fotogramma contenga una sola pelle, entrambe intere a fine innesto e nessuna flessione residua.

Bundlare `scripts/infinity-home/draw-home.js` con esbuild `0.27.0` e Three.js `0.187.0`: `esbuild scripts/infinity-home/draw-home.js --bundle --format=esm --minify --target=es2020 --outfile=public/infinity-home/home-render.mjs`, risolvendo `three` dalle dipendenze di lavoro isolate (oppure usando `--alias:three=<assoluto>/three/build/three.module.js`). Non cambiare `package.json` dello storefront per rigenerare un asset già compilato. `home-scroll.mjs` è il bootstrap, non il renderer: avvia download e vista solo all’ingresso in viewport dopo uno scroll. Il poster WebP viene dalla posa WebGL zero, non da una foto o da un fotogramma con due pelli.

Per il QA automatico e l’export HTTPS vedi `~/.hermes/profiles/stampa3d/workspace/foolish-infinity/landing/home-teaser/`. La suite controlla viewport desktop/mobile, scroll reversibile, movimento ridotto, senza JS e GLB non disponibile. Un risultato Playwright non qualifica Safari su un iPhone fisico.
