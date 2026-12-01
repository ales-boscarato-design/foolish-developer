/**
 * Test della rotta magic link.
 *
 * Perche' esiste: l'endpoint e' pubblico e, senza tetti, un client automatico
 * puo' usarlo per mandare posta a indirizzi di sconosciuti e bruciare la quota
 * Resend giornaliera (misurato: 373 magic link su 400 email in 8 giorni, 288
 * indirizzi, 3 reclami spam). Qui si prova che cosa la rotta decide, con un
 * archivio in memoria che espone le stesse primitive del vero store SQL: le
 * soglie e l'ordine dei controlli stanno nella rotta, quindi sono queste che i
 * test misurano. La forma delle query SQL non e' coperta da qui (nessun
 * database nei test dello storefront): la verifica sono `tsc`, la build e la
 * review della PR.
 *
 * La rotta usa impostazioni lette all'import (`DATABASE_URL` per il client
 * postgres, `MAGIC_LINK_SECRET` per firmare il token), quindi vanno impostate
 * prima dell'import.
 */

import assert from 'node:assert/strict'
import test from 'node:test'

import { NextRequest } from 'next/server'

process.env.DATABASE_URL = 'postgres://test:test@127.0.0.1:5432/test'
process.env.STOREFRONT_URL = 'https://shop.test'
process.env.MAGIC_LINK_SECRET = 'test-magic-link-secret-non-usare-in-produzione'
process.env.SESSION_SECRET = 'test-session-secret-non-usare-in-produzione'

import { verifyMagicToken } from '@/lib/account-auth'
import {
  createMagicLinkHandler,
  readMagicLinkLimits,
  resolveClientIp,
  sendMagicLinkWithResend,
  type MagicLinkLimits,
  type MagicLinkLogEntry,
  type MagicLinkOutcome,
  type MagicLinkStore,
  type MagicLinkSubscriberRow,
  type MagicLinkTx,
  type MagicLinkSender,
} from './route'

const BASE_TIME = Date.parse('2026-12-01T10:00:00.000Z')
const UA = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) Chrome/139.0.0.0 Safari/537.36'

interface FakeAttempt {
  email: string
  ip: string | null
  userAgent: string | null
  outcome: MagicLinkOutcome
  at: number
}

/**
 * Archivio in memoria con le stesse primitive dello store PostgreSQL: stesse
 * finestre (10 minuti, un'ora, un giorno) e stessi outcomi contati come invii.
 */
class FakeStore implements MagicLinkStore {
  subscribers = new Map<string, MagicLinkSubscriberRow>()
  attempts: FakeAttempt[] = []
  emailLog: { email: string; resendId: string | null }[] = []
  clock = BASE_TIME
  failSchema = false
  failTransaction = false
  failEmailLog = false

  async ensureSchema(): Promise<void> {
    if (this.failSchema) throw new Error('db_unavailable')
  }

  async transaction<T>(fn: (tx: MagicLinkTx) => Promise<T>): Promise<T> {
    if (this.failTransaction) throw new Error('db_unavailable')
    return fn(this.tx())
  }

  async recordEmailLog(email: string, resendId: string | null): Promise<void> {
    if (this.failEmailLog) throw new Error('email_log_unavailable')
    this.emailLog.push({ email, resendId })
  }

  seed(row: Partial<MagicLinkSubscriberRow> & { email: string }): void {
    this.subscribers.set(row.email, {
      email: row.email,
      name: row.name ?? null,
      locale: row.locale ?? 'it',
      status: row.status ?? 'active',
      source: row.source ?? 'purchase',
    })
  }

