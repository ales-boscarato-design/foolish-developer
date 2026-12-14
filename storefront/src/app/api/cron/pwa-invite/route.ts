import { NextRequest, NextResponse } from 'next/server'

export const dynamic = 'force-dynamic'

/**
 * Campagna PWA invite ritirata il 14/12/2026 insieme all'area personale e al
 * magic link. Il servizio cron Railway resta configurato su questo endpoint:
 * risponde 200 senza inviare nulla, così non genera errori finché non viene
 * spento.
 */
export async function GET(req: NextRequest) {
  const auth = req.headers.get('authorization')
  if (auth !== `Bearer ${process.env.CRON_SECRET}`) {
    return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })
  }
  return NextResponse.json({ ok: true, retired: true, sent: 0 })
}
