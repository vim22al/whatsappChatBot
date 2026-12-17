/**
 * AI provider adapters: the exact request each provider gets, and how answers and errors come
 * back. fetch is faked (the Anthropic and Gemini SDKs use it too): nothing leaves the machine.
 */
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { AiRequest } from '../src/bot/ai.js';
import { isTransientAiError, ProviderReplier } from '../src/bot/providers/index.js';

interface Captured {
  url: string;
  headers: Record<string, string>;
  body: Record<string, unknown>;
}

function fakeFetch(respond: (c: Captured) => { status?: number; json: unknown } | 'hang') {
  const calls: Captured[] = [];
  const fn = vi.fn(async (input: string | URL | Request, init?: RequestInit) => {
    const url = input instanceof Request ? input.url : String(input);
    const rawHeaders = new Headers(input instanceof Request ? input.headers : init?.headers);
    const headers: Record<string, string> = {};
    rawHeaders.forEach((v, k) => (headers[k] = v));
    const text = input instanceof Request ? await input.text() : String(init?.body ?? '');
    const captured = { url, headers, body: text ? (JSON.parse(text) as Record<string, unknown>) : {} };
    calls.push(captured);
    const out = respond(captured);
    if (out === 'hang') {
      return new Promise<Response>((_, reject) => {
        init?.signal?.addEventListener('abort', () => reject(new DOMException('aborted', 'AbortError')));
      });
    }
    return new Response(JSON.stringify(out.json), { status: out.status ?? 200, headers: { 'content-type': 'application/json' } });
  });
  vi.stubGlobal('fetch', fn);
  return calls;
}

const base: Omit<AiRequest, 'provider' | 'model'> = {
  apiKey: 'secret-key-1',
  baseUrl: null,
  systemPrompt: 'You are the clinic assistant.',
  history: [
    { role: 'model', text: 'dropped: a leading bot turn' },
    { role: 'user', text: 'hi' },
    { role: 'model', text: 'Hello! How can I help?' },
    { role: 'user', text: 'Timings?' },
  ],
};

const openAiAnswer = (text: string) => ({ choices: [{ message: { content: text }, finish_reason: 'stop' }] });
const replier = new ProviderReplier(2_000);

afterEach(() => vi.unstubAllGlobals());

describe('OpenAI-compatible (OpenAI, xAI, custom)', () => {
  it('OpenAI reasoning model: no temperature, max_completion_tokens, low reasoning effort', async () => {
    const calls = fakeFetch(() => ({ json: openAiAnswer('**Open** 9 to 5') }));
    const text = await replier.generate({ ...base, provider: 'openai', model: 'gpt-6-luna' });
    expect(text).toBe('*Open* 9 to 5'); // WhatsApp formatting
    const c = calls[0]!;
    expect(c.url).toBe('https://api.openai.com/v1/chat/completions');
    expect(c.headers.authorization).toBe('Bearer secret-key-1');
    expect(c.body).toMatchObject({ model: 'gpt-6-luna', max_completion_tokens: 4096, reasoning_effort: 'low' });
    expect(c.body).not.toHaveProperty('temperature');
    expect(c.body.messages).toEqual([
      { role: 'system', content: 'You are the clinic assistant.' },
      { role: 'user', content: 'hi' },
      { role: 'assistant', content: 'Hello! How can I help?' },
      { role: 'user', content: 'Timings?' },
    ]);
  });

  it('OpenAI non-reasoning model keeps temperature and the short cap', async () => {
    const calls = fakeFetch(() => ({ json: openAiAnswer('ok') }));
    await replier.generate({ ...base, provider: 'openai', model: 'gpt-4.1-mini' });
    expect(calls[0]!.body).toMatchObject({ temperature: 0.4, max_completion_tokens: 800 });
    expect(calls[0]!.body).not.toHaveProperty('reasoning_effort');
  });

  it('xAI goes to api.x.ai; custom goes to the stored base URL', async () => {
    const calls = fakeFetch(() => ({ json: openAiAnswer('ok') }));
    await replier.generate({ ...base, provider: 'xai', model: 'grok-4.3' });
    await replier.generate({ ...base, provider: 'custom', model: 'deepseek-chat', baseUrl: 'https://api.deepseek.com/v1/' });
    expect(calls.map((c) => c.url)).toEqual(['https://api.x.ai/v1/chat/completions', 'https://api.deepseek.com/v1/chat/completions']);
    expect(calls[1]!.body).toMatchObject({ max_tokens: 4096, temperature: 0.4 });
  });

  it('provider errors come back readable, without the key', async () => {
    fakeFetch(() => ({ status: 401, json: { error: { message: 'Incorrect API key provided.' } } }));
    const err = await replier.generate({ ...base, provider: 'openai', model: 'gpt-6-luna' }).catch((e: Error) => e);
    expect((err as Error).message).toBe('OpenAI 401: Incorrect API key provided.');
    expect((err as Error).message).not.toContain('secret-key-1');
  });

  it('empty answer and timeout are errors (the bot then sends the fallback)', async () => {
    fakeFetch(() => ({ json: { choices: [{ message: { content: '' }, finish_reason: 'length' }] } }));
    await expect(replier.generate({ ...base, provider: 'xai', model: 'grok-4.3' })).rejects.toThrow(/finish_reason: length/);
    fakeFetch(() => 'hang');
    await expect(new ProviderReplier(50).generate({ ...base, provider: 'openai', model: 'gpt-6-luna' })).rejects.toThrow(
      'AI timeout after 50 ms',
    );
  });
});

