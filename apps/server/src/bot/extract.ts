/**
 * Evolution API v2 webhook parsing: event filter, chat filters, @lid handling and text extraction.
 * Pure functions (no I/O) so they are easy to unit test.
 */

export type SkipReason =
  | 'not_messages_upsert'
  | 'invalid_payload'
  | 'group'
  | 'broadcast'
  | 'newsletter'
  | 'ignored_type'
  | 'empty';

export interface IncomingMessage {
  messageId: string;
  fromMe: boolean;
  /** remoteJid exactly as Evolution sent it */
  remoteJid: string;
  /** JID we store and reply to (an @lid is replaced by remoteJidAlt / senderPn when present) */
  jid: string;
  /** Digits only, or null when unknown (unresolved @lid) */
  phone: string | null;
  pushName: string | null;
  /** Trimmed text, or null for non-text messages (audio, sticker, document, location, ...) */
  text: string | null;
  messageType: string;
  timestamp: Date | null;
}

export type ParseResult = { ok: true; message: IncomingMessage } | { ok: false; reason: SkipReason };

/** Message types that are not customer content: never stored, never answered. */
const IGNORED_TYPES = new Set([
  'protocolMessage', // delete / edit / ephemeral settings
  'editedMessage',
  'reactionMessage',
  'encReactionMessage',
  'senderKeyDistributionMessage',
  'messageContextInfo',
  'pollUpdateMessage',
  'keepInChatMessage',
  'pinInChatMessage',
  'callLogMesssage',
]);

/** Wrappers whose real content is in `.message`. */
const WRAPPERS = [
  'ephemeralMessage',
  'viewOnceMessage',
  'viewOnceMessageV2',
  'viewOnceMessageV2Extension',
  'documentWithCaptionMessage',
] as const;

type Dict = Record<string, unknown>;

function isDict(v: unknown): v is Dict {
  return typeof v === 'object' && v !== null && !Array.isArray(v);
}

function str(v: unknown): string | null {
  return typeof v === 'string' && v.length > 0 ? v : null;
}

/** "MESSAGES_UPSERT" / "messages.upsert" / "Messages_Upsert" -> "messages.upsert" */
export function normalizeEvent(event: unknown): string {
  return String(event ?? '')
    .toLowerCase()
    .replace(/_/g, '.');
}

/** Remove a device suffix: "9199...:12@s.whatsapp.net" -> "9199...@s.whatsapp.net" */
function stripDevice(jid: string): string {
  return jid.replace(/:\d+@/, '@');
}

/**
 * @lid chats hide the phone number. Evolution 2.3+ adds key.remoteJidAlt (older builds: key.senderPn).
 * We prefer the phone JID when it is present; otherwise we keep the @lid JID.
 */
export function resolveJid(key: Dict): string {
  const remoteJid = str(key.remoteJid) ?? '';
  if (remoteJid.endsWith('@lid')) {
    const alt = str(key.remoteJidAlt) ?? str(key.senderPn);
    if (alt) return stripDevice(alt);
  }
  return stripDevice(remoteJid);
}

export function phoneFromJid(jid: string): string | null {
  const [user, domain] = jid.split('@');
  if (!user || (domain !== 's.whatsapp.net' && domain !== 'c.us')) return null;
  const digits = user.split(':')[0]?.replace(/\D/g, '') ?? '';
  return digits.length >= 6 ? digits : null;
}

function unwrap(message: Dict): Dict {
  let current = message;
  for (let depth = 0; depth < 4; depth++) {
    const wrapper = WRAPPERS.find((w) => isDict(current[w]) && isDict((current[w] as Dict).message));
    if (!wrapper) break;
    current = (current[wrapper] as Dict).message as Dict;
  }
  return current;
}

/** Content keys look like "conversation" or "*Message"; other keys (messageContextInfo, base64, mediaUrl) are metadata. */
function detectType(message: Dict, fallback: string | null): string {
  const contentKey = Object.keys(message).find(
    (k) => message[k] != null && (k === 'conversation' || /Mess+age$/.test(k)),
  );
  if (contentKey) return contentKey;
  if (fallback) return fallback;
  return 'messageContextInfo' in message ? 'messageContextInfo' : 'unknown';
}

/**
 * Text extraction order (spec): conversation -> extendedTextMessage.text -> image/video caption.
 * Returns null for everything else (non-text).
 */
export function extractText(message: Dict): string | null {
  const m = unwrap(message);
  const candidates = [
    m.conversation,
    isDict(m.extendedTextMessage) ? m.extendedTextMessage.text : undefined,
    isDict(m.imageMessage) ? m.imageMessage.caption : undefined,
    isDict(m.videoMessage) ? m.videoMessage.caption : undefined,
  ];
  for (const c of candidates) {
    if (typeof c === 'string' && c.trim().length > 0) return c.trim();
  }
  return null;
}

function parseOne(data: unknown): ParseResult {
  if (!isDict(data) || !isDict(data.key)) return { ok: false, reason: 'invalid_payload' };
  const key = data.key;
  const remoteJid = str(key.remoteJid);
  const messageId = str(key.id);
  if (!remoteJid || !messageId) return { ok: false, reason: 'invalid_payload' };

  if (remoteJid.endsWith('@g.us')) return { ok: false, reason: 'group' };
  if (remoteJid === 'status@broadcast' || remoteJid.endsWith('@broadcast')) return { ok: false, reason: 'broadcast' };
  if (remoteJid.endsWith('@newsletter')) return { ok: false, reason: 'newsletter' };

  if (!isDict(data.message) || Object.keys(data.message).length === 0) return { ok: false, reason: 'empty' };
  const inner = unwrap(data.message);
  const messageType = detectType(inner, str(data.messageType));
  if (IGNORED_TYPES.has(messageType) || IGNORED_TYPES.has(str(data.messageType) ?? '')) {
    return { ok: false, reason: 'ignored_type' };
  }

  const jid = resolveJid(key);
  const ts = Number(data.messageTimestamp);
  return {
    ok: true,
    message: {
      messageId,
      fromMe: key.fromMe === true,
      remoteJid,
      jid,
      phone: phoneFromJid(jid),
      pushName: str(data.pushName),
      text: extractText(data.message),
      messageType,
      timestamp: Number.isFinite(ts) && ts > 0 ? new Date(ts * 1000) : null,
    },
  };
}

/**
 * Parse an Evolution webhook body. Only messages.upsert (or MESSAGES_UPSERT) is processed.
 * `data` is normally one message; an array is accepted too.
 * The payload's own `apikey` / `server_url` are ignored on purpose.
 */
export function parseWebhook(body: unknown): ParseResult[] {
  if (!isDict(body)) return [{ ok: false, reason: 'invalid_payload' }];
  if (normalizeEvent(body.event) !== 'messages.upsert') return [{ ok: false, reason: 'not_messages_upsert' }];
  const items = Array.isArray(body.data) ? body.data : [body.data];
  return items.map(parseOne);
}
