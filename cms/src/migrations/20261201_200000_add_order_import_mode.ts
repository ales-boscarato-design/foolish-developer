import { MigrateDownArgs, MigrateUpArgs, sql } from '@payloadcms/db-postgres'

/**
 * Modalita' doganale (DAP/DDP) scelta dal cliente per le spedizioni extra-UE.
 *
 * PERCHE'. Dal 01/12/2026 il cliente sceglie nel carrello come pagare i dazi e
 * l'IVA all'importazione: DAP (li paga alla consegna al corriere) o DDP (sono
 * inclusi nel prezzo che ci paga). La scelta non puo' restare implicita: creare
 * una pratica DDP per un ordine DAP ci fa pagare i dazi al posto del cliente
 * (ordine 31, Basilea: 47,72 EUR di costo contro 14,99 incassati). E' anche il
 * campo da cui dipende la pratica di spedizione, quindi vive sull'ordine.
 *
 * ADDITIVA E NULLA-SAFE. Nessun default, nessun NOT NULL, nessun backfill: gli
 * ordini UE/IT e quelli storici non hanno una modalita' doganale e restano
 * NULL. Un DEFAULT 'dap' avrebbe dichiarato una modalita' che nessuno ha scelto.
 *
 * ROLLBACK. `down()` toglie la colonna e il tipo. Il valore e' un'informazione
 * di scelta del cliente che vive anche nei metadata Stripe della sessione
 * (`import_mode`): togliere la colonna non rende l'ordine illeggibile. In
 * PostgreSQL non si puo' rimuovere un valore da un tipo ENUM: il `down()` non
 * tocca i valori, elimina il tipo solo se nessuna colonna lo usa.
 */
export async function up({ db }: MigrateUpArgs): Promise<void> {
  await db.execute(sql`
    DO $$ BEGIN
      CREATE TYPE enum_orders_import_mode AS ENUM ('dap', 'ddp');
    EXCEPTION WHEN duplicate_object THEN NULL;
    END $$;
  `)
  await db.execute(sql`
    ALTER TABLE "orders"
      ADD COLUMN IF NOT EXISTS "import_mode" enum_orders_import_mode
  `)
}

export async function down({ db }: MigrateDownArgs): Promise<void> {
  await db.execute(sql`
    ALTER TABLE "orders"
      DROP COLUMN IF EXISTS "import_mode"
  `)
  await db.execute(sql`DROP TYPE IF EXISTS enum_orders_import_mode`)
}
