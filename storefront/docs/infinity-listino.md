# INFINITY — listino «Prezzi, dai kit ai ricambi»

Stato: sezione pubblicata sulla route commerciale `/[locale]/infinity` (draft PR #86), ancora
incompleta per scelta. Questo file dice **cosa manca al catalogo** prima della vendita, e
distinguerlo dal codice, che è invece completo e verificato.

## Regola

La pagina non contiene importi: kit, pelle e ricambi si leggono dal prodotto di catalogo
`foolish-infinity` che il configuratore già legge dal CMS
(`getProductBySlug('foolish-infinity')` → `infinityPriceList()` / `infinityParts()` in
`storefront/src/lib/infinity-kit.ts`). Un articolo compare nel listino **solo** quando ha
insieme:

1. uno SKU presente nel prodotto di catalogo,
2. un `price` numerico valido (> 0) sulla variante,
3. `stockStatus` `available` o `low`.

Se una delle tre manca, il listino mostra il fallback: riga kit con «Prezzo non disponibile»
oppure colonna «Pelle e ricambi» con «Non ancora in vendita». Nessun prezzo ipotetico, nessun
link a un prodotto inesistente.

I kit mostrano un prezzo unico solo se i tre colori hanno lo stesso prezzo in CMS. Se un colore
diverge, la riga resta senza prezzo e il prezzo reale si legge nel configuratore, che è la
stessa fonte del checkout.

## Kit completi — approvati

| Formato | SKU (grafite/avorio/ossido) | Prezzo approvato | Nel catalogo |
| --- | --- | --- | --- |
| 1×1 · 1 pelle · 15 × 15 cm | `INF-1X1-GRA` `INF-1X1-AVO` `INF-1X1-OSS` | 21,95 € | da creare in CMS |
| 3×1 · 3 pelli · 45 × 15 cm | `INF-3X1-…` | 57,38 € | da creare in CMS |
| 2×2 · 4 pelli · 30 × 30 cm | `INF-2X2-…` | 65,60 € | da creare in CMS |
| 3×2 · 6 pelli · 45 × 30 cm | `INF-3X2-…` | 92,00 € | da creare in CMS |
| 3×3 · 9 pelli · 45 × 45 cm | `INF-3X3-…` | 121,88 € | da creare in CMS |

Gli SKU kit sono l'unico codice strutturato già concordato (formato × colore, vedi
`INFINITY_FORMATS` / `INFINITY_COLORS`), e restano il contratto del checkout.

## Pelle e ricambi — da popolare prima della vendita

`INFINITY_PART_CATALOG` in `storefront/src/lib/infinity-kit.ts` è la tabella di aggancio:
oggi tutti i valori sono `null`, quindi il listino non pubblica nessuna riga. Gli SKU reali
li assegna il CMS: vanno scritti lì, senza inventarli nel codice.

| Articolo | Prezzo | Stato | Cosa serve |
| --- | --- | --- | --- |
| Pelle Infinity con base | 14,50 € (approvato) | prezzo approvato, **record di catalogo assente** | variante con SKU assegnato dal CMS, `price` 14.50, stock verificato |
| Base sfusa | — | solo ricambio, prezzo **non** approvato | prezzo approvato + SKU |
| Lato Ogiva con fissaggi | 2,00 € ipotetico | **da confermare** | prezzo approvato + SKU |
| Angolo Ogiva | 2,00 € ipotetico | **da confermare** | prezzo approvato + SKU |
| Fissaggi di ricambio | — | prezzo **non** definito, si vendono solo in confezione | prezzo approvato + SKU |

Regole fisse:

- la pelle si vende **con** la base; la base sfusa esiste solo come ricambio;
- una riga «da confermare» non entra nella vista cliente: i prezzi ipotetici dell'anteprima
  privata (`c9c72b3`) restano fuori da questa pagina;
- la pelle compare nel listino allo stesso modo dei kit, cioè solo quando il catalogo
  conferma prezzo e disponibilità: fino ad allora la colonna dice «Non ancora in vendita»
  invece di mostrare 14,50 € che il checkout non potrebbe onorare.

## Passi a carico del catalogo (non del codice)

1. Creare nel CMS il prodotto `foolish-infinity` con le 15 varianti formato × colore
   (`scripts/import-infinity-kit.ts`, che scrive `active: false` e `unlisted: true`).
2. Aggiungere le varianti «Pelle Infinity con base» e i ricambi approvati al prodotto, con
   gli SKU reali del catalogo.
3. Compilare `INFINITY_PART_CATALOG` con quegli SKU.
4. Verificare in CMS prezzi e `stockStatus`; solo dopo si può valutare `active: true` /
   `unlisted: false`.

## Verifica del codice (indipendente dal catalogo)

`npm run test:infinity --prefix storefront` copre, con fixture locali:

- kit: `infinityPriceList()` e `readInfinitySelection()` leggono gli stessi centesimi;
- divergenza colori: la riga kit non mostra un prezzo fisso falso;
- pelle: prezzo incluso solo quando l'aggancio di catalogo esiste (fixture con lo SKU);
- ricambi non approvati: mai esposti;
- nessun importo del listino scritto come letterale nella route.
