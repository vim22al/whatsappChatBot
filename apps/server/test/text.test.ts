import { describe, expect, it } from 'vitest';
import { isGreeting, isHandoffRequest, matchMenuKey, normalizeText } from '../src/bot/text.js';
import { n8n } from './helpers.js';

const KEYS = ['1', '2', '3', '4', '5', '6', '7'];

describe('normalizeText (port of the n8n Menu Replies normaliser)', () => {
  it.each([
    ['1️⃣', '1'],
    ['1.', '1'],
    [' Menu! ', 'menu'],
    ['Hi 👋', 'hi'],
    ['HELLO!!!', 'hello'],
    ['  baat   karni   hai  ', 'baat karni hai'],
    ['１', '1'], // fullwidth digit
    ['१', '1'], // Devanagari digit
    ['🙏', ''],
  ])('%j -> %j', (input, expected) => {
    expect(normalizeText(input)).toBe(expected);
  });
});

describe('menu matcher', () => {
  it.each(['1', '1️⃣', '1.', ' 1 ', '1)', '*1*', '１', '१'])('matches %j as key 1', (t) => {
    expect(matchMenuKey(t, KEYS)).toBe('1');
  });

  it.each(['10', '1 2', 'option 1', '8', '0', '', 'one'])('does not match %j', (t) => {
    expect(matchMenuKey(t, KEYS)).toBeNull();
  });

  it('matches every key 1-7', () => {
    for (const k of KEYS) expect(matchMenuKey(`${k}️⃣`, KEYS)).toBe(k);
  });
});

describe('greeting keywords', () => {
  it.each(['hi', 'Hi', 'HELLO', 'hello!', 'Menu', ' menu ', 'namaste 🙏', 'Hii', 'help'])('%j is a greeting', (t) => {
    expect(isGreeting(t, n8n.GREETINGS)).toBe(true);
  });

  it.each(['hi doctor', 'hello how are you', 'menu please', 'appointment', ''])('%j is not a greeting (whole message only)', (t) => {
    expect(isGreeting(t, n8n.GREETINGS)).toBe(false);
  });

  it('normalises configured keywords too', () => {
    expect(isGreeting('namaste', ['Namaste 🙏'])).toBe(true);
  });
});

describe('handoff keywords', () => {
  const kw = ['agent', 'human', 'call me', 'baat karni hai'];
  it.each(['agent', 'Agent!', 'I want to talk to a human', 'please call me', 'mujhe aapki team se baat karni hai'])('%j is a handoff', (t) => {
    expect(isHandoffRequest(t, kw)).toBe(true);
  });

  it.each(['agents123', 'humane', 'call metro', 'appointment kaise book karein'])('%j is not a handoff', (t) => {
    expect(isHandoffRequest(t, kw)).toBe(false);
  });
});
