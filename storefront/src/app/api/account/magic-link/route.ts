/**
 * Magic link di accesso all'area personale.
 *
 * Perche' e' scritto cosi': l'endpoint e' pubblico e senza autenticazione, quindi
 * chiunque puo' chiedere un'email verso qualunque indirizzo. Fra novembre e
 * dicembre 2026 un client automatico ha usato questa rotta per 373 invii in otto
 * giorni (93% della posta del negozio) verso 288 indirizzi, con 3 reclami spam e
 * 17 bounce, consumando la quota Resend (100/giorno) che serve anche alle email
 * transazionali degli ordini.
 *
 * Tre difese, tutte silenziose ({ ok: true } identico, per non permettere
 * enumerazione degli indirizzi):
 *  - 1 email per indirizzo ogni 10 minuti;
 *  - 5 richieste per IP all'ora e 20 al giorno (cf-connecting-ip, poi il primo
 *    valore di x-forwarded-for);
 *  - tetto globale di magic link: 30/ora e 60/giorno (MAGIC_LINK_MAX_PER_HOUR /
 *    MAGIC_LINK_MAX_PER_DAY), che lascia capienza alle email transazionali.
 *
 * I tetti sono contati su `marketing.magic_link_requests`, cioe' a livello di
 * database: i contatori in memoria non reggono se il servizio gira su piu'
 * istanze. Il controllo e l'inserimento avvengono nella stessa transazione,
 * serializzata da un lock consultivo, quindi due richieste concorrenti non
 * possono superare il tetto insieme.
 *
 * Consenso: per un indirizzo sconosciuto non si crea piu' un iscritto `active`.
 * Il record nasce `inactive` con `source = 'magic_link'` (il valore piu'
 * prudente fra quelli ammessi dal CHECK su `status`, che non prevede `pending`)
 * e diventa `active` solo quando il link viene usato davvero, nella rotta
 * `/(customer-app)/account/auth`. Chi e' `unsubscribed` resta `unsubscribed`.
 */

import { NextRequest, NextResponse } from 'next/server'
import { createMagicToken } from '@/lib/account-auth'
import sql from '@/lib/db'

const SUPPORTED_LOCALES = ['it', 'en', 'de', 'fr', 'es']

/** Un solo magic link per indirizzo ogni dieci minuti. */
const EMAIL_WINDOW_MINUTES = 10
const EMAIL_MAX_PER_WINDOW = 1
/** Tetto per IP: un client automatico non deve poter bruciare la quota. */
const IP_MAX_PER_HOUR = 5
const IP_MAX_PER_DAY = 20
/** Tetto globale: lascia sempre capienza alle email transazionali (ordini, spedizioni). */
const GLOBAL_DEFAULT_MAX_PER_HOUR = 30
const GLOBAL_DEFAULT_MAX_PER_DAY = 60
/** Lock consultivo: serializza il controllo dei tetti fra istanze diverse. */
const MAGIC_LINK_LOCK_KEY = 728193456

export type MagicLinkOutcome =
  | 'sent'
  | 'pending_created'
  | 'rate_limited_email'
  | 'rate_limited_ip'
  | 'rate_limited_global'
  | 'send_failed'
  | 'magic_link_skip_db_error'

export interface MagicLinkLogEntry {
  event: 'magic_link'
  outcome: MagicLinkOutcome
  ip: string | null
  userAgent: string | null
  email: string
  detail?: string
}

export interface MagicLinkSubscriberRow {
  email: string
  name: string | null
  locale: string
  status: string
  source: string
}

interface AttemptInput {
  email: string
  ip: string | null
  userAgent: string | null
}

/**
 * Primitive di accesso ai dati, in transazione. Ogni metodo corrisponde a una
 * query: i tetti (quante richieste sono troppe, e in che ordine) restano qui
 * nella rotta, cosi' si possono provare senza database.
 */
export interface MagicLinkTx {
  lock(): Promise<void>
  countEmailSends(email: string, windowMinutes: number): Promise<number>
  countIpRequests(ip: string): Promise<{ hour: number; day: number }>
  countGlobalSends(): Promise<{ hour: number; day: number }>
  getSubscriber(email: string): Promise<MagicLinkSubscriberRow | null>
  /** Crea il record `inactive` per un indirizzo sconosciuto; null se esiste gia'. */
  createInactiveSubscriber(
    email: string,
    locale: string,
  ): Promise<MagicLinkSubscriberRow | null>
  recordAttempt(attempt: AttemptInput & { outcome: MagicLinkOutcome }): Promise<void>
}