  private tx(): MagicLinkTx {
    const store = this
    const inside = (windowMs: number, at: number) => at > store.clock - windowMs
    const counted = (attempt: FakeAttempt) =>
      attempt.outcome === 'sent' || attempt.outcome === 'pending_created'

    return {
      lock: async () => {},
      countEmailSends: async (email, windowMinutes) =>
        store.attempts.filter(
          (a) => a.email === email && counted(a) && inside(windowMinutes * 60_000, a.at),
        ).length,
      countIpRequests: async (ip) => {
        const rows = store.attempts.filter((a) => a.ip === ip && inside(86_400_000, a.at))
        return {
          hour: rows.filter((a) => inside(3_600_000, a.at)).length,
          day: rows.length,
        }
      },
      countGlobalSends: async () => {
        const rows = store.attempts.filter((a) => counted(a) && inside(86_400_000, a.at))
        return {
          hour: rows.filter((a) => inside(3_600_000, a.at)).length,
          day: rows.length,
        }
      },
      getSubscriber: async (email) => store.subscribers.get(email) ?? null,
      createInactiveSubscriber: async (email, locale) => {
        if (store.subscribers.has(email)) return null
        const row: MagicLinkSubscriberRow = {
          email,
          name: null,
          locale,
          status: 'inactive',
          source: 'magic_link',
        }
        store.subscribers.set(email, row)
        return row
      },
      recordAttempt: async (attempt) => {
        store.attempts.push({ ...attempt, at: store.clock })
      },
    }
  }
}

interface Harness {
  handler: (req: NextRequest) => Promise<Response>
  store: FakeStore
  emails: { to: string; subject: string; html: string }[]
  logs: MagicLinkLogEntry[]
}

function harness(options?: {
  store?: FakeStore
  limits?: MagicLinkLimits
  sendEmail?: MagicLinkSender
}): Harness {
  const store = options?.store ?? new FakeStore()
  const emails: { to: string; subject: string; html: string }[] = []
  const logs: MagicLinkLogEntry[] = []
  const sendEmail: MagicLinkSender =
    options?.sendEmail ??
    (async (input) => {
      emails.push(input)
      return { id: `re_${emails.length}` }
    })

  const handler = createMagicLinkHandler({
    store,
    sendEmail,
    log: (entry) => logs.push(entry),
    limits: options?.limits ?? { maxPerHour: 30, maxPerDay: 60 },
  })

  return { handler, store, emails, logs }
}

function request(
  body: unknown,
  headers: Record<string, string> = {},
): NextRequest {
  return new NextRequest('https://shop.test/api/account/magic-link', {
    method: 'POST',
    headers: {
      'content-type': 'application/json',
      'cf-connecting-ip': '203.0.113.10',
      'user-agent': UA,
      ...headers,
    },
    body: typeof body === 'string' ? body : JSON.stringify(body),
  })
}

function tokenFrom(html: string): string {
  const match = html.match(/[?&]token=([A-Za-z0-9._-]+)/)
  assert.ok(match, 'il corpo della email deve contenere il link con il token')
  return decodeURIComponent(match[1]!)
}

// ─── Consenso: nessun iscritto attivo creato da un indirizzo sconosciuto ────

test('indirizzo nuovo: 200 { ok: true }, un solo invio, record inactive e non active', async () => {
  const { handler, store, emails, logs } = harness()

  const res = await handler(request({ email: '  Nuovo.Cliente@Example.com ' }))
  assert.equal(res.status, 200)
  assert.deepEqual(await res.json(), { ok: true })

  assert.equal(emails.length, 1)
  assert.equal(emails[0]!.to, 'nuovo.cliente@example.com')
  assert.match(
    emails[0]!.html,
    /https:\/\/shop\.test\/account\/auth\?token=/,
    'la email deve contenere il link di accesso sul dominio dello storefront',
  )

  const row = store.subscribers.get('nuovo.cliente@example.com')
  assert.ok(row, 'un indirizzo sconosciuto deve lasciare una traccia, non essere ignorato')
  assert.equal(row.status, 'inactive', 'non si crea un iscritto attivo per chi non ha confermato')
  assert.equal(row.source, 'magic_link')
  assert.notEqual(
    [...store.subscribers.values()].some((s) => s.status === 'active'),
    true,
    'nessun iscritto deve risultare active dopo una semplice richiesta di link',
  )
  assert.equal(store.emailLog.length, 1)
  assert.equal(store.emailLog[0]!.email, 'nuovo.cliente@example.com')
  assert.equal(logs.at(-1)?.outcome, 'pending_created')
})

