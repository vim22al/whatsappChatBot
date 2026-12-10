import {
  DEFAULT_GREETING_KEYWORDS,
  DEFAULT_HANDOFF_KEYWORDS,
  DEFAULT_HANDOFF_REPLY,
  DEFAULT_NON_TEXT_REPLY,
  MENU_PLACEHOLDER,
} from './defaults.js';
import { isGreeting, isHandoffRequest, matchMenuKey } from './text.js';

export interface MenuItemLike {
  key: string;
  title: string;
  reply: string;
  sortOrder: number;
}

/** The client fields the reply logic needs. A Prisma `Client` + `menuItems` satisfies this. */
export interface BotSettings {
  botEnabled: boolean;
  welcomeMenu: string;
  greetingKeywords: string[];
  handoffKeywords: string[];
  handoffReply: string;
  /** Empty: a handoff keyword hands off at once. Otherwise this is asked first (see `callback_ask`). */
  callbackAskReply: string;
  nonTextReply: string;
  menuItems: MenuItemLike[];
}

export interface ContactState {
  botPausedUntil: Date | null;
  awaitingText: boolean;
  /** Set while the bot waits for this customer's call-back details. */
  callbackAskedAt: Date | null;
}

export type Decision =
  | { type: 'ignore'; reason: 'bot_disabled' | 'paused' | 'non_text_already_notified' }
  | { type: 'reply'; source: 'menu'; kind: 'welcome'; text: string }
  | { type: 'reply'; source: 'menu'; kind: 'menu_item'; text: string; menuKey: string }
  | { type: 'reply'; source: 'system'; kind: 'non_text'; text: string }
  | { type: 'handoff'; text: string }
  /** Call request: ask for the details first; the handoff comes with the customer's next message. */
  | { type: 'callback_ask'; text: string }
  /** The customer's answer to the call-back question: save the request, then hand off. */
  | { type: 'callback_details' }
  | { type: 'ai' };

const KEYCAP = '️⃣';

export function sortMenuItems<T extends MenuItemLike>(items: readonly T[]): T[] {
  return [...items].sort((a, b) => a.sortOrder - b.sortOrder || a.key.localeCompare(b.key));
}

/** "1" -> "1️⃣" (single digits only, others unchanged) */
export function keycap(key: string): string {
  return /^\d$/.test(key) ? `${key}${KEYCAP}` : `${key}.`;
}

/**
 * Welcome menu text. `{{menu}}` is replaced by "1️⃣ Title" lines built from the menu items,
 * so adding / reordering items in the dashboard keeps the menu in sync.
 * A text without the placeholder is sent as-is.
 */
export function renderWelcomeMenu(template: string, items: readonly MenuItemLike[]): string {
  if (!template.includes(MENU_PLACEHOLDER)) return template;
  const list = sortMenuItems(items)
    .map((i) => `${keycap(i.key)} ${i.title}`)
    .join('\n');
  return template.split(MENU_PLACEHOLDER).join(list);
}

/** A greeting or a menu number: answered by the menu, never read as free text (e.g. as call-back details). */
export function isMenuMessage(text: string, settings: Pick<BotSettings, 'welcomeMenu' | 'greetingKeywords' | 'menuItems'>): boolean {
  const greetings = settings.greetingKeywords.length > 0 ? settings.greetingKeywords : DEFAULT_GREETING_KEYWORDS;
  if (settings.welcomeMenu.trim() && isGreeting(text, greetings)) return true;
  return matchMenuKey(text, settings.menuItems.map((i) => i.key)) !== null;
}

function isPaused(contact: ContactState, now: Date): boolean {
  return contact.botPausedUntil !== null && contact.botPausedUntil.getTime() > now.getTime();
}

/**
 * Reply order (spec section 2.6):
 *  a. bot paused for the contact, or client bot off -> store only
 *  (non-text message -> "please type your question", once until the customer types text)
 *  b. greeting keyword -> welcome menu
 *  c. exact menu number -> that item's fixed reply
 *  d. waiting for call-back details -> this message is the details (save the request, then hand off)
 *  e. handoff keyword -> ask for call-back details when the client set that question; otherwise
 *     "our team will contact you" + pause + needs human
 *  f. anything else -> AI
 */
export function decideReply(input: {
  text: string | null;
  settings: BotSettings;
  contact: ContactState;
  now: Date;
}): Decision {
  const { text, settings, contact, now } = input;

  if (!settings.botEnabled) return { type: 'ignore', reason: 'bot_disabled' };
  if (isPaused(contact, now)) return { type: 'ignore', reason: 'paused' };

  if (text === null || text.trim() === '') {
    if (contact.awaitingText) return { type: 'ignore', reason: 'non_text_already_notified' };
    return { type: 'reply', source: 'system', kind: 'non_text', text: settings.nonTextReply || DEFAULT_NON_TEXT_REPLY };
  }

  const greetings = settings.greetingKeywords.length > 0 ? settings.greetingKeywords : DEFAULT_GREETING_KEYWORDS;
  if (settings.welcomeMenu.trim() && isGreeting(text, greetings)) {
    return { type: 'reply', source: 'menu', kind: 'welcome', text: renderWelcomeMenu(settings.welcomeMenu, settings.menuItems) };
  }

  const key = matchMenuKey(
    text,
    settings.menuItems.map((i) => i.key),
  );
  if (key !== null) {
    const item = settings.menuItems.find((i) => i.key === key)!;
    return { type: 'reply', source: 'menu', kind: 'menu_item', text: item.reply, menuKey: key };
  }

  if (contact.callbackAskedAt !== null) return { type: 'callback_details' };

  const handoff = settings.handoffKeywords.length > 0 ? settings.handoffKeywords : DEFAULT_HANDOFF_KEYWORDS;
  if (isHandoffRequest(text, handoff)) return callRequestDecision(settings);

  return { type: 'ai' };
}

/**
 * A call request (handoff keyword, or the AI recognised one): ask the call-back question when the
 * client set one, otherwise hand off at once.
 */
export function callRequestDecision(
  settings: Pick<BotSettings, 'callbackAskReply' | 'handoffReply'>,
): Extract<Decision, { type: 'callback_ask' | 'handoff' }> {
  const ask = settings.callbackAskReply.trim();
  if (ask) return { type: 'callback_ask', text: ask };
  return { type: 'handoff', text: settings.handoffReply || DEFAULT_HANDOFF_REPLY };
}