export interface MagicLinkStore {
  ensureSchema(): Promise<void>
  transaction<T>(fn: (tx: MagicLinkTx) => Promise<T>): Promise<T>
  recordEmailLog(email: string, resendId: string | null): Promise<void>
}

export interface MagicLinkLimits {
  maxPerHour: number
  maxPerDay: number
}

export interface MagicLinkReservation {
  send: boolean
  outcome: MagicLinkOutcome
  subscriber: { email: string; name: string | null; locale: string } | null
}

/**
 * Tetti globali da ambiente. Un valore assente o non numerico non deve
 * disarmare la protezione: si torna ai default 30/60.
 */
export function readMagicLinkLimits(
  env: Record<string, string | undefined> = process.env,
): MagicLinkLimits {
  const positiveInt = (raw: string | undefined, fallback: number) => {
    if (!raw) return fallback
    const parsed = Number(raw)
    if (!Number.isInteger(parsed) || parsed <= 0) return fallback
    return parsed
  }
  return {
    maxPerHour: positiveInt(env.MAGIC_LINK_MAX_PER_HOUR, GLOBAL_DEFAULT_MAX_PER_HOUR),
    maxPerDay: positiveInt(env.MAGIC_LINK_MAX_PER_DAY, GLOBAL_DEFAULT_MAX_PER_DAY),
  }
}

/**
 * IP del client. Cloudflare scrive `cf-connecting-ip` e sovrascrive un valore
 * gia' presente; il primo valore di `x-forwarded-for` e' il ripiego quando la
 * richiesta non passa dal proxy. Senza nessuno dei due il tetto per IP non e'
 * applicabile (restano il tetto per indirizzo e quello globale).
 */
export function resolveClientIp(req: NextRequest): string | null {
  const cf = req.headers.get('cf-connecting-ip')?.trim()
  if (cf) return cf.slice(0, 64)
  const forwarded = req.headers.get('x-forwarded-for')
  const first = forwarded?.split(',')[0]?.trim()
  return first ? first.slice(0, 64) : null
}

function detectLocale(req: NextRequest): string {
  const accept = req.headers.get('accept-language') ?? ''
  for (const part of accept.split(',')) {
    const lang = part.split(';')[0]?.trim().slice(0, 2).toLowerCase() ?? ''
    if (SUPPORTED_LOCALES.includes(lang)) return lang
  }
  return 'it'
}

/**
 * Decide se questa richiesta puo' diventare un'email, e registra la decisione.
 * L'ordine dei controlli e' voluto: prima il caso piu' stretto (stesso
 * indirizzo), poi il client, poi la quota globale.
 */
export async function reserveMagicLink(
  store: MagicLinkStore,
  input: { email: string; ip: string | null; userAgent: string | null; locale: string },
  limits: MagicLinkLimits,
): Promise<MagicLinkReservation> {
  await store.ensureSchema()

  return store.transaction(async (tx) => {
    await tx.lock()

    const attempt: AttemptInput = {
      email: input.email,
      ip: input.ip,
      userAgent: input.userAgent,
    }

    const emailSends = await tx.countEmailSends(input.email, EMAIL_WINDOW_MINUTES)
    if (emailSends >= EMAIL_MAX_PER_WINDOW) {
      await tx.recordAttempt({ ...attempt, outcome: 'rate_limited_email' })
      return { send: false, outcome: 'rate_limited_email', subscriber: null }
    }

    if (input.ip) {
      const ipCounts = await tx.countIpRequests(input.ip)
      if (ipCounts.hour >= IP_MAX_PER_HOUR || ipCounts.day >= IP_MAX_PER_DAY) {
        await tx.recordAttempt({ ...attempt, outcome: 'rate_limited_ip' })
        return { send: false, outcome: 'rate_limited_ip', subscriber: null }
      }
    }

    const globalCounts = await tx.countGlobalSends()
    if (
      globalCounts.hour >= limits.maxPerHour ||
      globalCounts.day >= limits.maxPerDay
    ) {
      await tx.recordAttempt({ ...attempt, outcome: 'rate_limited_global' })
      return { send: false, outcome: 'rate_limited_global', subscriber: null }
    }

    let subscriber = await tx.getSubscriber(input.email)
    let created = false
    if (!subscriber) {
      const inserted = await tx.createInactiveSubscriber(input.email, input.locale)
      if (inserted) {
        subscriber = inserted
        created = true
      } else {
        // Un altro scrittore (acquisto, altra istanza) ha creato la riga nel
        // frattempo: si rilegge, senza toccarne lo stato.
        subscriber = await tx.getSubscriber(input.email)
      }
    }

    const outcome: MagicLinkOutcome = created ? 'pending_created' : 'sent'
    await tx.recordAttempt({ ...attempt, outcome })
    return {
      send: true,
      outcome,
      subscriber: {
        email: input.email,
        name: subscriber?.name ?? null,
        locale: subscriber?.locale ?? input.locale,
      },
    }
  })
}