test('il token inviato è un magic token valido per quell indirizzo', async () => {
  const { handler, emails } = harness()
  await handler(request({ email: 'cliente@example.com' }))

  const payload = await verifyMagicToken(tokenFrom(emails[0]!.html))
  assert.deepEqual(payload, { email: 'cliente@example.com' })
})

test('indirizzo iscritto active: un invio, stato invariato', async () => {
  const store = new FakeStore()
  store.seed({ email: 'anna@example.com', name: 'Anna', locale: 'it', status: 'active' })
  const { handler, emails, logs } = harness({ store })

  const res = await handler(request({ email: 'anna@example.com' }))
  assert.equal(res.status, 200)
  assert.deepEqual(await res.json(), { ok: true })
  assert.equal(emails.length, 1)
  assert.match(emails[0]!.html, /Ciao Anna,/)

  const row = store.subscribers.get('anna@example.com')!
  assert.equal(row.status, 'active')
  assert.equal(row.name, 'Anna')
  assert.equal(logs.at(-1)?.outcome, 'sent')
})

test('indirizzo unsubscribed: un invio, lo stato resta unsubscribed', async () => {
  const store = new FakeStore()
  store.seed({ email: 'uscito@example.com', status: 'unsubscribed', source: 'purchase' })
  const { handler, emails } = harness({ store })

  await handler(request({ email: 'uscito@example.com' }))

  assert.equal(emails.length, 1)
  const row = store.subscribers.get('uscito@example.com')!
  assert.equal(row.status, 'unsubscribed', 'la richiesta di un link non riattiva chi si e iscritto via')
  assert.equal(row.source, 'purchase')
})

// ─── Tetti ─────────────────────────────────────────────────────────────────

test('due POST ravvicinate stesso indirizzo: una sola email, risposta identica', async () => {
  const { handler, emails, logs } = harness()

  const first = await handler(request({ email: 'doppio@example.com' }))
  const second = await handler(request({ email: 'doppio@example.com' }))

  assert.equal(first.status, 200)
  assert.equal(second.status, 200)
  assert.deepEqual(await first.json(), await second.json())
  assert.equal(emails.length, 1)
  assert.deepEqual(
    logs.map((l) => l.outcome),
    ['pending_created', 'rate_limited_email'],
  )
})

test('dopo dieci minuti lo stesso indirizzo può richiedere un nuovo link', async () => {
  const { handler, store, emails } = harness()

  await handler(request({ email: 'attesa@example.com' }))
  store.clock += 10 * 60_000 + 1
  await handler(request({ email: 'attesa@example.com' }))

  assert.equal(emails.length, 2)
})

test('sesta richiesta nella stessa ora dallo stesso IP: nessun invio', async () => {
  const { handler, store, emails, logs } = harness()

  for (let i = 0; i < 5; i += 1) {
    const res = await handler(request({ email: `ip-${i}@example.com` }))
    assert.equal(res.status, 200)
    assert.deepEqual(await res.json(), { ok: true })
  }
  assert.equal(emails.length, 5)

  const blocked = await handler(request({ email: 'ip-6@example.com' }))
  assert.equal(blocked.status, 200)
  assert.deepEqual(await blocked.json(), { ok: true })
  assert.equal(emails.length, 5, 'la sesta richiesta dallo stesso IP non deve produrre email')
  assert.equal(logs.at(-1)?.outcome, 'rate_limited_ip')
  assert.equal(store.attempts.filter((a) => a.outcome === 'rate_limited_ip').length, 1)
})

