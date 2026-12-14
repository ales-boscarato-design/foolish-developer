/**
 * I testi del widget di assistenza, in tutte le lingue pubblicate.
 *
 * Questo file e' client-safe di proposito: non importa nulla dal server, cosi'
 * il widget (`SupportChat.tsx`) e la rotta (`api/chat/route.ts`) leggono le
 * stesse stringhe. I contatti ufficiali del negozio vivono qui una volta sola:
 * il widget li mostra, la rotta li mette nel testo dell'escalation, e nessuno
 * dei due li riscrive. Il nome del bot Telegram non e' un'URL: le stringhe
 * devono potere dire anche `@the_foolish_butcher_bot`, che e' cio' che il
 * cliente digita.
 */

export const CHAT_LOCALES = ['it', 'en', 'fr', 'es', 'de'] as const
export type ChatLocale = (typeof CHAT_LOCALES)[number]

/** La firma in fondo a ogni risposta: identica in tutte le lingue, per scelta. */
export const CHAT_SIGNATURE = '— Hermes, assistente AI · The Foolish Butcher'

/** Il nome della lingua come lo legge il modello: non il codice, il nome. */
export const CHAT_LANGUAGE_NAME: Record<ChatLocale, string> = {
  it: 'italiano',
  en: 'English',
  fr: 'français',
  es: 'español',
  de: 'Deutsch',
}

/**
 * La direttiva di lingua per il system prompt. Il contesto verificato e' in
 * italiano: per le altre lingue la frase lo dice esplicitamente, perche' il
 * modello tendeva a rispondere in italiano copiando il contesto.
 */
export function languageDirective(locale: ChatLocale): string {
  if (locale === 'it') {
    return 'Answer in italiano. The verified context above is in Italian.'
  }
  const name = CHAT_LANGUAGE_NAME[locale]
  return `Answer ONLY in ${name}. The verified context above is written in Italian: translate it, and never answer in Italian.`
}

export const SUPPORT_EMAIL = 'support.foolish@agentmail.to'
export const SUPPORT_TELEGRAM = 'https://t.me/the_foolish_butcher_bot'
/** L'handle come lo scrive una persona; l'URL e' `SUPPORT_TELEGRAM`. */
export const SUPPORT_TELEGRAM_HANDLE = '@the_foolish_butcher_bot'

export interface ChatStrings {
  open: string
  title: string
  intro: string
  placeholder: string
  send: string
  typing: string
  close: string
  newSession: string
  disclaimer: string
  privacyLink: string
  contactsLink: string
  escalation: string
  escalationDelivered: string
  customsEscalation: string
  needsContact: string
  emailLabel: string
  emailSubmit: string
  emailInvalid: string
  mailtoLabel: string
  mailtoTruncated: string
  telegramLink: string
  rateLimited: string
  tooLong: string
  turnsExceeded: string
  unavailable: string
  identity: string
}

