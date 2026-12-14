import { NextRequest, NextResponse } from 'next/server'
import { verifyMagicToken, createSessionToken, SESSION_COOKIE } from '@/lib/account-auth'
import sql from '@/lib/db'

export async function GET(req: NextRequest) {
  const base = process.env.STOREFRONT_URL ?? `https://${req.headers.get('x-forwarded-host') ?? req.headers.get('host') ?? 'localhost'}`
  const token = req.nextUrl.searchParams.get('token')
  if (!token) return NextResponse.redirect(`${base}/account/login?error=missing`)

  const payload = await verifyMagicToken(token)
  if (!payload) return NextResponse.redirect(`${base}/account/login?error=expired`)

  // Usare il link e' l'unica prova che chi ha digitato l'indirizzo ne ha il
  // controllo: e' qui, e solo qui, che un record nato `inactive` dalla rotta
  // magic-link (`source = 'magic_link'`) diventa un iscritto `active`. Chi si era
  // disiscritto resta `unsubscribed`: la condizione sullo stato lo esclude.
  try {
    await sql`
      UPDATE marketing.subscribers
      SET status = 'active', updated_at = NOW()
      WHERE email = ${payload.email}
        AND status = 'inactive'
        AND source = 'magic_link'
    `
  } catch (err) {
    // L'accesso non dipende dall'iscrizione marketing: si prosegue comunque.
    console.error(JSON.stringify({
      event: 'magic_link',
      outcome: 'activate_failed',
      detail: err instanceof Error ? err.message : 'unknown',
    }))
  }

  const sessionToken = await createSessionToken(payload.email)
  const res = NextResponse.redirect(`${base}/account`)
  res.cookies.set(SESSION_COOKIE.name, sessionToken, SESSION_COOKIE.options)
  return res
}