/** Invio vero e proprio. `null` quando la chiave Resend manca (nessun invio). */
export type MagicLinkSender = (input: {
  to: string
  subject: string
  html: string
}) => Promise<{ id: string | null } | null>

export async function sendMagicLinkWithResend(input: {
  to: string
  subject: string
  html: string
}): Promise<{ id: string | null } | null> {
  const resendKey = process.env.RESEND_API_KEY
  if (!resendKey) return null
  const res = await fetch('https://api.resend.com/emails', {
    method: 'POST',
    headers: { Authorization: `Bearer ${resendKey}`, 'Content-Type': 'application/json' },
    body: JSON.stringify({
      from:
        process.env.RESEND_FROM ?? 'The Foolish Butcher <ordini@updates.thefoolishbutcher.com>',
      to: input.to,
      subject: input.subject,
      html: input.html,
    }),
  })
  const data = (await res.json().catch(() => ({}))) as { id?: string }
  if (!res.ok) throw new Error(`resend_http_${res.status}`)
  return { id: data.id ?? null }
}

function renderMagicLinkEmail(params: {
  email: string
  name: string | null
  locale: string
  loginUrl: string
}): { subject: string; html: string } {
  const isIt = params.locale === 'it'
  const greeting = `${isIt ? 'Ciao' : 'Hi'}${params.name ? ` ${params.name}` : ''},`
  const html = `
    <div style="font-family:monospace;max-width:480px;margin:0 auto;background:#0d0d0d;color:#fff;padding:32px;">
      <div style="font-size:11px;letter-spacing:2px;color:#555;text-transform:uppercase;margin-bottom:24px;">The Foolish Butcher</div>
      <p style="color:#aaa;margin-bottom:16px;">${greeting}</p>
      <p style="color:#aaa;margin-bottom:24px;">${isIt ? 'Clicca per accedere alla tua area personale. Il link scade in 15 minuti.' : 'Click to access your personal area. The link expires in 15 minutes.'}</p>
      <a href="${params.loginUrl}" style="display:inline-block;background:#c9a96e;color:#000;padding:12px 24px;text-decoration:none;font-weight:bold;font-size:13px;border-radius:4px;">${isIt ? 'Accedi' : 'Sign in'}</a>
      <p style="color:#444;font-size:11px;margin-top:32px;">${isIt ? 'Se non hai richiesto questo link, ignora questa email.' : "If you didn't request this, ignore this email."}</p>
    </div>
  `
  return {
    subject: isIt ? 'Accedi alla tua area personale' : 'Sign in to your account',
    html,
  }
}

export interface MagicLinkDeps {
  store: MagicLinkStore
  sendEmail: MagicLinkSender
  log: (entry: MagicLinkLogEntry) => void
  limits?: MagicLinkLimits
}

