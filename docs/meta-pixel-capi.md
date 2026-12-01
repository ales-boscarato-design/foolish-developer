# Pixel Meta e Conversions API

Il sito invia eventi al pixel **`1197188622445284`** ("Dati Pixel FOOLISH 07/07/2025
Api+Pixel", business VERO `1072354914861972`) su due canali che parlano dello stesso
evento:

| Canale | Dove vive | Evento |
|---|---|---|
| Pixel browser | `storefront/src/components/MetaPixel.tsx` + `src/lib/meta-pixel-client.ts` | `PageView`, `Purchase` |
| Conversions API | `src/lib/meta-capi.ts` + `src/lib/meta-purchase.ts`, chiamata dal webhook Stripe | `Purchase` |

La deduplica dipende da una cosa sola: **lo stesso `event_id` da entrambi i lati**. L'id
e' `purchase_<order_ref>` (`src/lib/meta-events.ts`), deterministico perche' il webhook
puo' essere ritentato e la pagina di ringraziamento puo' essere ricaricata.

## Variabili d'ambiente (servizio `Storefront`, ambiente `production`)

Nessuna di queste sta nel repository.

| Variabile | Pubblica? | Cosa e' |
|---|---|---|
| `NEXT_PUBLIC_META_PIXEL_ID` | si (finisce nel bundle) | Id del pixel: `1197188622445284`. Se manca, il pixel non viene montato. |
| `META_PIXEL_ID` | no | Stesso id, lato server. Se i due divergono si producono due dataset e la deduplica non avviene mai. |
| `META_CAPI_ACCESS_TOKEN` | no | Token della Conversions API, generato in Events Manager (Data sources → pixel → Impostazioni → Conversions API → Genera token di accesso). |
| `META_CAPI_TEST_EVENT_CODE` | no | Facoltativa. Impostata, gli eventi finiscono in "Test Events" invece che nelle statistiche. Va rimossa dopo la prova. |

Scrittura della variabile segreta (il valore passa da stdin, mai da argv):

```bash
railway variable set META_CAPI_ACCESS_TOKEN --stdin -s Storefront -e production
```

La variabile **non entra in vigore da sola**: serve un nuovo deploy del servizio.

La versione della Graph API e' pinnata in `META_GRAPH_VERSION` (`src/lib/meta-capi.ts`):
va alzata prima che Meta dismetta quella in uso, ed e' un cambio di una riga con i test
che gia' coprono l'endpoint.

## Consenso: e' la condizione, non un dettaglio

Prima di questo lavoro il sito non chiedeva nulla e la pagina privacy dichiarava di non
usare cookie di profilazione. Con un pixel quella frase sarebbe falsa, quindi:

- `src/lib/meta-consent.ts` definisce il cookie `foolish_consent` (JSON codificato,
  versione, 180 giorni, `SameSite=Lax`).
- `src/components/ConsentBanner.tsx` chiede la scelta: "Solo necessari" o "Accetta
  tutti", nessuna casella preselezionata, revocabile dal link «Cookie» nel footer.
- Senza `marketing: true` **non viene emesso il tag del pixel** e nessuna richiesta parte
  verso `connect.facebook.net`.
- Gli eventi della pagina (il `Purchase` della conferma d'ordine) possono arrivare prima
  che `fbevents.js` sia eseguito: vengono messi in coda e consegnati appena il pixel e'
  pronto, invece di essere persi. Attenzione al dettaglio che rende il caso reale:
  `onReady` di `next/script` scatta **prima** che lo script inline sia inserito nel
  documento, quindi `window.fbq` in quel momento non esiste — il flush riprova per
  qualche secondo (`flushMetaQueueWhenReady`) invece di dichiarare la coda vuota.
- Alla revoca del consenso gli eventi nostri si fermano subito (interruttore in
  `meta-pixel-client.ts`) e la coda viene svuotata. `fbevents.js`, una volta eseguito,
  resta in pagina: smette di essere caricato alla navigazione successiva. E' quello che
  dice l'informativa, e il test verifica che la dica.
- Il checkout allega il consenso alla sessione Stripe (`meta_consent: granted|denied`).
  Il webhook lo rilegge: senza `granted` la Conversions API esce con
  `skipped: consent_denied` **prima** di calcolare un hash o toccare la rete.
- I testi di privacy e cookie sono aggiornati nelle cinque lingue
  (`storefront/messages/*.json`), e `src/lib/meta-consent.test.ts` fallisce se una lingua
  torna a dichiarare che il sito non traccia.

## Dati personali

Email, telefono, nome, cognome, citta', CAP e paese partono **solo** come SHA-256
(normalizzati come vuole Meta). `_fbp`/`_fbc` viaggiano in chiaro per specifica e sono
registrati sui metadata della sessione **solo** con consenso.

IP e user agent **non** vengono mandati dalla Conversions API: nel webhook l'IP della
richiesta e' quello di Stripe, non del cliente, e attribuire un acquisto a un datacenter
sarebbe un dato falso. Il pixel browser manda IP e user agent veri per la sua meta' di
evento.

## Prova che l'evento arriva

1. **Test Events**: impostare `META_CAPI_TEST_EVENT_CODE` e fare un acquisto di prova;
   l'evento compare in Events Manager → Test Events con valore, valuta e `event_id`.
   Gli eventi di test **non** aggiornano `last_fired_time`.
2. **Acquisto reale**: dopo il deploy con le credenziali, un ordine vero produce
   `Purchase` con `event_id = purchase_<order_ref>`. La riga `[webhook] meta capi
   purchase <order_ref>: sent` nel log del servizio Storefront dice l'esito lato nostro;
   Events Manager dice l'esito lato Meta. Servono entrambi.
3. **Lettura dall'account**: `METAADS_LIST_AD_ACCOUNT_PIXELS` deve restituire
   `last_fired_time` aggiornato a oggi. E' l'unica prova che non dipende dai nostri log.

## Cosa non e' verificato da questo codice

- Un acquisto reale: richiede un pagamento vero (o una chiave di test Stripe, che oggi
  non e' configurata).
- `last_fired_time` aggiornato: richiede il token in Railway **e** un evento reale.
- La consegna dei beacon del pixel browser dietro un blocker pubblicitario: e' il motivo
  per cui esiste la Conversions API, e nessun test lo puo' simulare.
