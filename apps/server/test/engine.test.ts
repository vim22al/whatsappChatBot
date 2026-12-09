import { describe, expect, it } from 'vitest';
import { DEFAULT_NON_TEXT_REPLY } from '../src/bot/defaults.js';
import { decideReply, renderWelcomeMenu, type ContactState } from '../src/bot/engine.js';
import { makeClient, n8n } from './helpers.js';

const now = new Date('2026-12-05T10:15:00Z');
const active: ContactState = { botPausedUntil: null, awaitingText: false, callbackAskedAt: null };

function decide(text: string | null, opts: { client?: ReturnType<typeof makeClient>; contact?: Partial<ContactState> } = {}) {
  return decideReply({ text, settings: opts.client ?? makeClient(), contact: { ...active, ...opts.contact }, now });
}

describe('welcome menu', () => {
  it('renders exactly the n8n MENU text from the template + menu items', () => {
    const c = makeClient();
    expect(renderWelcomeMenu(c.welcomeMenu, c.menuItems)).toBe(n8n.MENU);
  });

  it('follows sortOrder, not insertion order', () => {
    const items = [
      { key: '2', title: 'Two', reply: '', sortOrder: 2 },
      { key: '1', title: 'One', reply: '', sortOrder: 1 },
    ];
    expect(renderWelcomeMenu('Pick:\n{{menu}}', items)).toBe('Pick:\n1️⃣ One\n2️⃣ Two');
  });

  it('sends a template without placeholder as-is', () => {
    expect(renderWelcomeMenu('Hello', [])).toBe('Hello');
  });
});

describe('reply order', () => {
  it('a. paused contact -> store only, even for a greeting or menu number', () => {
    const contact = { botPausedUntil: new Date(now.getTime() + 60_000) };
    expect(decide('hi', { contact })).toEqual({ type: 'ignore', reason: 'paused' });
    expect(decide('1', { contact })).toEqual({ type: 'ignore', reason: 'paused' });
    expect(decide('what is the price?', { contact })).toEqual({ type: 'ignore', reason: 'paused' });
  });

  it('a. an expired pause no longer blocks', () => {
    expect(decide('hi', { contact: { botPausedUntil: new Date(now.getTime() - 1) } }).type).toBe('reply');
  });

  it('a. client bot switched off -> store only', () => {
    expect(decide('hi', { client: makeClient({ botEnabled: false }) })).toEqual({ type: 'ignore', reason: 'bot_disabled' });
  });

  it('b. greeting -> welcome menu (n8n text)', () => {
    for (const g of n8n.GREETINGS) {
      expect(decide(g)).toEqual({ type: 'reply', source: 'menu', kind: 'welcome', text: n8n.MENU });
    }
    expect(decide('Hello! 👋')).toMatchObject({ kind: 'welcome' });
  });

  it('c. menu numbers -> the n8n fixed replies', () => {
    for (const [key, reply] of Object.entries(n8n.REPLIES)) {
      expect(decide(key)).toEqual({ type: 'reply', source: 'menu', kind: 'menu_item', text: reply, menuKey: key });
      expect(decide(`${key}️⃣`)).toMatchObject({ menuKey: key });
      expect(decide(`${key}.`)).toMatchObject({ menuKey: key });
    }
  });

  it('c. an unknown number goes to AI', () => {
    expect(decide('8')).toEqual({ type: 'ai' });
  });

  it('d. handoff keyword -> handoff reply', () => {
    expect(decide('agent')).toEqual({ type: 'handoff', text: 'Team will contact you.' });
    expect(decide('mujhe baat karni hai')).toMatchObject({ type: 'handoff' });
  });

  it('b before d: "help" is a greeting even if it were also a handoff word', () => {
    const client = makeClient({ handoffKeywords: ['help'] });
    expect(decide('help', { client })).toMatchObject({ kind: 'welcome' });
  });

  it('e. anything else -> AI', () => {
    expect(decide('Appointment ki fees kitni hai?')).toEqual({ type: 'ai' });
    expect(decide('hi, what is live opd?')).toEqual({ type: 'ai' });
  });

  it('non-text -> "please type" once, then silence until the customer types', () => {
    expect(decide(null)).toEqual({ type: 'reply', source: 'system', kind: 'non_text', text: 'Please type your question.' });
    expect(decide(null, { contact: { awaitingText: true } })).toEqual({ type: 'ignore', reason: 'non_text_already_notified' });
    expect(decide('hi', { contact: { awaitingText: true } })).toMatchObject({ kind: 'welcome' });
  });

  it('non-text uses the built-in text when the client has none', () => {
    expect(decide(null, { client: makeClient({ nonTextReply: '' }) })).toMatchObject({ text: DEFAULT_NON_TEXT_REPLY });
  });

  it('empty greeting list falls back to the default greetings', () => {
    expect(decide('hello', { client: makeClient({ greetingKeywords: [] }) })).toMatchObject({ kind: 'welcome' });
  });
});

describe('call-back question', () => {
  const ask = makeClient({ callbackAskReply: '  Naam, hospital aur problem bhejein.  ' });
  const waiting = { callbackAskedAt: new Date(now.getTime() - 60_000) };

  it('a call keyword asks for the details when the client set the question, and hands off at once when not', () => {
    expect(decide('please call me', { client: ask })).toEqual({ type: 'callback_ask', text: 'Naam, hospital aur problem bhejein.' });
    expect(decide('please call me', { client: makeClient({ callbackAskReply: '   ' }) })).toMatchObject({ type: 'handoff' });
  });

  it('while waiting, free text is the details (even with a call keyword in it)', () => {
    expect(decide('Vimal, City Hospital, OPD time', { client: ask, contact: waiting })).toEqual({ type: 'callback_details' });
    expect(decide('Vimal, please call me', { client: ask, contact: waiting })).toEqual({ type: 'callback_details' });
  });

  it('while waiting, greetings and menu numbers are answered by the menu; a pause still wins', () => {
    expect(decide('hi', { client: ask, contact: waiting })).toMatchObject({ kind: 'welcome' });
    expect(decide('2', { client: ask, contact: waiting })).toMatchObject({ kind: 'menu_item' });
    const paused = { ...waiting, botPausedUntil: new Date(now.getTime() + 60_000) };
    expect(decide('Vimal, City Hospital', { client: ask, contact: paused })).toEqual({ type: 'ignore', reason: 'paused' });
  });
});
