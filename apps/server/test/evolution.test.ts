import { afterEach, describe, expect, it, vi } from 'vitest';
import { EvolutionClient, EvolutionError } from '../src/evolution/client.js';
import { silentLog } from './helpers.js';

const conn = { baseUrl: 'https://evo.example.test/', instance: 'vimal test', apiKey: 'k' };

function mockFetch(responses: Array<{ status: number; body?: unknown } | Error>) {
  const calls: { url: string; init: RequestInit }[] = [];
  let i = 0;
  vi.stubGlobal('fetch', async (url: string, init: RequestInit) => {
    calls.push({ url, init });
    const r = responses[Math.min(i++, responses.length - 1)]!;
    if (r instanceof Error) throw r;
    return new Response(r.body === undefined ? '' : JSON.stringify(r.body), { status: r.status });
  });
  return calls;
}

afterEach(() => vi.unstubAllGlobals());

const client = () => new EvolutionClient(silentLog, [1, 1, 1]);

describe('EvolutionClient', () => {
  it('sendText: URL-encodes the instance, sends apikey header and the spec body', async () => {
    const calls = mockFetch([{ status: 201, body: { key: { id: 'BAE5X' } } }]);
    const res = await client().sendText(conn, '919999999999@s.whatsapp.net', 'hello');
    expect(res).toEqual({ messageId: 'BAE5X' });
    expect(calls[0]!.url).toBe('https://evo.example.test/message/sendText/vimal%20test');
    expect((calls[0]!.init.headers as Record<string, string>).apikey).toBe('k');
    expect(JSON.parse(calls[0]!.init.body as string)).toEqual({ number: '919999999999@s.whatsapp.net', text: 'hello' });
  });

  it('retries 3x on 5xx, then succeeds', async () => {
    const calls = mockFetch([{ status: 502 }, { status: 503 }, { status: 500 }, { status: 201, body: { key: { id: 'OK' } } }]);
    await expect(client().sendText(conn, 'x@s.whatsapp.net', 'hi')).resolves.toEqual({ messageId: 'OK' });
    expect(calls).toHaveLength(4);
  });

  it('retries network errors and gives up after 3 retries', async () => {
    const calls = mockFetch([new TypeError('fetch failed')]);
    await expect(client().sendText(conn, 'x@s.whatsapp.net', 'hi')).rejects.toThrow(/Network error/);
    expect(calls).toHaveLength(4);
  });

  it('does not retry 4xx; 401 explains the wrong key', async () => {
    const calls = mockFetch([{ status: 401, body: { error: 'Unauthorized' } }]);
    const err = await client().sendText(conn, 'x@s.whatsapp.net', 'hi').catch((e: unknown) => e);
    expect(err).toBeInstanceOf(EvolutionError);
    expect((err as EvolutionError).status).toBe(401);
    expect((err as Error).message).toMatch(/wrong Evolution API key/);
    expect(calls).toHaveLength(1);
  });

  it('404 on /manager explains the wrong base URL', async () => {
    mockFetch([{ status: 404, body: { message: 'Cannot POST /manager/message/sendText/vimal%20test' } }]);
    await expect(client().sendText(conn, 'x@s.whatsapp.net', 'hi')).rejects.toThrow(/must not end with \/manager/);
  });

  it('a 2xx with a non-JSON body is success (never re-sent)', async () => {
    vi.stubGlobal('fetch', async () => new Response('OK', { status: 200 }));
    await expect(client().sendText(conn, 'x@s.whatsapp.net', 'hi')).resolves.toEqual({ messageId: null });
  });

  it('sendPresence sends composing with a delay and is not retried', async () => {
    const calls = mockFetch([{ status: 500 }]);
    await expect(client().sendPresence(conn, 'x@s.whatsapp.net', 1500)).rejects.toThrow();
    expect(calls).toHaveLength(1);
    expect(calls[0]!.url).toBe('https://evo.example.test/chat/sendPresence/vimal%20test');
    expect(JSON.parse(calls[0]!.init.body as string)).toEqual({ number: 'x@s.whatsapp.net', presence: 'composing', delay: 1500 });
  });

  it('setWebhook: MESSAGES_UPSERT only, byEvents false, base64 false', async () => {
    const calls = mockFetch([{ status: 201, body: {} }]);
    await client().setWebhook(conn, 'https://bot.example.test/webhook/evolution/hd/abc');
    expect(calls[0]!.url).toBe('https://evo.example.test/webhook/set/vimal%20test');
    expect(JSON.parse(calls[0]!.init.body as string)).toEqual({
      webhook: { enabled: true, url: 'https://bot.example.test/webhook/evolution/hd/abc', byEvents: false, base64: false, events: ['MESSAGES_UPSERT'] },
    });
  });

  it('connectionState reads instance.state', async () => {
    const calls = mockFetch([{ status: 200, body: { instance: { instanceName: 'vimal test', state: 'open' } } }]);
    await expect(client().connectionState(conn)).resolves.toMatchObject({ state: 'open' });
    expect(calls[0]!.init.method).toBe('GET');
    expect(calls[0]!.url).toBe('https://evo.example.test/instance/connectionState/vimal%20test');
  });
});
