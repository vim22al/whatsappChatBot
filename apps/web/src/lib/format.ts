// Display helpers. Dates show in the browser's time zone.

const time = new Intl.DateTimeFormat('en-IN', { hour: 'numeric', minute: '2-digit' });
const dayMonth = new Intl.DateTimeFormat('en-IN', { day: 'numeric', month: 'short' });
const dayMonthYear = new Intl.DateTimeFormat('en-IN', { day: 'numeric', month: 'short', year: 'numeric' });
const weekday = new Intl.DateTimeFormat('en-IN', { weekday: 'short' });
const full = new Intl.DateTimeFormat('en-IN', { dateStyle: 'medium', timeStyle: 'short' });

const startOfDay = (d: Date) => new Date(d.getFullYear(), d.getMonth(), d.getDate()).getTime();
const DAY = 86_400_000;

export function formatTime(iso: string | Date): string {
  return time.format(new Date(iso));
}

export function formatDateTime(iso: string | Date | null | undefined): string {
  return iso ? full.format(new Date(iso)) : '';
}

/** Conversation list: "2:05 pm" today, "Yesterday", weekday this week, else "5 Dec". */
export function formatListTime(iso: string): string {
  const d = new Date(iso);
  const days = Math.round((startOfDay(new Date()) - startOfDay(d)) / DAY);
  if (days <= 0) return time.format(d);
  if (days === 1) return 'Yesterday';
  if (days < 7) return weekday.format(d);
  return d.getFullYear() === new Date().getFullYear() ? dayMonth.format(d) : dayMonthYear.format(d);
}

/** Separator between days in a chat. */
export function formatDayLabel(iso: string): string {
  const d = new Date(iso);
  const days = Math.round((startOfDay(new Date()) - startOfDay(d)) / DAY);
  if (days === 0) return 'Today';
  if (days === 1) return 'Yesterday';
  return d.getFullYear() === new Date().getFullYear() ? dayMonth.format(d) : dayMonthYear.format(d);
}

export function isSameDay(a: string, b: string): boolean {
  return startOfDay(new Date(a)) === startOfDay(new Date(b));
}

/** "+91 98111 11111" for Indian numbers, "+<digits>" otherwise. */
export function formatPhone(phone: string | null | undefined): string {
  if (!phone) return '';
  if (/^91\d{10}$/.test(phone)) return `+91 ${phone.slice(2, 7)} ${phone.slice(7)}`;
  return `+${phone}`;
}

export function displayName(c: { name: string | null; phone: string | null; jid: string }): string {
  return c.name?.trim() || formatPhone(c.phone) || c.jid.split('@')[0] || 'Unknown';
}

export function initials(c: { name: string | null; phone: string | null }): string {
  // First letter of the first and last words, ignoring emoji and punctuation: "Ramesh (simulated)" -> "RS"
  const words = (c.name ?? '').match(/[\p{L}\p{N}]+/gu) ?? [];
  if (words.length > 0) {
    const first = [...words[0]!][0] ?? '';
    const last = words.length > 1 ? ([...words.at(-1)!][0] ?? '') : '';
    return (first + last).toUpperCase();
  }
  return c.phone ? c.phone.slice(-2) : '?';
}

const MEDIA_LABELS: Record<string, string> = {
  imageMessage: 'Photo',
  videoMessage: 'Video',
  audioMessage: 'Voice message',
  pttMessage: 'Voice message',
  documentMessage: 'Document',
  documentWithCaptionMessage: 'Document',
  stickerMessage: 'Sticker',
  locationMessage: 'Location',
  liveLocationMessage: 'Live location',
  contactMessage: 'Contact card',
  contactsArrayMessage: 'Contact cards',
  pollCreationMessage: 'Poll',
};

/** "Photo", "Voice message"... for a non-text message type (null for plain text). */
export function mediaLabel(messageType: string | null | undefined): string | null {
  if (!messageType || messageType === 'conversation' || messageType === 'extendedTextMessage') return null;
  return MEDIA_LABELS[messageType] ?? 'Attachment';
}

export function formatNumber(n: number): string {
  return n.toLocaleString('en-IN');
}
