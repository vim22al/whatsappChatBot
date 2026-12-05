const DEVANAGARI_DIGITS = /[०-९]/g;

/**
 * Normalise a customer message for keyword / menu matching.
 * Port of the n8n "Menu Replies" node: lowercase, then drop everything that is not a
 * letter, number or whitespace (emoji, keycap marks, punctuation), then trim.
 *   "1️⃣" -> "1",  "1." -> "1",  " Menu! " -> "menu",  "Hi 👋" -> "hi"
 * Extras on top of the n8n logic: NFKC (fullwidth digits), Hindi digits (१ -> 1),
 * and collapsing repeated whitespace.
 */
export function normalizeText(raw: string): string {
  return raw
    .normalize('NFKC')
    .replace(DEVANAGARI_DIGITS, (d) => String(d.charCodeAt(0) - 0x0966))
    .toLowerCase()
    .replace(/[^\p{L}\p{N}\s]/gu, '')
    .replace(/\s+/g, ' ')
    .trim();
}

/** Normalise a list of configured keywords the same way as messages (drops empties and duplicates). */
export function normalizeKeywords(keywords: readonly string[]): string[] {
  return [...new Set(keywords.map(normalizeText).filter((k) => k.length > 0))];
}

/** Greeting: the whole message must be the keyword ("hi", "Hello!", "menu 👋"). */
export function isGreeting(text: string, keywords: readonly string[]): boolean {
  const t = normalizeText(text);
  if (!t) return false;
  return normalizeKeywords(keywords).includes(t);
}

/** Menu number: the whole message must be the item key ("1", "1️⃣", "1.", " 1 "). Returns the key or null. */
export function matchMenuKey(text: string, keys: readonly string[]): string | null {
  const t = normalizeText(text);
  if (!t) return null;
  return keys.find((k) => normalizeText(k) === t) ?? null;
}

/**
 * Handoff: the message is the keyword, or contains it as a whole word / phrase.
 * "agent", "I want to talk to a human", "mujhe baat karni hai" -> true; "agents123" -> false.
 */
export function isHandoffRequest(text: string, keywords: readonly string[]): boolean {
  const t = normalizeText(text);
  if (!t) return false;
  const padded = ` ${t} `;
  return normalizeKeywords(keywords).some((k) => padded.includes(` ${k} `));
}
