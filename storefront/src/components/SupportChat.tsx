'use client'

/**
 * Il widget flottante della chat di assistenza.
 *
 * Parla SOLO con `/api/chat`: non importa `shipping.ts`, `support-kb.ts` o
 * `node:crypto`, quindi il bundle del browser non contiene ne' il catalogo ne'
 * il segreto. Le stringhe vengono tutte da `chatStringsFor(locale)`: nessuna
 * chiave next-intl nuova, nessuna modifica a `messages/`.
 *
 * La conversazione vive in stato React e non viene persistita; in
 * `sessionStorage` resta solo l'id di sessione, per non aprire un caso nuovo a
 * ogni ricarica della pagina.
 */

import { useEffect, useRef, useState, type FormEvent } from 'react'
import { chatStringsFor, SUPPORT_TELEGRAM } from '@/lib/chat-i18n'

const SESSION_STORAGE_KEY = 'foolish_chat_session'
const MAX_TURNS = 8
// Stessa regola di `normalizeContactEmail` in chat-policy.ts. Non si importa da
// li': quel modulo importa `node:crypto` e non deve finire nel bundle browser.
const MAX_EMAIL_CHARS = 254

interface UiMessage {
  role: 'customer' | 'assistant'
  text: string
}

interface ChatEvent {
  type?: unknown
  text?: unknown
  reason?: unknown
  intent?: unknown
  delivered?: unknown
  mailto?: unknown
  mailtoTruncated?: unknown
}

interface PendingEscalation {
  message: string
  history: UiMessage[]
  intent: string
  text: string
}

function validContactEmail(value: string): string | null {
  const email = value.trim()
  if (email.length === 0 || email.length > MAX_EMAIL_CHARS) return null
  if (/\s/.test(email) || /[\u0000-\u001f\u007f-\u009f]/.test(email)) return null
  if (/[,;<>]/.test(email)) return null
  const parts = email.split('@')
  if (parts.length !== 2) return null
  const [local, domain] = parts
  if (local === '' || domain === '' || !domain.includes('.')) return null
  return email
}

function newSessionId(): string {
  if (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function') {
    return crypto.randomUUID()
  }
  const random = Math.random().toString(36).slice(2, 12)
  return `chat-${Date.now().toString(36)}-${random}`
}

function readSessionId(): string {
  if (typeof window === 'undefined') return ''
  try {
    const existing = window.sessionStorage.getItem(SESSION_STORAGE_KEY)
    if (existing && /^[A-Za-z0-9-]{8,64}$/.test(existing)) return existing
    const created = newSessionId()
    window.sessionStorage.setItem(SESSION_STORAGE_KEY, created)
    return created
  } catch {
    return newSessionId()
  }
}

function persistSessionId(sessionId: string): void {
  try {
    window.sessionStorage.setItem(SESSION_STORAGE_KEY, sessionId)
  } catch {
    // Storage negato (navigazione privata): la sessione resta in memoria.
  }
}

async function readSse(response: Response, onEvent: (event: ChatEvent) => void): Promise<void> {
  const reader = response.body?.getReader()
  if (!reader) throw new Error('missing response body')
  const decoder = new TextDecoder()
  let buffer = ''

  const consumeBlock = (block: string) => {
    for (const line of block.split('\n')) {
      const trimmed = line.trim()
      if (!trimmed.startsWith('data:')) continue
      const data = trimmed.slice(5).trim()
      if (data === '' || data === '[DONE]') continue
      try {
        onEvent(JSON.parse(data) as ChatEvent)
      } catch {
        // Un evento malformato non deve rompere la lettura degli altri.
      }
    }
  }

  while (true) {
    const { done, value } = await reader.read()
    if (done) break
    buffer += decoder.decode(value, { stream: true })
    let separator = buffer.indexOf('\n\n')
    while (separator >= 0) {
      consumeBlock(buffer.slice(0, separator))
      buffer = buffer.slice(separator + 2)
      separator = buffer.indexOf('\n\n')
    }
  }
  buffer += decoder.decode()
  if (buffer.trim() !== '') consumeBlock(buffer)
}