export function createMagicLinkHandler(deps: MagicLinkDeps) {
  return async function POST(req: NextRequest): Promise<NextResponse> {
    let email: string
    try {
      const body = await req.json()
      email = (body.email ?? '').toString().toLowerCase().trim()
    } catch {
      return NextResponse.json({ error: 'Invalid body' }, { status: 400 })
    }

    if (!email || !email.includes('@')) {
      return NextResponse.json({ error: 'Email non valida' }, { status: 400 })
    }

    const ip = resolveClientIp(req)
    const userAgent = req.headers.get('user-agent')
    const limits = deps.limits ?? readMagicLinkLimits()

    let reservation: MagicLinkReservation
    try {
      reservation = await reserveMagicLink(
        deps.store,
        { email, ip, userAgent, locale: detectLocale(req) },
        limits,
      )
    } catch (err) {
      // Fallback prudente: se il database non risponde non si invia nulla, e si
      // resta silenziosi verso il chiamante (stessa risposta di un invio).
      deps.log({
        event: 'magic_link',
        outcome: 'magic_link_skip_db_error',
        ip,
        userAgent,
        email,
        detail: err instanceof Error ? err.message : 'unknown',
      })
      return NextResponse.json({ ok: true })
    }

    if (!reservation.send || !reservation.subscriber) {
      deps.log({
        event: 'magic_link',
        outcome: reservation.outcome,
        ip,
        userAgent,
        email,
      })
      return NextResponse.json({ ok: true })
    }

    let outcome: MagicLinkOutcome = reservation.outcome
    try {
      const token = await createMagicToken(reservation.subscriber.email)
      const loginUrl = `${process.env.STOREFRONT_URL}/account/auth?token=${token}`
      const { subject, html } = renderMagicLinkEmail({
        email: reservation.subscriber.email,
        name: reservation.subscriber.name,
        locale: reservation.subscriber.locale,
        loginUrl,
      })
      const sent = await deps.sendEmail({ to: reservation.subscriber.email, subject, html })
      if (sent) {
        try {
          await deps.store.recordEmailLog(reservation.subscriber.email, sent.id)
        } catch (logErr) {
          // L'email e' partita: un errore di registro non cambia la risposta.
          deps.log({
            event: 'magic_link',
            outcome: reservation.outcome,
            ip,
            userAgent,
            email,
            detail: `email_log_failed:${logErr instanceof Error ? logErr.message : 'unknown'}`,
          })
          return NextResponse.json({ ok: true })
        }
      }
    } catch (err) {
      outcome = 'send_failed'
      deps.log({
        event: 'magic_link',
        outcome,
        ip,
        userAgent,
        email,
        detail: err instanceof Error ? err.message : 'unknown',
      })
      return NextResponse.json({ ok: true })
    }

    deps.log({ event: 'magic_link', outcome, ip, userAgent, email })
    return NextResponse.json({ ok: true })
  }
}

// ─── Implementazione PostgreSQL ────────────────────────────────────────────

/**
 * Tabelle e indici sono additivi e idempotenti: nessuna migration distruttiva,
 * nessun dato toccato, e si possono togliere tornando al comportamento di prima.
 * La DDL gira dentro lo stesso lock consultivo delle prenotazioni, quindi due
 * processi che partono insieme al deploy non si scontrano sulla creazione.
 */