describe('Anthropic (official SDK)', () => {
  const message = (over: Record<string, unknown> = {}) => ({
    id: 'msg_1',
    type: 'message',
    role: 'assistant',
    model: 'claude-haiku-5-5',
    content: [{ type: 'text', text: 'We are open 9 to 5.' }],
    stop_reason: 'end_turn',
    stop_sequence: null,
    usage: { input_tokens: 10, output_tokens: 5 },
    ...over,
  });

  it('sends system + messages with the key, low effort and no temperature', async () => {
    const calls = fakeFetch(() => ({ json: message() }));
    const text = await replier.generate({ ...base, provider: 'anthropic', model: 'claude-haiku-5-5' });
    expect(text).toBe('We are open 9 to 5.');
    const c = calls[0]!;
    expect(c.url).toBe('https://api.anthropic.com/v1/messages');
    // SDK 1.x sends the API key as a bearer token
    expect(c.headers.authorization).toBe('Bearer secret-key-1');
    expect(c.body).toMatchObject({
      model: 'claude-haiku-5-5',
      max_tokens: 4096,
      system: 'You are the clinic assistant.',
      output_config: { effort: 'low' },
      messages: [
        { role: 'user', content: 'hi' },
        { role: 'assistant', content: 'Hello! How can I help?' },
        { role: 'user', content: 'Timings?' },
      ],
    });
    expect(c.body).not.toHaveProperty('temperature');
  });

  it('older models without effort support get no output_config', async () => {
    const calls = fakeFetch(() => ({ json: message() }));
    await replier.generate({ ...base, provider: 'anthropic', model: 'claude-haiku-4-5' });
    expect(calls[0]!.body).not.toHaveProperty('output_config');
  });

  it('refusal and a bad key become clear errors', async () => {
    fakeFetch(() => ({ json: message({ content: [], stop_reason: 'refusal', stop_details: { type: 'refusal', category: null } }) }));
    await expect(replier.generate({ ...base, provider: 'anthropic', model: 'claude-haiku-5-5' })).rejects.toThrow(/declined/);
    fakeFetch(() => ({ status: 401, json: { type: 'error', error: { type: 'authentication_error', message: 'invalid x-api-key' } } }));
    await expect(replier.generate({ ...base, provider: 'anthropic', model: 'claude-haiku-5-5' })).rejects.toThrow(
      'Anthropic 401: the API key is not valid',
    );
  });
});

describe('Gemini (official SDK)', () => {
  it('Gemini 3+ gets a low thinking level and the key header', async () => {
    const calls = fakeFetch(() => ({
      json: { candidates: [{ content: { role: 'model', parts: [{ text: 'Hello' }] }, finishReason: 'STOP' }] },
    }));
    expect(await replier.generate({ ...base, provider: 'gemini', model: 'gemini-3.8-flash' })).toBe('Hello');
    const c = calls[0]!;
    expect(c.url).toContain('models/gemini-3.8-flash:generateContent');
    expect(c.headers['x-goog-api-key']).toBe('secret-key-1');
    expect(c.body).toMatchObject({ generationConfig: { thinkingConfig: { thinkingLevel: 'LOW' }, maxOutputTokens: 4096 } });
    expect((c.body.contents as unknown[]).length).toBe(3);
  });
});

