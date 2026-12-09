import { describe, expect, it } from 'vitest';
import { detailLines, extractCallbackDetails, parseCallbackDetails } from '../src/bot/callback.js';
import { FakeAi, makeClient, secrets, silentLog } from './helpers.js';

describe('parseCallbackDetails', () => {
  it('reads plain JSON, fenced JSON and JSON with text around it', () => {
    const want = { name: 'Vimal', organization: 'City Hospital', problem: 'OPD time' };
    expect(parseCallbackDetails('{"name":"Vimal","organization":"City Hospital","problem":"OPD time"}')).toEqual(want);
    expect(parseCallbackDetails('```json\n{"name": "Vimal", "organization": "City Hospital", "problem": "OPD time"}\n```')).toEqual(want);
    expect(parseCallbackDetails('Here you go: {"name":"Vimal","hospital":"City Hospital","problem":"OPD time"} Thanks')).toEqual(want);
  });

  it('missing, empty and "null"-like values become null; whitespace is tidied', () => {
    expect(parseCallbackDetails('{"name": "  Gita \\n Sharma ","organization": "null", "problem": ""}')).toEqual({
      name: 'Gita Sharma',
      organization: null,
      problem: null,
    });
    expect(parseCallbackDetails('{"name": 42}')).toEqual({ name: null, organization: null, problem: null });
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
    expect(detailLines({ name: 'Vimal', organization: null, problem: 'OPD' })).toEqual(['Name: Vimal', 'Problem: OPD']);
  });
});