export function SupportChat({ locale, enabled = true }: { locale: string; enabled?: boolean }) {
  const strings = chatStringsFor(locale)
  const [open, setOpen] = useState(false)
  const [messages, setMessages] = useState<UiMessage[]>([])
  const [input, setInput] = useState('')
  const [busy, setBusy] = useState(false)
  const [sessionId, setSessionId] = useState<string>(readSessionId)
  const [pending, setPending] = useState<PendingEscalation | null>(null)
  const [email, setEmail] = useState('')
  const [emailError, setEmailError] = useState<string | null>(null)
  const [mailto, setMailto] = useState<string | null>(null)
  const [mailtoTruncated, setMailtoTruncated] = useState(false)
  const inputRef = useRef<HTMLTextAreaElement | null>(null)

  useEffect(() => {
    if (!open) return
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') setOpen(false)
    }
    window.addEventListener('keydown', onKeyDown)
    return () => window.removeEventListener('keydown', onKeyDown)
  }, [open])

  useEffect(() => {
    if (open) inputRef.current?.focus()
  }, [open])

  // Il limite e' `history.length + 1 > MAX_TURNS`: con 8 messaggi in stato il
  // prossimo invio sarebbe il nono turno. Si deriva nel render, non in un
  // effetto (la regola react-hooks/set-state-in-effect farebbe fallire la CI).
  const atTurnLimit = messages.length >= MAX_TURNS

  const appendMessage = (message: UiMessage) => {
    setMessages((previous) => [...previous, message].slice(-MAX_TURNS))
  }

  const resetConversation = () => {
    setMessages([])
    setInput('')
    setPending(null)
    setEmail('')
    setEmailError(null)
    setMailto(null)
    setMailtoTruncated(false)
    const created = newSessionId()
    setSessionId(created)
    persistSessionId(created)
    inputRef.current?.focus()
  }

  const handleChatEvent = (
    chatEvent: ChatEvent,
    assistantText: { value: string },
    finishAssistant: (text: string) => void,
  ) => {
    if (chatEvent.type === 'delta' && typeof chatEvent.text === 'string') {
      assistantText.value += chatEvent.text
      return
    }
    if (chatEvent.type === 'escalation' && typeof chatEvent.text === 'string') {
      finishAssistant(chatEvent.text)
      if (typeof chatEvent.mailto === 'string') {
        setMailto(chatEvent.mailto)
        setMailtoTruncated(chatEvent.mailtoTruncated === true)
      } else {
        setMailto(null)
        setMailtoTruncated(false)
      }
      setPending(null)
      return
    }
    if (chatEvent.type === 'limit') {
      const fallback = chatEvent.reason === 'message_too_long'
        ? strings.tooLong
        : chatEvent.reason === 'too_many_turns'
          ? strings.turnsExceeded
          : strings.rateLimited
      finishAssistant(typeof chatEvent.text === 'string' ? chatEvent.text : fallback)
    }
  }

  const send = async (event: FormEvent) => {
    event.preventDefault()
    const message = input.trim()
    if (message === '' || busy || atTurnLimit || pending !== null) return

    // La history va presa PRIMA di appendere il messaggio: al secondo invio il
    // turno del cliente non deve comparire due volte.
    const history = messages.slice(-MAX_TURNS)
    setInput('')
    setBusy(true)
    setPending(null)
    setEmail('')
    setEmailError(null)
    setMailto(null)
    setMailtoTruncated(false)
    appendMessage({ role: 'customer', text: message })

    const assistantText = { value: '' }
    const finishAssistant = (text: string) => {
      if (text.trim() !== '') appendMessage({ role: 'assistant', text })
    }

    try {
      const response = await fetch('/api/chat', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({
          session_id: sessionId || readSessionId(),
          locale,
          history,
          message,
        }),
      })
      if (!response.ok) {
        finishAssistant(strings.unavailable)
        return
      }
      let pendingText = ''
      let pendingIntent = 'other'
      await readSse(response, (chatEvent) => {
        if (chatEvent.type === 'needs_contact') {
          pendingText = typeof chatEvent.text === 'string' ? chatEvent.text : strings.needsContact
          pendingIntent = typeof chatEvent.intent === 'string' ? chatEvent.intent : 'other'
          return
        }
        handleChatEvent(chatEvent, assistantText, finishAssistant)
      })
      if (pendingText !== '') {
        setPending({ message, history, intent: pendingIntent, text: pendingText })
      }
      finishAssistant(assistantText.value)
    } catch {
      finishAssistant(strings.unavailable)
    } finally {
      setBusy(false)
    }
  }

  const submitEmail = async (event: FormEvent) => {
    event.preventDefault()
    if (pending === null || busy) return

    const normalized = validContactEmail(email)
    if (normalized === null) {
      setEmailError(strings.emailInvalid)
      return
    }

    setBusy(true)
    setEmailError(null)
    const assistantText = { value: '' }
    const finishAssistant = (text: string) => {
      if (text.trim() !== '') appendMessage({ role: 'assistant', text })
    }

    try {
      const response = await fetch('/api/chat', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({
          session_id: sessionId || readSessionId(),
          locale,
          history: pending.history,
          message: pending.message,
          contact: { email: normalized },
          escalate: true,
        }),
      })
      if (!response.ok) {
        finishAssistant(strings.unavailable)
        setPending(null)
        return
      }
      let needsContactText = ''
      let needsContactIntent = 'other'
      await readSse(response, (chatEvent) => {
        if (chatEvent.type === 'needs_contact') {
          needsContactText = typeof chatEvent.text === 'string' ? chatEvent.text : strings.needsContact
          needsContactIntent = typeof chatEvent.intent === 'string' ? chatEvent.intent : 'other'
          return
        }
        handleChatEvent(chatEvent, assistantText, finishAssistant)
      })
      if (needsContactText !== '') {
        setPending((previous) => previous === null ? previous : {
          ...previous,
          intent: needsContactIntent,
          text: needsContactText,
        })
      } else {
        setPending(null)
        setEmail('')
      }
      finishAssistant(assistantText.value)
    } catch {
      finishAssistant(strings.unavailable)
      setPending(null)
    } finally {
      setBusy(false)
    }
  }

  // Senza chiave del provider la rotta risponde 503: meglio nessuna chat che una
  // chat che apre e dice «non disponibile». Il layout decide, lato server.
  if (!enabled) return null

  return (
    <div
      style={{
        position: 'fixed',
        right: '1rem',
        bottom: '1rem',
        zIndex: 70,
        display: 'flex',
        flexDirection: 'column',
        alignItems: 'flex-end',
        gap: '0.75rem',
      }}
    >
      {open && (
        <section
          role="dialog"
          aria-modal="true"
          aria-label={strings.title}
          style={{
            width: 'min(22rem, calc(100vw - 2rem))',
            maxHeight: 'min(34rem, calc(100vh - 6rem))',
            display: 'flex',
            flexDirection: 'column',
            backgroundColor: 'var(--card)',
            color: 'var(--foreground)',
            border: '1px solid var(--border)',
            borderRadius: '0.9rem',
            boxShadow: '0 18px 50px rgba(0,0,0,0.28)',
            overflow: 'hidden',
          }}
        >
          <header
            style={{
              display: 'flex',
              alignItems: 'center',
              justifyContent: 'space-between',
              gap: '0.5rem',
              padding: '0.75rem 0.9rem',
              borderBottom: '1px solid var(--border)',
            }}
          >
            <div>
              <p style={{ margin: 0, fontWeight: 700 }}>{strings.title}</p>
              <p style={{ margin: 0, fontSize: '0.72rem', color: 'var(--muted-fg)' }}>
                {strings.identity}
              </p>
            </div>
            <button
              type="button"
              onClick={() => setOpen(false)}
              aria-label={strings.close}
              style={{
                border: '1px solid var(--border)',
                background: 'transparent',
                color: 'var(--foreground)',
                borderRadius: '0.45rem',
                padding: '0.2rem 0.45rem',
                cursor: 'pointer',
              }}
            >
              ×
            </button>
          </header>

          <div style={{ padding: '0.75rem 0.9rem 0', fontSize: '0.82rem', color: 'var(--muted-fg)' }}>
            {strings.intro}
          </div>

          <div
            aria-live="polite"
            style={{
              flex: 1,
              overflowY: 'auto',
              padding: '0.75rem 0.9rem',
              display: 'flex',
              flexDirection: 'column',
              gap: '0.5rem',
              minHeight: '8rem',
            }}
          >
            {messages.map((message, index) => (
              <p
                key={`${index}-${message.role}`}
                style={{
                  alignSelf: message.role === 'customer' ? 'flex-end' : 'flex-start',
                  margin: 0,
                  maxWidth: '90%',
                  whiteSpace: 'pre-wrap',
                  fontSize: '0.85rem',
                  lineHeight: 1.45,
                  padding: '0.5rem 0.65rem',
                  borderRadius: '0.65rem',
                  backgroundColor: message.role === 'customer' ? 'var(--accent)' : 'var(--muted)',
                  color: message.role === 'customer' ? '#fff' : 'var(--foreground)',
                }}
              >
                {message.text}
              </p>
            ))}
            {busy && (
              <p style={{ margin: 0, fontSize: '0.8rem', color: 'var(--muted-fg)' }}>
                {strings.typing}
              </p>
            )}
            {atTurnLimit && (
              <p role="status" style={{ margin: 0, fontSize: '0.8rem', color: 'var(--muted-fg)' }}>
                {strings.turnsExceeded}
              </p>
            )}
            {mailto !== null && (
              <div
                style={{
                  margin: 0,
                  fontSize: '0.78rem',
                  lineHeight: 1.45,
                  display: 'flex',
                  flexDirection: 'column',
                  gap: '0.25rem',
                }}
              >
                <span style={{ display: 'flex', gap: '0.75rem', flexWrap: 'wrap' }}>
                  <a href={mailto} style={{ textDecoration: 'underline' }}>
                    {strings.mailtoLabel}
                  </a>
                  <a
                    href={SUPPORT_TELEGRAM}
                    target="_blank"
                    rel="noreferrer"
                    style={{ textDecoration: 'underline' }}
                  >
                    {strings.telegramLink}
                  </a>
                </span>
                {mailtoTruncated && (
                  <span style={{ color: 'var(--muted-fg)' }}>{strings.mailtoTruncated}</span>
                )}
              </div>
            )}
          </div>

          {pending !== null && (
            <form
              onSubmit={submitEmail}
              style={{
                padding: '0.75rem 0.9rem',
                borderTop: '1px solid var(--border)',
                display: 'flex',
                flexDirection: 'column',
                gap: '0.4rem',
              }}
            >
              <p role="status" style={{ margin: 0, fontSize: '0.8rem', lineHeight: 1.45 }}>
                {pending.text}
              </p>
              <label htmlFor="chat-contact-email" style={{ fontSize: '0.8rem', fontWeight: 600 }}>
                {strings.emailLabel}
              </label>
              <input
                id="chat-contact-email"
                type="email"
                value={email}
                onChange={(event) => {
                  setEmail(event.target.value)
                  setEmailError(null)
                }}
                disabled={busy}
                autoComplete="email"
                style={{
                  fontSize: '0.85rem',
                  padding: '0.45rem 0.55rem',
                  borderRadius: '0.5rem',
                  border: '1px solid var(--border)',
                  backgroundColor: 'var(--background)',
                  color: 'var(--foreground)',
                }}
              />
              {emailError !== null && (
                <p role="alert" style={{ margin: 0, fontSize: '0.78rem', color: '#b00020' }}>
                  {emailError}
                </p>
              )}
              <button
                type="submit"
                disabled={busy}
                style={{
                  alignSelf: 'flex-start',
                  padding: '0.45rem 0.7rem',
                  borderRadius: '0.5rem',
                  border: '1px solid var(--border)',
                  backgroundColor: 'var(--accent)',
                  color: '#fff',
                  cursor: busy ? 'not-allowed' : 'pointer',
                }}
              >
                {strings.emailSubmit}
              </button>
              <a href={`/${locale}/privacy`} style={{ fontSize: '0.7rem', textDecoration: 'underline' }}>
                {strings.privacyLink}
              </a>
            </form>
          )}

          <form onSubmit={send} style={{ padding: '0.75rem 0.9rem', borderTop: '1px solid var(--border)' }}>
            <div style={{ display: 'flex', gap: '0.4rem' }}>
              <textarea
                ref={inputRef}
                value={input}
                onChange={(event) => setInput(event.target.value)}
                placeholder={strings.placeholder}
                rows={2}
                disabled={busy || atTurnLimit || pending !== null}
                style={{
                  flex: 1,
                  resize: 'vertical',
                  fontSize: '0.85rem',
                  padding: '0.45rem 0.55rem',
                  borderRadius: '0.5rem',
                  border: '1px solid var(--border)',
                  backgroundColor: 'var(--background)',
                  color: 'var(--foreground)',
                }}
              />
              <button
                type="submit"
                disabled={busy || atTurnLimit || pending !== null || input.trim() === ''}
                style={{
                  alignSelf: 'flex-end',
                  padding: '0.45rem 0.7rem',
                  borderRadius: '0.5rem',
                  border: '1px solid var(--border)',
                  backgroundColor: 'var(--accent)',
                  color: '#fff',
                  cursor: busy || atTurnLimit || pending !== null ? 'not-allowed' : 'pointer',
                }}
              >
                {strings.send}
              </button>
            </div>

            <div style={{ marginTop: '0.5rem', fontSize: '0.7rem', color: 'var(--muted-fg)' }}>
              <p style={{ margin: 0 }}>{strings.disclaimer}</p>
              <p style={{ margin: '0.25rem 0 0', display: 'flex', gap: '0.75rem' }}>
                <a href={`/${locale}/privacy`} style={{ textDecoration: 'underline' }}>
                  {strings.privacyLink}
                </a>
                <a href={`/${locale}/contatti`} style={{ textDecoration: 'underline' }}>
                  {strings.contactsLink}
                </a>
                <button
                  type="button"
                  onClick={resetConversation}
                  style={{
                    marginLeft: 'auto',
                    border: 'none',
                    background: 'transparent',
                    color: 'inherit',
                    cursor: 'pointer',
                    textDecoration: 'underline',
                    padding: 0,
                    font: 'inherit',
                  }}
                >
                  {strings.newSession}
                </button>
              </p>
            </div>
          </form>
        </section>
      )}

      <button
        type="button"
        onClick={() => setOpen((previous) => !previous)}
        aria-label={open ? strings.close : strings.open}
        aria-expanded={open}
        style={{
          border: '1px solid var(--border)',
          borderRadius: '999px',
          padding: '0.7rem 0.95rem',
          backgroundColor: 'var(--accent)',
          color: '#fff',
          cursor: 'pointer',
          boxShadow: '0 10px 30px rgba(0,0,0,0.25)',
          fontWeight: 600,
        }}
      >
        {open ? strings.close : strings.open}
      </button>
    </div>
  )
}