test('trenta invii in un’ora più uno: il tetto globale blocca senza inviare', async () => {
  const { handler, emails, logs } = harness({
    limits: { maxPerHour: 30, maxPerDay: 60 },
  })

  for (let i = 0; i < 30; i += 1) {
    await handler(
      request({ email: `globale-${i}@example.com` }, { 'cf-connecting-ip': `198.51.100.${i}` }),
    )
  }
  assert.equal(emails.length, 30)

  const extra = await handler(
    request({ email: 'globale-extra@example.com' }, { 'cf-connecting-ip': '198.51.100.240' }),
  )
  assert.deepEqual(await extra.json(), { ok: true })
  assert.equal(emails.length, 30, 'oltre il tetto globale non deve partire nessuna email')
  assert.equal(logs.at(-1)?.outcome, 'rate_limited_global')
})

test('il tetto globale si legge da MAGIC_LINK_MAX_PER_HOUR e non si arrende a valori invalidi', () => {
  assert.deepEqual(
    readMagicLinkLimits({ MAGIC_LINK_MAX_PER_HOUR: '7', MAGIC_LINK_MAX_PER_DAY: '9' }),
    { maxPerHour: 7, maxPerDay: 9 },
  )
  assert.deepEqual(readMagicLinkLimits({}), { maxPerHour: 30, maxPerDay: 60 })
  assert.deepEqual(
    readMagicLinkLimits({ MAGIC_LINK_MAX_PER_HOUR: 'abc', MAGIC_LINK_MAX_PER_DAY: '0' }),
    { maxPerHour: 30, maxPerDay: 60 },
  )
})

test('il tetto configurato da ambiente governa la rotta', async () => {
  const { handler, emails, logs } = harness({ limits: { maxPerHour: 1, maxPerDay: 60 } })

  await handler(request({ email: 'primo@example.com' }, { 'cf-connecting-ip': '192.0.2.1' }))
  await handler(request({ email: 'secondo@example.com' }, { 'cf-connecting-ip': '192.0.2.2' }))

  assert.equal(emails.length, 1)
  assert.equal(logs.at(-1)?.outcome, 'rate_limited_global')
})

// ─── Log e individuazione dell'IP ──────────────────────────────────────────

test('il log di ogni richiesta contiene ip e user-agent', async () => {
  const { handler, logs } = harness()

  await handler(request({ email: 'log@example.com' }))

  assert.equal(logs.length, 1)
  assert.equal(logs[0]!.event, 'magic_link')
  assert.equal(logs[0]!.ip, '203.0.113.10')
  assert.equal(logs[0]!.userAgent, UA)
  assert.equal(logs[0]!.email, 'log@example.com')
})

test('cf-connecting-ip vince su x-forwarded-for; senza cf si usa il primo valore', async () => {
  const withBoth = new NextRequest('https://shop.test/api/account/magic-link', {
    method: 'POST',
    headers: {
      'cf-connecting-ip': '203.0.113.99',
      'x-forwarded-for': '10.0.0.1, 10.0.0.2',
    },
    body: '{}',
  })
  assert.equal(resolveClientIp(withBoth), '203.0.113.99')

  const onlyForwarded = new NextRequest('https://shop.test/api/account/magic-link', {
    method: 'POST',
    headers: { 'x-forwarded-for': ' 198.51.100.7 , 10.0.0.2' },
    body: '{}',
  })
  assert.equal(resolveClientIp(onlyForwarded), '198.51.100.7')

  const none = new NextRequest('https://shop.test/api/account/magic-link', {
    method: 'POST',
    headers: {},
    body: '{}',
  })
  assert.equal(resolveClientIp(none), null)
})

test('senza IP la richiesta passa ma il log lo dichiara', async () => {
  const { handler, emails, logs } = harness()

  const res = await handler(
    new NextRequest('https://shop.test/api/account/magic-link', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ email: 'senza-ip@example.com' }),
    }),
  )

  assert.equal(res.status, 200)
  assert.equal(emails.length, 1)
  assert.equal(logs[0]!.ip, null)
})

// ─── Guasti ────────────────────────────────────────────────────────────────

