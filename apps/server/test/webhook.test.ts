import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { FastifyInstance } from 'fastify';
import { buildApp } from '../src/app.js';
import { SessionService } from '../src/auth/session.js';
import { BotProcessor } from '../src/bot/processor.js';
import type { AppConfig } from '../src/config.js';
import type { AppContext } from '../src/context.js';
import { CrmLeads } from '../src/crm/leads.js';
import type { Db } from '../src/db.js';
import { EventBus } from '../src/events.js';
import { FakeAi, FakeCrm, FakeEvolution, makeClient, MemoryStore, secrets, silentLog, testConfig, upsert } from './helpers.js';

let app: FastifyInstance;
let store: MemoryStore;
let evo: FakeEvolution;
let processor: BotProcessor;
let client = makeClient();

beforeEach(async () => {
  client = makeClient();
  store = new MemoryStore();
  evo = new FakeEvolution();
  processor = new BotProcessor({ store, evolution: evo, ai: new FakeAi(), secrets, log: silentLog, config: testConfig });
  const db = {
    client: { findUnique: async ({ where }: { where: { slug: string } }) => (where.slug === client.slug ? client : null) },
    $queryRaw: async () => [{ ok: 1 }],
  } as unknown as Db;
  const ctx: AppContext = {
    config: {} as AppConfig,
    db,
    log: silentLog,
    secrets,
    sessions: new SessionService(db, false),
    evolution: evo,
    ai: new FakeAi(),
    events: new EventBus(),
    processor,
    crm: new FakeCrm(),
    crmLeads: new CrmLeads({ crm: new FakeCrm(), secrets, store, log: silentLog }),
  };
  app = await buildApp(ctx);
});

afterEach(async () => {
  await app.close();
});

const post = (url: string, payload: unknown) => app.inject({ method: 'POST', url, payload: payload as object });

describe('POST /webhook/evolution/:clientSlug/:webhookSecret', () => {
  it('200 immediately, then replies in the background', async () => {
    const res = await post('/webhook/evolution/humara-doctor/s3cret', upsert({ text: 'hi' }));
    expect(res.statusCode).toBe(200);
    expect(res.json()).toEqual({ ok: true });
    await new Promise((r) => setImmediate(r));
    await processor.idle();
    expect(evo.sent).toHaveLength(1);
  });

  it('404 for a wrong secret', async () => {
    const res = await post('/webhook/evolution/humara-doctor/wrong', upsert({ text: 'hi' }));
    expect(res.statusCode).toBe(404);
    await processor.idle();
    expect(store.messages).toHaveLength(0);
  });

  it('404 for an unknown client', async () => {
    expect((await post('/webhook/evolution/nobody/s3cret', upsert({ text: 'hi' }))).statusCode).toBe(404);
  });

  it('200 but ignored for a disabled client', async () => {
    client = makeClient({ isActive: false });
    const res = await post('/webhook/evolution/humara-doctor/s3cret', upsert({ text: 'hi' }));
    expect(res.statusCode).toBe(200);
    await new Promise((r) => setImmediate(r));
    await processor.idle();
    expect(store.messages).toHaveLength(0);
  });

  it('200 for events we do not process (no error loops in Evolution)', async () => {
    const res = await post('/webhook/evolution/humara-doctor/s3cret', { event: 'connection.update', data: { state: 'open' } });
    expect(res.statusCode).toBe(200);
  });

  it('healthz', async () => {
    const res = await app.inject({ method: 'GET', url: '/healthz' });
    expect(res.json()).toEqual({ ok: true });
  });
});