export function createPostgresMagicLinkStore(db: typeof sql): MagicLinkStore {
  let schemaReady = false

  const ensureSchema = async () => {
    if (schemaReady) return
    await db.begin(async (tx) => {
      await tx`SELECT pg_advisory_xact_lock(${MAGIC_LINK_LOCK_KEY}::bigint)`
      await tx`
        CREATE TABLE IF NOT EXISTS marketing.magic_link_requests (
          id         BIGSERIAL PRIMARY KEY,
          email      TEXT NOT NULL,
          ip         TEXT,
          user_agent TEXT,
          outcome    TEXT NOT NULL,
          created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
        )
      `
      await tx`
        CREATE INDEX IF NOT EXISTS idx_magic_link_requests_email_created
          ON marketing.magic_link_requests (email, created_at)
      `
      await tx`
        CREATE INDEX IF NOT EXISTS idx_magic_link_requests_ip_created
          ON marketing.magic_link_requests (ip, created_at)
      `
      await tx`
        CREATE INDEX IF NOT EXISTS idx_magic_link_requests_created
          ON marketing.magic_link_requests (created_at)
      `
      await tx`
        CREATE INDEX IF NOT EXISTS idx_email_log_email_sent
          ON marketing.email_log (email, sent_at)
      `
      // Ritenzione: i tetti guardano al massimo un giorno indietro, quindi le
      // righe piu' vecchie di una settimana non servono. Senza questa pulizia un
      // client che insiste (ogni richiesta bloccata lascia una riga) farebbe
      // crescere la tabella senza limite.
      await tx`
        DELETE FROM marketing.magic_link_requests
        WHERE created_at < NOW() - INTERVAL '7 days'
      `
    })
    schemaReady = true
  }

  const store: MagicLinkStore = {
    ensureSchema,

    transaction: async <T>(fn: (tx: MagicLinkTx) => Promise<T>): Promise<T> => {
      // `postgres` vuole che il callback di `begin` restituisca un array (e ne
      // srotola le promise); qui interessa solo il valore di `fn`.
      const result = await db.begin(async (tx) => {
        const api: MagicLinkTx = {
          lock: async () => {
            await tx`SELECT pg_advisory_xact_lock(${MAGIC_LINK_LOCK_KEY}::bigint)`
          },

          countEmailSends: async (email, windowMinutes) => {
            const rows = await tx<{ count: number }[]>`
              SELECT COUNT(*)::int AS count
              FROM marketing.magic_link_requests
              WHERE email = ${email}
                AND outcome IN ('sent', 'pending_created')
                AND created_at > NOW() - make_interval(mins => ${windowMinutes})
            `
            return rows[0]?.count ?? 0
          },

          countIpRequests: async (ip) => {
            const rows = await tx<{ hour: number; day: number }[]>`
              SELECT
                (COUNT(*) FILTER (WHERE created_at > NOW() - INTERVAL '1 hour'))::int AS hour,
                (COUNT(*) FILTER (WHERE created_at > NOW() - INTERVAL '1 day'))::int AS day
              FROM marketing.magic_link_requests
              WHERE ip = ${ip}
                AND created_at > NOW() - INTERVAL '1 day'
            `
            return { hour: rows[0]?.hour ?? 0, day: rows[0]?.day ?? 0 }
          },

          countGlobalSends: async () => {
            const rows = await tx<{ hour: number; day: number }[]>`
              SELECT
                (COUNT(*) FILTER (WHERE created_at > NOW() - INTERVAL '1 hour'))::int AS hour,
                (COUNT(*) FILTER (WHERE created_at > NOW() - INTERVAL '1 day'))::int AS day
              FROM marketing.magic_link_requests
              WHERE outcome IN ('sent', 'pending_created')
                AND created_at > NOW() - INTERVAL '1 day'
            `
            return { hour: rows[0]?.hour ?? 0, day: rows[0]?.day ?? 0 }
          },

          getSubscriber: async (email) => {
            const rows = await tx<MagicLinkSubscriberRow[]>`
              SELECT email, name, locale, status, source
              FROM marketing.subscribers
              WHERE email = ${email}
              LIMIT 1
            `
            return rows[0] ?? null
          },

          createInactiveSubscriber: async (email, locale) => {
            const rows = await tx<MagicLinkSubscriberRow[]>`
              INSERT INTO marketing.subscribers (email, status, locale, source)
              VALUES (${email}, 'inactive', ${locale}, 'magic_link')
              ON CONFLICT (email) DO NOTHING
              RETURNING email, name, locale, status, source
            `
            return rows[0] ?? null
          },

          recordAttempt: async (attempt) => {
            await tx`
              INSERT INTO marketing.magic_link_requests (email, ip, user_agent, outcome)
              VALUES (${attempt.email}, ${attempt.ip}, ${attempt.userAgent}, ${attempt.outcome})
            `
          },
        }
          return [await fn(api)] as [T]
        })
      return (result as unknown as [T])[0]!
    },

    recordEmailLog: async (email, resendId) => {
      await db`
        INSERT INTO marketing.email_log (email, type, resend_id)
        VALUES (${email}, 'magic_link', ${resendId})
      `
    },
  }

  return store
}

const store = createPostgresMagicLinkStore(sql)

export const POST = createMagicLinkHandler({
  store,
  sendEmail: sendMagicLinkWithResend,
  log: (entry) => {
    const line = JSON.stringify(entry)
    if (entry.outcome === 'magic_link_skip_db_error') console.error(line)
    else console.log(line)
  },
})
