import type { MigrateDownArgs, MigrateUpArgs } from '@payloadcms/db-postgres'
import { sql } from '@payloadcms/db-postgres'

/**
 * Snapshot della promessa di produzione, congelato sull'ordine al pagamento.
 *
 * PERCHE'. La data promessa nasce da una stima della coda di produzione letta al
 * momento del pagamento (giorni base del prodotto + giorni di coda per formato).
 * Se la si ricalcolasse in lettura, ogni nuovo ordine o rimborso sposterebbe la
 * promessa di un cliente che ha gia' pagato. Lo snapshot e' la prova di cosa e'
 * stato promesso e con quali dati e' stato calcolato.
 *
 * ADDITIVA E NULLA-SAFE. Una colonna `jsonb` senza default e senza NOT NULL: gli
 * ordini esistenti restano validi con il campo a NULL, e il codice che legge
 * l'ordine tratta NULL come "nessuna promessa congelata" (che e' esattamente la
 * verita' per gli ordini creati prima di questa feature). Nessun backfill: una
 * promessa ricostruita a posteriori non e' una promessa fatta al cliente.
 *
 * ROLLBACK. `down()` non distrugge la colonna: con `push: false` il codice
 * vecchio ignora i campi che non dichiara, mentre un DROP cancellerebbe l'unica
 * copia di un dato che serve a ricostruire la promessa. La migrazione e'
 * idempotente (`IF NOT EXISTS`), quindi dopo un rollback un nuovo `up()` non
 * fallisce.
 */
export async function up({ db }: MigrateUpArgs): Promise<void> {
  await db.execute(sql`
    ALTER TABLE "orders"
      ADD COLUMN IF NOT EXISTS "production_eta_snapshot" jsonb
  `)
}

export async function down(_args: MigrateDownArgs): Promise<void> {
  // Intenzionalmente nessun DROP COLUMN: vedi l'intestazione.
}
