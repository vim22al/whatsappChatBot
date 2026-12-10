import { describe, expect, it } from 'vitest';
import {
  detailLines,
  extractCallbackDetails,
  hasEnoughDetails,
  mayHoldDetails,
  parseCallbackDetails,
} from '../src/bot/callback.js';
import { FakeAi, makeClient, secrets, silentLog } from './helpers.js';

describe('parseCallbackDetails', () => {
  it('reads plain JSON, fenced JSON and JSON with text around it', () => {
    const want = { name: 'Vimal', organization: 'City Hospital', phone: null, problem: 'OPD time' };
    expect(parseCallbackDetails('{"name":"Vimal","organization":"City Hospital","problem":"OPD time"}')).toEqual(want);
    expect(parseCallbackDetails('```json\n{"name": "Vimal", "organization": "City Hospital", "problem": "OPD time"}\n```')).toEqual(want);
    expect(parseCallbackDetails('Here you go: {"name":"Vimal","hospital":"City Hospital","problem":"OPD time"} Thanks')).toEqual(want);
  });

  it('missing, empty and "null"-like values become null; whitespace is tidied', () => {
    expect(parseCallbackDetails('{"name": "  Gita \\n Sharma ","organization": "null", "problem": ""}')).toEqual({
      name: 'Gita Sharma',
      organization: null,
      phone: null,
      problem: null,
    });
    expect(parseCallbackDetails('{"name": 42}')).toEqual({ name: null, organization: null, phone: null, problem: null });
  });

  it('a phone number keeps its digits (and a leading +); anything too short or long is dropped', () => {
    const phone = (v: unknown) => parseCallbackDetails(JSON.stringify({ phone: v }))!.phone;
    expect(phone('98765 43210')).toBe('9876543210');
    expect(phone('+91-98765-43210')).toBe('+919876543210');
    expect(phone(9876543210)).toBe('9876543210');
    expect(phone('12345')).toBeNull();
    expect(phone('call me')).toBeNull();
    expect(parseCallbackDetails('{"mobile": "9876543210"}')!.phone).toBe('9876543210');
  });

  it('no usable object -> null', () => {
    expect(parseCallbackDetails('Sorry, I cannot do that.')).toBeNull();
    expect(parseCallbackDetails('{not json}')).toBeNull();
    expect(parseCallbackDetails('["Vimal"]')).toBeNull();
  });

  it('long values are cut', () => {
    const d = parseCallbackDetails(JSON.stringify({ problem: 'x'.repeat(900) }))!;
    expect(d.problem).toHaveLength(500);
    expect(d.problem!.endsWith('…')).toBe(true);
  });
});

describe('extractCallbackDetails', () => {
  const client = makeClient();

  it('nothing to read -> null without calling the AI', async () => {
    const ai = new FakeAi();
    expect(await extractCallbackDetails(ai, secrets, client, ['  '], silentLog)).toBeNull();
    expect(ai.calls).toHaveLength(0);
  });

  it('AI error or no key -> null (the raw answer is kept elsewhere)', async () => {
    const ai = new FakeAi();
    ai.failWith = new Error('quota');
    expect(await extractCallbackDetails(ai, secrets, client, ['Vimal'], silentLog)).toBeNull();
    expect(await extractCallbackDetails(new FakeAi(), secrets, makeClient({ aiApiKeyEnc: null }), ['Vimal'], silentLog)).toBeNull();
  });

  it('several answers are read together', async () => {
    const ai = new FakeAi();
    ai.detailsReply = '{"name":"Vimal","organization":"City Hospital","problem":"OPD"}';
    await extractCallbackDetails(ai, secrets, client, ['Vimal', 'City Hospital, OPD'], silentLog);
    expect(ai.calls[0]!.history).toEqual([{ role: 'user', text: 'Vimal\nCity Hospital, OPD' }]);
  });
});

describe('detailLines', () => {
  it('lists only what was given', () => {
    expect(detailLines(null)).toEqual([]);
    expect(detailLines({ name: 'Vimal', organization: null, phone: null, problem: 'OPD' })).toEqual(['Name: Vimal', 'Problem: OPD']);
    expect(detailLines({ name: null, organization: 'Demo Hospital', phone: '9876543210', problem: null })).toEqual([
      'Hospital / company: Demo Hospital',
      'Phone: 9876543210',
    ]);
  });
});

describe('details sent with the call request', () => {
  it('short call requests are not read; longer messages may hold details', () => {
    expect(mayHoldDetails(null)).toBe(false);
    expect(mayHoldDetails('call back please')).toBe(false);
    expect(mayHoldDetails('Vimal Demo Hospital registration')).toBe(true);
  });

  it('two of name, hospital and problem are enough; a phone number alone is not', () => {
    const d = (o: Partial<Record<'name' | 'organization' | 'phone' | 'problem', string>>) => ({
      name: null,
      organization: null,
      phone: null,
      problem: null,
      ...o,
    });
    expect(hasEnoughDetails(null)).toBe(false);
    expect(hasEnoughDetails(d({ name: 'Vimal', organization: 'Demo Hospital' }))).toBe(true);
    expect(hasEnoughDetails(d({ organization: 'Demo Hospital', problem: 'Registration' }))).toBe(true);
    expect(hasEnoughDetails(d({ name: 'Vimal', phone: '9876543210' }))).toBe(false);
    expect(hasEnoughDetails(d({ problem: 'Registration' }))).toBe(false);
  });
});