describe('before any request', () => {
  it('no key or no customer message -> error, no request', async () => {
    const calls = fakeFetch(() => ({ json: openAiAnswer('x') }));
    await expect(replier.generate({ ...base, provider: 'openai', model: 'gpt-6-luna', apiKey: '' })).rejects.toThrow(
      'No API key saved for OpenAI',
    );
    await expect(
      replier.generate({ ...base, provider: 'openai', model: 'gpt-6-luna', history: [{ role: 'model', text: 'hi' }] }),
    ).rejects.toThrow('No customer message');
    expect(calls).toHaveLength(0);
  });
});

describe('one retry when the provider is busy', () => {
  const quick = new ProviderReplier(2_000, { retryDelayMs: 10, minAttemptMs: 100 });
  const geminiBusy = {
    status: 503,
    json: { error: { code: 503, message: 'This model is currently experiencing high demand.', status: 'UNAVAILABLE' } },
  };
  const geminiAnswer = { json: { candidates: [{ content: { role: 'model', parts: [{ text: 'Steps: open Doctors' }] }, finishReason: 'STOP' }] } };

  it('Gemini 503 "high demand", then an answer -> the answer', async () => {
    let n = 0;
    const calls = fakeFetch(() => (n++ === 0 ? geminiBusy : geminiAnswer));
    expect(await quick.generate({ ...base, provider: 'gemini', model: 'gemini-3.5-flash-lite' })).toBe('Steps: open Doctors');
    expect(calls).toHaveLength(2);
  });

  it('busy twice -> the error, marked as tried twice', async () => {
    const calls = fakeFetch(() => ({ status: 503, json: { error: { message: 'Service unavailable' } } }));
    await expect(quick.generate({ ...base, provider: 'openai', model: 'gpt-6-luna' })).rejects.toThrow(
      'OpenAI 503: Service unavailable (tried twice)',
    );
    expect(calls).toHaveLength(2);
  });

  it('Anthropic overloaded (529) and rate limits (429) are retried, without the SDK retrying as well', async () => {
    let n = 0;
    const calls = fakeFetch(() =>
      n++ === 0
        ? { status: 529, json: { type: 'error', error: { type: 'overloaded_error', message: 'Overloaded' } } }
        : {
            json: {
              id: 'msg_1',
              type: 'message',
              role: 'assistant',
              model: 'claude-haiku-5-5',
              content: [{ type: 'text', text: 'Hello' }],
              stop_reason: 'end_turn',
              stop_sequence: null,
              usage: { input_tokens: 1, output_tokens: 1 },
            },
          },
    );
    expect(await quick.generate({ ...base, provider: 'anthropic', model: 'claude-haiku-5-5' })).toBe('Hello');
    expect(calls).toHaveLength(2);

    const limited = fakeFetch(() => ({ status: 429, json: { type: 'error', error: { type: 'rate_limit_error', message: 'slow down' } } }));
    await expect(quick.generate({ ...base, provider: 'anthropic', model: 'claude-haiku-5-5' })).rejects.toThrow(/429.*tried twice/);
    expect(limited).toHaveLength(2);
  });

  it('a bad key, an unknown model or an empty answer is not retried', async () => {
    const bad = fakeFetch(() => ({ status: 401, json: { error: { message: 'Incorrect API key provided.' } } }));
    await expect(quick.generate({ ...base, provider: 'openai', model: 'gpt-6-luna' })).rejects.toThrow('OpenAI 401');
    expect(bad).toHaveLength(1);
    const missing = fakeFetch(() => ({ status: 404, json: { error: { code: 404, message: 'model not found', status: 'NOT_FOUND' } } }));
    await expect(quick.generate({ ...base, provider: 'gemini', model: 'gemini-0' })).rejects.toThrow();
    expect(missing).toHaveLength(1);
    const empty = fakeFetch(() => ({ json: { choices: [{ message: { content: '' }, finish_reason: 'length' }] } }));
    await expect(quick.generate({ ...base, provider: 'xai', model: 'grok-4.3' })).rejects.toThrow(/finish_reason/);
    expect(empty).toHaveLength(1);
  });

  it('busy main model -> the backup model answers at once, with the same key', async () => {
    const calls = fakeFetch((c) => (c.url.includes('gemini-3.5-flash-lite') ? geminiBusy : geminiAnswer));
    const warn = vi.fn();
    const slowRetry = new ProviderReplier(5_000, { retryDelayMs: 2_000, minAttemptMs: 100, log: { warn } });
    const started = Date.now();
    expect(
      await slowRetry.generate({ ...base, provider: 'gemini', model: 'gemini-3.5-flash-lite', backupModel: 'gemini-3.8-flash' }),
    ).toBe('Steps: open Doctors');
    // No pause before another model
    expect(Date.now() - started).toBeLessThan(2_000);
    expect(calls.map((c) => /models\/([^:]+):/.exec(c.url)?.[1])).toEqual(['gemini-3.5-flash-lite', 'gemini-3.8-flash']);
    expect(calls[1]!.headers['x-goog-api-key']).toBe('secret-key-1');
    expect(calls[1]!.body).toMatchObject({ generationConfig: { thinkingConfig: { thinkingLevel: 'LOW' } } });
    expect(warn).toHaveBeenCalledWith(
      expect.objectContaining({ model: 'gemini-3.5-flash-lite', backupModel: 'gemini-3.8-flash', err: expect.stringMatching(/high demand/) }),
      'AI model busy, trying the backup model',
    );
  });

  it('main and backup model both busy -> both errors in the message', async () => {
    const calls = fakeFetch(() => geminiBusy);
    await expect(
      quick.generate({ ...base, provider: 'gemini', model: 'gemini-3.5-flash-lite', backupModel: 'gemini-3.8-flash' }),
    ).rejects.toThrow(/^Main model gemini-3\.5-flash-lite: .*high demand.* Backup model gemini-3\.8-flash: .*high demand/);
    expect(calls).toHaveLength(2);
  });

  it('a bad key is not tried on the backup model; a backup equal to the main model counts as none', async () => {
    const bad = fakeFetch(() => ({ status: 400, json: { error: { code: 400, message: 'API key not valid', status: 'INVALID_ARGUMENT' } } }));
    await expect(
      quick.generate({ ...base, provider: 'gemini', model: 'gemini-3.5-flash-lite', backupModel: 'gemini-3.8-flash' }),
    ).rejects.toThrow(/API key not valid/);
    expect(bad).toHaveLength(1);
    const same = fakeFetch(() => geminiBusy);
    await expect(
      quick.generate({ ...base, provider: 'gemini', model: 'gemini-3.5-flash-lite', backupModel: ' gemini-3.5-flash-lite ' }),
    ).rejects.toThrow(/tried twice/);
    expect(same).toHaveLength(2);
  });

  it('no second try when the overall timeout would not leave enough time', async () => {
    const calls = fakeFetch(() => geminiBusy);
    const tight = new ProviderReplier(2_000, { retryDelayMs: 10, minAttemptMs: 5_000 });
    await expect(tight.generate({ ...base, provider: 'gemini', model: 'gemini-3.5-flash-lite' })).rejects.toThrow(/high demand/);
    expect(calls).toHaveLength(1);
  });
});

describe('isTransientAiError', () => {
  it.each([
    [{ status: 503 }, true],
    [{ status: 400 }, false],
    [new Error('OpenAI 429: Rate limit reached'), true],
    [new Error('xAI (Grok) 502: Bad gateway'), true],
    [new Error('Other (OpenAI-compatible) 500: oops'), true],
    [new Error('Anthropic 404: model "x" not found'), false],
    [new Error('{"error":{"code":503,"message":"high demand","status":"UNAVAILABLE"}}'), true],
    [new Error('fetch failed'), true],
    [new Error('Empty AI response (finish_reason: length)'), false],
    [new Error('AI timeout after 20000 ms'), false],
  ])('%s -> %s', (err, want) => {
    expect(isTransientAiError(err)).toBe(want);
  });
});
