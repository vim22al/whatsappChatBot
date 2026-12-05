/** Built-in defaults, used when a client leaves the field empty. */

/** Same list as the n8n "Menu Replies" node. */
export const DEFAULT_GREETING_KEYWORDS = [
  'hi',
  'hii',
  'hiii',
  'hello',
  'helo',
  'hey',
  'hy',
  'hlo',
  'menu',
  'start',
  'namaste',
  'namaskar',
  'help',
];

export const DEFAULT_HANDOFF_KEYWORDS = [
  'agent',
  'human',
  'call me',
  'call back',
  'callback',
  'talk to human',
  'talk to agent',
  'real person',
  'customer care',
  'customer support',
  'baat karni hai',
  'baat karna hai',
  'call karo',
  'call kijiye',
];

export const DEFAULT_HANDOFF_REPLY = 'Thank you! 🙏 Our team will contact you shortly.';

export const DEFAULT_NON_TEXT_REPLY =
  'Sorry, I can only read text messages right now. 🙏\nPlease type your question.';

export const DEFAULT_FALLBACK_REPLY = 'Thank you for your message! 🙏 Our team will get back to you shortly.';

/** Placeholder in the welcome menu text that is replaced by the menu item list ("1️⃣ Title" lines). */
export const MENU_PLACEHOLDER = '{{menu}}';