export const CHAT_I18N: Record<ChatLocale, ChatStrings> = {
  it: {
    open: 'Apri la chat di assistenza',
    title: 'Assistenza The Foolish Butcher',
    intro: 'Chiedimi di prodotti, prezzi e spedizioni. Per ordini, resi, sconti, reclami e dogana extra-UE apro un caso per il negozio.',
    placeholder: 'Scrivi un messaggio…',
    send: 'Invia',
    typing: 'Sto scrivendo…',
    close: 'Chiudi',
    newSession: 'Nuova conversazione',
    disclaimer: `Questa chat viene inviata a un fornitore di intelligenza artificiale: non condividere dati sensibili.`,
    privacyLink: 'Privacy',
    contactsLink: 'Contatti',
    escalation: `Non riesco a inoltrare il caso automaticamente: scrivi a ${SUPPORT_EMAIL} o a ${SUPPORT_TELEGRAM_HANDLE} su Telegram, ti risponde una persona del negozio.`,
    escalationDelivered: 'Il caso è aperto e consegnato: ti risponde una persona del negozio.',
    customsEscalation: `Per quella destinazione il costo lo calcola il checkout: in chat non diamo cifre doganali. Il caso passa a una persona del negozio; se non ricevi risposta scrivi a ${SUPPORT_EMAIL} o a ${SUPPORT_TELEGRAM_HANDLE}.`,
    needsContact: 'Per aprire il caso serve un indirizzo email: lo usiamo solo per risponderti e il caso non parte finché non lo inserisci.',
    emailLabel: 'La tua email',
    emailSubmit: 'Invia il recapito',
    emailInvalid: 'Inserisci un indirizzo email valido.',
    mailtoLabel: 'Apri il caso nel tuo programma di posta',
    mailtoTruncated: 'Nel link ci sono solo le ultime battute: il caso completo non è stato consegnato automaticamente.',
    telegramLink: 'Scrivici su Telegram',
    rateLimited: 'Hai inviato troppi messaggi in poco tempo. Riprova fra qualche minuto.',
    tooLong: 'Il messaggio è troppo lungo: accorcialo e riprova.',
    turnsExceeded: 'Questa conversazione ha raggiunto il limite di turni. Aprine una nuova.',
    unavailable: `L’assistente non è disponibile in questo momento. Scrivi a ${SUPPORT_EMAIL} o a ${SUPPORT_TELEGRAM_HANDLE}.`,
    identity: 'Sono un assistente AI, non una persona.',
  },
  en: {
    open: 'Open the support chat',
    title: 'The Foolish Butcher support',
    intro: 'Ask me about products, prices and shipping. For orders, returns, discounts, complaints and non-EU customs I open a case for the shop.',
    placeholder: 'Write a message…',
    send: 'Send',
    typing: 'Typing…',
    close: 'Close',
    newSession: 'New conversation',
    disclaimer: 'This chat is sent to an artificial intelligence provider: do not share sensitive data.',
    privacyLink: 'Privacy',
    contactsLink: 'Contacts',
    escalation: `I can't forward this case automatically: write to ${SUPPORT_EMAIL} or to ${SUPPORT_TELEGRAM_HANDLE} on Telegram and a person from the shop will reply.`,
    escalationDelivered: 'The case is open and delivered: a person from the shop will reply.',
    customsEscalation: `For that destination the cost is calculated at checkout: we do not give customs figures in chat. The case goes to a person from the shop; if you do not hear back, write to ${SUPPORT_EMAIL} or to ${SUPPORT_TELEGRAM_HANDLE}.`,
    needsContact: 'To open the case we need an email address: we use it only to reply, and the case does not start until you enter it.',
    emailLabel: 'Your email',
    emailSubmit: 'Send contact',
    emailInvalid: 'Enter a valid email address.',
    mailtoLabel: 'Open the case in your email app',
    mailtoTruncated: 'The link only contains the latest turns: the full case was not delivered automatically.',
    telegramLink: 'Message us on Telegram',
    rateLimited: 'You sent too many messages in a short time. Please try again in a few minutes.',
    tooLong: 'The message is too long: shorten it and try again.',
    turnsExceeded: 'This conversation has reached its turn limit. Start a new one.',
    unavailable: `The assistant is unavailable right now. Write to ${SUPPORT_EMAIL} or to ${SUPPORT_TELEGRAM_HANDLE}.`,
    identity: 'I am an AI assistant, not a person.',
  },
  fr: {
    open: 'Ouvrir le chat d’assistance',
    title: 'Assistance The Foolish Butcher',
    intro: 'Posez-moi des questions sur les produits, les prix et la livraison. Pour les commandes, retours, remises, réclamations et douanes hors UE, j’ouvre un dossier pour la boutique.',
    placeholder: 'Écrivez un message…',
    send: 'Envoyer',
    typing: 'En train d’écrire…',
    close: 'Fermer',
    newSession: 'Nouvelle conversation',
    disclaimer: 'Ce chat est envoyé à un fournisseur d’intelligence artificielle : ne partagez pas de données sensibles.',
    privacyLink: 'Confidentialité',
    contactsLink: 'Contacts',
    escalation: `Je ne peux pas transmettre ce dossier automatiquement : écrivez à ${SUPPORT_EMAIL} ou à ${SUPPORT_TELEGRAM_HANDLE} sur Telegram, une personne de la boutique vous répondra.`,
    escalationDelivered: 'Le dossier est ouvert et livré : une personne de la boutique va vous répondre.',
    customsEscalation: `Pour cette destination, le coût est calculé au checkout : nous ne donnons pas de chiffres douaniers dans le chat. Le dossier passe à une personne de la boutique ; sans réponse, écrivez à ${SUPPORT_EMAIL} ou à ${SUPPORT_TELEGRAM_HANDLE}.`,
    needsContact: 'Pour ouvrir le dossier, il nous faut une adresse email : nous l’utilisons uniquement pour vous répondre et le dossier ne démarre pas tant que vous ne l’avez pas saisie.',
    emailLabel: 'Votre email',
    emailSubmit: 'Envoyer le contact',
    emailInvalid: 'Saisissez une adresse email valide.',
    mailtoLabel: 'Ouvrir le dossier dans votre messagerie',
    mailtoTruncated: 'Le lien ne contient que les derniers échanges : le dossier complet n’a pas été transmis automatiquement.',
    telegramLink: 'Écrivez-nous sur Telegram',
    rateLimited: 'Vous avez envoyé trop de messages en peu de temps. Réessayez dans quelques minutes.',
    tooLong: 'Le message est trop long : raccourcissez-le et réessayez.',
    turnsExceeded: 'Cette conversation a atteint sa limite de tours. Ouvrez-en une nouvelle.',
    unavailable: `L’assistant est indisponible pour le moment. Écrivez à ${SUPPORT_EMAIL} ou à ${SUPPORT_TELEGRAM_HANDLE}.`,
    identity: 'Je suis un assistant IA, pas une personne.',
  },
  es: {
    open: 'Abrir el chat de asistencia',
    title: 'Asistencia The Foolish Butcher',
    intro: 'Pregúntame por productos, precios y envíos. Para pedidos, devoluciones, descuentos, reclamaciones y aduanas fuera de la UE abro un caso para la tienda.',
    placeholder: 'Escribe un mensaje…',
    send: 'Enviar',
    typing: 'Escribiendo…',
    close: 'Cerrar',
    newSession: 'Nueva conversación',
    disclaimer: 'Este chat se envía a un proveedor de inteligencia artificial: no compartas datos sensibles.',
    privacyLink: 'Privacidad',
    contactsLink: 'Contactos',
    escalation: `No puedo reenviar el caso automáticamente: escribe a ${SUPPORT_EMAIL} o a ${SUPPORT_TELEGRAM_HANDLE} en Telegram y te responderá una persona de la tienda.`,
    escalationDelivered: 'El caso está abierto y entregado: te responderá una persona de la tienda.',
    customsEscalation: `Para ese destino el coste lo calcula el checkout: en el chat no damos cifras de aduana. El caso pasa a una persona de la tienda; si no recibes respuesta, escribe a ${SUPPORT_EMAIL} o a ${SUPPORT_TELEGRAM_HANDLE}.`,
    needsContact: 'Para abrir el caso necesitamos una dirección de email: la usamos solo para responderte y el caso no empieza hasta que la introduzcas.',
    emailLabel: 'Tu email',
    emailSubmit: 'Enviar el contacto',
    emailInvalid: 'Introduce una dirección de email válida.',
    mailtoLabel: 'Abrir el caso en tu programa de correo',
    mailtoTruncated: 'El enlace solo contiene los últimos mensajes: el caso completo no se ha entregado automáticamente.',
    telegramLink: 'Escríbenos por Telegram',
    rateLimited: 'Has enviado demasiados mensajes en poco tiempo. Inténtalo de nuevo en unos minutos.',
    tooLong: 'El mensaje es demasiado largo: acórtalo e inténtalo de nuevo.',
    turnsExceeded: 'Esta conversación ha alcanzado el límite de turnos. Abre una nueva.',
    unavailable: `El asistente no está disponible en este momento. Escribe a ${SUPPORT_EMAIL} o a ${SUPPORT_TELEGRAM_HANDLE}.`,
    identity: 'Soy un asistente de IA, no una persona.',
  },
  de: {
    open: 'Support-Chat öffnen',
    title: 'The Foolish Butcher Support',
    intro: 'Frag mich zu Produkten, Preisen und Versand. Bei Bestellungen, Rücksendungen, Rabatten, Beschwerden und Zoll außerhalb der EU öffne ich einen Fall für den Shop.',
    placeholder: 'Nachricht schreiben…',
    send: 'Senden',
    typing: 'Schreibe…',
    close: 'Schließen',
    newSession: 'Neue Unterhaltung',
    disclaimer: 'Dieser Chat wird an einen Anbieter für künstliche Intelligenz gesendet: keine sensiblen Daten teilen.',
    privacyLink: 'Datenschutz',
    contactsLink: 'Kontakt',
    escalation: `Ich kann den Fall nicht automatisch weiterleiten: schreib an ${SUPPORT_EMAIL} oder an ${SUPPORT_TELEGRAM_HANDLE} auf Telegram, eine Person aus dem Shop antwortet dir.`,
    escalationDelivered: 'Der Fall ist offen und zugestellt: eine Person aus dem Shop antwortet dir.',
    customsEscalation: `Für dieses Ziel berechnet der Checkout die Kosten: im Chat nennen wir keine Zollbeträge. Der Fall geht an eine Person aus dem Shop; falls keine Antwort kommt, schreib an ${SUPPORT_EMAIL} oder an ${SUPPORT_TELEGRAM_HANDLE}.`,
    needsContact: 'Um den Fall zu öffnen, brauchen wir eine E-Mail-Adresse: Wir nutzen sie nur für die Antwort, und der Fall startet erst, wenn du sie eingibst.',
    emailLabel: 'Deine E-Mail',
    emailSubmit: 'Kontakt senden',
    emailInvalid: 'Gib eine gültige E-Mail-Adresse ein.',
    mailtoLabel: 'Den Fall im E-Mail-Programm öffnen',
    mailtoTruncated: 'Der Link enthält nur die letzten Nachrichten: Der vollständige Fall wurde nicht automatisch zugestellt.',
    telegramLink: 'Schreib uns auf Telegram',
    rateLimited: 'Du hast in kurzer Zeit zu viele Nachrichten gesendet. Bitte versuche es in einigen Minuten erneut.',
    tooLong: 'Die Nachricht ist zu lang: kürze sie und versuche es erneut.',
    turnsExceeded: 'Diese Unterhaltung hat ihr Turn-Limit erreicht. Starte eine neue.',
    unavailable: `Der Assistent ist gerade nicht verfügbar. Schreib an ${SUPPORT_EMAIL} oder an ${SUPPORT_TELEGRAM_HANDLE}.`,
    identity: 'Ich bin ein KI-Assistent, keine Person.',
  },
}

/**
 * La lingua del widget a partire dal segmento di rotta. Un valore non
 * pubblicato ricade sull'inglese, che e' il fallback dichiarato anche per il
 * riconoscimento del testo (`detectLocale`).
 */
export function chatStringsFor(locale: string): ChatStrings {
  const base = String(locale ?? '').toLowerCase().split('-')[0]
  return CHAT_I18N[(CHAT_LOCALES as readonly string[]).includes(base) ? (base as ChatLocale) : 'en']
}
