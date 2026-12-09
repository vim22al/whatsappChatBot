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
    ['❤️ Hi', 'hi'], // emoji with a variation selector
    ['कॉल करो!', 'कॉल करो'], // Hindi vowel signs are kept
    ['नमस्ते 🙏', 'नमस्ते'],
  ])('%j -> %j', (input, expected) => {
    expect(normalizeText(input)).toBe(expected);
  });

  it('keeps Hindi words with different vowel signs apart', () => {
    expect(normalizeText('कॉल करो')).not.toBe(normalizeText('कल करो'));
  });

  it('treats the composed and decomposed nukta the same', () => {
    expect(normalizeText('फ़ोन')).toBe(normalizeText('फ़ोन'));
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

  describe('in Hindi script', () => {
    const hindi = ['कॉल करो', 'मुझे कॉल', 'बात करनी है', 'फ़ोन करो'];
    it.each(['कृपया कॉल करो', 'मुझे कॉल कीजिए', 'डॉक्टर से बात करनी है 🙏', 'फ़ोन करो', 'फ़ोन करो'])('%j is a handoff', (t) => {
      expect(isHandoffRequest(t, hindi)).toBe(true);
    });

    it.each(['appointment कल कर दो', 'कल करो', 'मुझे कल appointment चाहिए', 'बात', 'फोन नंबर क्या है'])('%j is not a handoff', (t) => {
      expect(isHandoffRequest(t, hindi)).toBe(false);
    });
  });

  it('matches a configured greeting in Hindi script', () => {
    expect(isGreeting('नमस्ते 🙏', ['नमस्ते'])).toBe(true);
    expect(isGreeting('नमस्ते', ['नमस'])).toBe(false);
  });
});
