# INFINITY — listino, finiture e mapping di attivazione

Stato: sezione pubblicata sulla route commerciale `/[locale]/infinity` (draft PR #86). Il codice
legge **tutto** dal prodotto di catalogo `foolish-infinity`; questo file dice cosa deve esistere
in CMS perché i prezzi diventino acquistabili. Nessun record è stato creato in produzione.

## Regola

La pagina non contiene importi: kit, pelle e ricambi si leggono dal prodotto di catalogo
(`getProductBySlug('foolish-infinity')` → `infinityPriceList()` / `infinityParts()` in
`storefront/src/lib/infinity-kit.ts`). Un articolo compare nel listino **solo** quando ha
insieme:

1. lo SKU atteso presente nel prodotto di catalogo,
2. un `price` numerico valido (> 0) sulla variante,
3. `stockStatus` `available` o `low`.

Se una delle tre manca, il listino mostra il fallback: riga kit con «Prezzo non disponibile»
oppure colonna «Pelle e ricambi» con «Non ancora in vendita». Nessun prezzo ipotetico, nessun
link a un prodotto inesistente, nessuna CTA comprabile senza SKU e stato validi.

I kit mostrano un prezzo unico solo se **le tre finiture** hanno lo stesso prezzo in CMS. Se una
diverge, la riga resta senza prezzo e il prezzo reale si legge nel configuratore, che è la
stessa fonte del checkout.

## Finiture di lancio

Sono finiture della **cornice e delle basi**, non della superficie in silicone. La pelle
mantiene il suo colore. Stesso prezzo per tutte e tre: nessuna maggiorazione colore.

| id interno | Etichetta | SKU | Render in pagina |
| --- | --- | --- | --- |
| `avorio` | Bianco avorio | `<formato>-AVO` | `*-avorio.webp`, dichiarato **indicativo** |
| `grafite` | Nero opaco | `<formato>-GRA` | `*-grafite.webp`, dichiarato **indicativo** |
| `legno` | Legno chiaro | `<formato>-LEG` | `*-legno.webp`, dichiarato **indicativo** |

«Legno chiaro» è il nome di una finitura **uniforme** di un pezzo stampato in 3D, senza
venatura: come Bianco avorio e Nero opaco è un colore opaco, non un effetto legno. I render
mostrano la cornice e le basi in quella tinta, con la stessa pelle; le tonalità sono indicative
fino ai campioni fisici, e in pagina lo dice la didascalia. Non si mostrano venature né render
inventati: i quindici WebP sono gli stessi byte dell'anteprima privata (hash nei test).

### Rosso ossido — escluso, SKU conservati

Il rosso ossido non fa parte del lancio e non è selezionabile: `INFINITY_LEGACY_FINISHES` lo
tiene solo come riferimento storico (`INF-<formato>-OSS`), `infinityVariantSku()` non lo genera
e la pagina non lo nomina. Gli asset `*-ossido.webp` restano nel repository per gli ordini
storici ma non vengono mostrati. **Non riusare `OSS`, le sue immagini o la sua etichetta per
Legno chiaro**: la finitura nuova ha codice `LEG` e render propri.

## Kit completi — approvati, invariati

| Formato | SKU (AVO / GRA / LEG) | Prezzo approvato | Nel catalogo |
| --- | --- | --- | --- |
| 1×1 · 1 pelle · 15 × 15 cm | `INF-1X1-AVO` `INF-1X1-GRA` `INF-1X1-LEG` | 21,95 € | da creare in CMS |
| 3×1 · 3 pelli · 45 × 15 cm | `INF-3X1-…` | 57,38 € | da creare in CMS |
| 2×2 · 4 pelli · 30 × 30 cm | `INF-2X2-…` | 65,60 € | da creare in CMS |
| 3×2 · 6 pelli · 45 × 30 cm | `INF-3X2-…` | 92,00 € | da creare in CMS |
| 3×3 · 9 pelli · 45 × 45 cm | `INF-3X3-…` | 121,88 € | da creare in CMS |

Un kit comprende **una base per pelle**, una sola cornice Ogiva per tutta la tela e i fissaggi
del perimetro. Il prezzo della base non si somma: è già nei kit.

## Pelle e ricambi — prezzi approvati, record da creare

`INFINITY_PART_CATALOG` è il contratto di aggancio: contiene la **radice** dello SKU di ogni
pezzo, e lo SKU completo si compone con la finitura (`infinityPartSku`). La finitura è quella
della cornice e delle basi, quindi ogni pezzo esiste in tre varianti allo stesso prezzo: la
scelta arriva al fulfillment dentro lo SKU, non in una nota libera. Finché il CMS non le crea,
la colonna «Pelle e ricambi» dice «Non ancora in vendita».

| Articolo | SKU atteso (Bianco avorio / Nero opaco / Legno chiaro) | Prezzo approvato | Contenuto |
| --- | --- | --- | --- |
| Pelle Infinity con base | `INF-PELLA-BASE-AVO` · `-GRA` · `-LEG` | 14,50 € | una pelle + una base |
| Base di ricambio | `INF-BASE-RIC-AVO` · `-GRA` · `-LEG` | 4,00 € | una base sfusa |
| Lato Ogiva con fissaggi | `INF-LATO-OGIVA-AVO` · `-GRA` · `-LEG` | 2,00 € | 2 cassette, 2 perni e 2 chiavi inclusi |
| Angolo Ogiva | `INF-ANGOLO-OGIVA-AVO` · `-GRA` · `-LEG` | 2,00 € | un angolo |

I fissaggi non sono una riga a parte: sono compresi nel prezzo del lato e non hanno un prezzo
di confezione approvato. Il listino dei ricambi non contiene alcun `clips`.

La riga del listino ha il suo pulsante «Aggiungi al carrello» (`InfinityParts.tsx`), che legge
la finitura selezionata nello stesso gruppo `frame-color` dei kit: cliccando si aggiunge la
variante di quella finitura. Una riga compare solo se **tutte e tre** le finiture hanno SKU,
prezzo valido e stato acquistabile, e allo stesso prezzo; se una manca, la riga sparisce
invece di mostrare un importo che il checkout non confermerebbe.

## Mapping di attivazione (dati da configurare in CMS)

1. **Prodotto** `foolish-infinity`: `active: false`, `unlisted: true`, `section: tattoo`,
   `madeToOrder: true`, `productionDays: 2`, `shippingDays: 2`.
   Questo è ciò che scrive `scripts/import-infinity-kit.ts` (rifiuta host remoti senza
   `--allow-remote` e non tocca il catalogo live finché non lo si esegue).
2. **15 varianti kit**: `INF-<1X1|3X1|2X2|3X2|3X3>-<AVO|GRA|LEG>`, prezzo del formato
   (identico per le tre finiture), `stockStatus` verificato.
3. **12 varianti ricambio**: i quattro pezzi × tre finiture, SKU e prezzi della tabella
   sopra, `stockStatus` verificato.
4. **Disponibilità**: va verificata per formato × finitura e per ogni ricambio. La fixture
   dichiara tutto `available`, ma è un'ipotesi di test: nessuno stock è reale.
5. Solo dopo: `active: true`, `unlisted: false`. Fino a quel momento la route risponde 404 e
   nessuna variante è ordinabile.
6. **Tempi**: la pagina mostra per l'Italia «2 giorni lavorativi di produzione + 2 giorni
   lavorativi stimati per la consegna» composta da `productionDays` del prodotto e dallo stesso
   margine del checkout (`TRANSIT_MARGIN_DAYS.IT_EU`); il checkout calcola la data per
   destinazione, festività e orario limite. Nessun «4 giorni» di calendario.

### Cosa manca prima di rendere ordinabili le varianti

- **Stock reale per formato × finitura.** I formati grandi richiedono il montaggio verificato:
  se un formato non è pronto, va lasciato `unavailable` (resta visibile ma non acquistabile).
- **Campioni fisici delle tre finiture.** I render sono indicativi e la pagina lo dichiara:
  quando arrivano i campioni, si confrontano le tinte (avorio `#e7dcc3`, nero `#242426`, legno
  `#b1865a` — gli stessi valori dei campioni CSS e della vista 3D) e, se serve, si rifanno i
  quindici WebP.
- **Codice `OSS` ritirato.** Se in CMS esistono varianti `INF-*-OSS`, vanno tenute
  `unavailable` (o rimosse dal prodotto di lancio): il checkout accetta qualsiasi variante
  acquistabile del prodotto, quindi l'esclusione dal lancio va garantita anche nei dati. Il
  mapping non genera SKU `OSS`, né per i kit né per i ricambi.
- **Prova d'ordine reale** con pagamento e spedizione, non solo fino alla creazione della
  sessione Stripe.
- **Limite del checkout risolto il 01/12/2026** (card `t_87cd7e08`): `items_json` viveva in un
  solo valore metadata Stripe da 500 caratteri, e con le etichette reali di Infinity tre righe
  distinte stavano in 427 caratteri, quattro in 577: la quarta riga riceveva «Dati ordine troppo
  lunghi». Ora le righe viaggiano in `items_json` finché ci stanno, altrimenti in blocchi
  (`items_json_1..n` + `items_json_format = chunks_v1` + `items_json_chunks`) letti da un unico
  decoder condiviso; in `items_json` resta comunque una copia completa con SKU, quantità e prezzo
  per i lettori della release precedente durante un deploy. Il tetto resta per i carrelli in cui
  nemmeno quella copia sta in un valore (misurato: ventisette righe distinte lo superano), e anche
  lì il checkout rifiuta invece di scrivere una sessione che qualcuno leggerebbe a metà. Il
  confine è fissato in `checkout.infinity.test.ts` e `checkout-items-metadata.test.ts`.

## Fixture e semina (staging, mai produzione)

- `storefront/src/lib/infinity-kit.fixture.ts`: 15 kit + 4 ricambi con i prezzi approvati e
  disponibilità ipotetica. Importata solo da test e da `scripts/import-infinity-kit.ts`
  (guardia automatica in `infinity-kit.test.ts`).
- `storefront/scripts/fixture-cms-infinity.mjs`: stub CMS locale con gli stessi 19 SKU, per
  vedere pagina, configuratore e listino senza toccare il CMS vero.

## Verifica del codice (indipendente dal catalogo)

`npm run test:infinity --prefix storefront` copre:

- parametrico 5 formati × 3 finiture: prezzo e stato dal catalogo, listino e configuratore
  sugli stessi centesimi;
- tre finiture esatte, SKU `AVO`/`GRA`/`LEG`; `OSS` non genera SKU e il rosso ossido non è
  selezionabile nemmeno se una variante ossido risultasse disponibile;
- quindici render (5 formati × 3 finiture) byte-identici al commit stampa3d, WebP 940×575,
  campioni CSS e colori 3D coerenti con i render; nessun fallback testuale in pagina;
- divergenza prezzi fra finiture: la riga kit non mostra un prezzo fisso falso;
- ricambi: 1450/400/200/200 solo con SKU, prezzo e stock validi; nessuna riga fissaggi;
- checkout: una sola riga per SKU (kit e ricambi), prezzo dal catalogo, rifiuto 400 per
  variante esaurita o assente, nessuna sessione Stripe creata in quei casi;
- nessun importo del listino scritto nella route.