test('database giù: nessun invio, 200 { ok: true }, log magic_link_skip_db_error', async () => {
  const store = new FakeStore()
  store.failTransaction = true
  const { handler, emails, logs } = harness({ store })

  const res = await handler(request({ email: 'guasto@example.com' }))
  assert.equal(res.status, 200)
  assert.deepEqual(await res.json(), { ok: true })
  assert.equal(emails.length, 0)
  assert.equal(logs.at(-1)?.outcome, 'magic_link_skip_db_error')
  assert.equal(logs.at(-1)?.ip, '203.0.113.10')
})

test('creazione dello schema fallita: stessa risposta silenziosa, nessun invio', async () => {
  const store = new FakeStore()
  store.failSchema = true
  const { handler, emails, logs } = harness({ store })

  const res = await handler(request({ email: 'schema@example.com' }))
  assert.deepEqual(await res.json(), { ok: true })
  assert.equal(emails.length, 0)
  assert.equal(logs.at(-1)?.outcome, 'magic_link_skip_db_error')
})

test('invio fallito: 200 { ok: true } e log send_failed', async () => {
  const { handler, store, logs } = harness({
    sendEmail: async () => {
      throw new Error('resend_http_503')
    },
  })

  const res = await handler(request({ email: 'resend-giu@example.com' }))
  assert.deepEqual(await res.json(), { ok: true })
  assert.equal(logs.at(-1)?.outcome, 'send_failed')
  assert.equal(store.emailLog.length, 0)
})

test('email non valida o corpo illeggibile: 400', async () => {
  const { handler, emails } = harness()

  const invalidEmail = await handler(request({ email: 'non-una-email' }))
  assert.equal(invalidEmail.status, 400)

  const invalidBody = await handler(request('{non-json'))
  assert.equal(invalidBody.status, 400)

  assert.equal(emails.length, 0)
})

// ─── Invio vero verso Resend ───────────────────────────────────────────────

test('sendMagicLinkWithResend chiama l’API Resend e restituisce l’id', async () => {
  const calls: { url: string; init: RequestInit }[] = []
  const realFetch = globalThis.fetch
  const previousKey = process.env.RESEND_API_KEY
  process.env.RESEND_API_KEY = 'test-resend-key'
  globalThis.fetch = (async (url: string | URL | Request, init?: RequestInit) => {
    calls.push({ url: String(url), init: init ?? {} })
    return new Response(JSON.stringify({ id: 're_123' }), {
      status: 200,
      headers: { 'content-type': 'application/json' },
    })
  }) as typeof fetch

  try {
    const result = await sendMagicLinkWithResend({
      to: 'cliente@example.com',
      subject: 'Accedi',
      html: '<p>link</p>',
    })
    assert.deepEqual(result, { id: 're_123' })
    assert.equal(calls.length, 1)
    assert.equal(calls[0]!.url, 'https://api.resend.com/emails')
    const body = JSON.parse(String(calls[0]!.init.body)) as Record<string, unknown>
    assert.equal(body.to, 'cliente@example.com')
    assert.equal(body.subject, 'Accedi')
    assert.equal(body.html, '<p>link</p>')
    const headers = calls[0]!.init.headers as Record<string, string>
    assert.equal(headers.Authorization, 'Bearer test-resend-key')
  } finally {
    globalThis.fetch = realFetch
    if (previousKey === undefined) delete process.env.RESEND_API_KEY
    else process.env.RESEND_API_KEY = previousKey
  }
})

test('senza RESEND_API_KEY non si chiama nessuna API', async () => {
  const previousKey = process.env.RESEND_API_KEY
  delete process.env.RESEND_API_KEY
  let called = false
  const realFetch = globalThis.fetch
  globalThis.fetch = (async () => {
    called = true
    return new Response('{}', { status: 200 })
  }) as typeof fetch

  try {
    const result = await sendMagicLinkWithResend({ to: 'x@example.com', subject: 's', html: 'h' })
    assert.equal(result, null)
    assert.equal(called, false)
  } finally {
    globalThis.fetch = realFetch
    if (previousKey !== undefined) process.env.RESEND_API_KEY = previousKey
  }
})
