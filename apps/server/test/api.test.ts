/**
 * Dashboard API + database integration tests on a real PostgreSQL (PGlite).
 * Evolution and the AI providers are faked: nothing leaves the machine.
 */
import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { randomBytes } from 'node:crypto';
import type { FastifyInstance } from 'fastify';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { buildApp } from '../src/app.js';
import { hashPassword } from '../src/auth/password.js';
import { SessionService } from '../src/auth/session.js';
import { sweepCallbacks } from '../src/bot/callback-sweeper.js';
import { BotProcessor } from '../src/bot/processor.js';
import { PrismaBotStore } from '../src/bot/store.js';
import { loadConfig } from '../src/config.js';
import type { AppContext } from '../src/context.js';
import { CrmLeads } from '../src/crm/leads.js';
import { CrmError } from '../src/crm/perfex.js';
import { EventBus } from '../src/events.js';
import { SecretBox } from '../src/lib/crypto.js';
import { FakeAi, FakeCrm, FakeEvolution, makeClient, n8n, silentLog, testConfig, upsert } from './helpers.js';
import { startTestDb, type TestDb } from './pg.js';

const PASSWORD = 'correct horse battery';
const key = randomBytes(32).toString('base64');
const secrets = new SecretBox(key);

let t: TestDb;
let evo: FakeEvolution;
let ai: FakeAi;
let crm: FakeCrm;
let ctx: AppContext;
let app: FastifyInstance;
let hdId: string;
let otherId: string;

async function makeApp(webDir: string | null = null): Promise<FastifyInstance> {
  return buildApp(ctx, { webDir });
}

beforeAll(async () => {
  t = await startTestDb();
  const config = loadConfig({
    DATABASE_URL: t.url,
    APP_ENCRYPTION_KEY: key,
    PUBLIC_BASE_URL: 'https://bot.example.test/',
  });
  evo = new FakeEvolution();
  ai = new FakeAi();
  crm = new FakeCrm();
  const store = new PrismaBotStore(t.db);
  const crmLeads = new CrmLeads({ crm, secrets, store, log: silentLog });
  ctx = {
    config,
    db: t.db,
    log: silentLog,
    secrets,
    sessions: new SessionService(t.db, true),
    evolution: evo,
    ai,
    events: new EventBus(),
    processor: new BotProcessor({ store, evolution: evo, ai, secrets, crmLeads, log: silentLog, config: testConfig }),
    crm,
    crmLeads,
  };

  const hd = makeClient();
  const created = await t.db.client.create({
    data: {
      name: hd.name,
      slug: hd.slug,
      evolutionUrl: hd.evolutionUrl,
      instanceName: hd.instanceName,
      evolutionApiKeyEnc: secrets.encrypt('instance-key-hd'),
      webhookSecretEnc: secrets.encrypt('hd-secret'),
      aiProvider: 'anthropic',
      aiModel: 'claude-haiku-5-5',
      aiApiKeyEnc: secrets.encrypt('ai-key-hd'),
      isHealthcare: true,
      welcomeMenu: hd.welcomeMenu,
      greetingKeywords: hd.greetingKeywords,
      handoffKeywords: hd.handoffKeywords,
      handoffReply: hd.handoffReply,
      fallbackReply: hd.fallbackReply,
      systemPrompt: hd.systemPrompt,
      knowledgeBase: hd.knowledgeBase,
      menuItems: { create: hd.menuItems.map(({ key, title, reply, sortOrder }) => ({ key, title, reply, sortOrder })) },
    },
  });
  hdId = created.id;
  otherId = (
    await t.db.client.create({
      data: { name: 'Other', slug: 'other', evolutionUrl: 'https://evo.example.test', instanceName: 'other', webhookSecretEnc: secrets.encrypt('o') },
    })
  ).id;

  const passwordHash = await hashPassword(PASSWORD);
  await t.db.user.createMany({
    data: [
      { email: 'boss@avp.test', passwordHash, role: 'superadmin' },
      { email: 'hd-admin@avp.test', passwordHash, role: 'client_admin', clientId: hdId },
      { email: 'hd-agent@avp.test', passwordHash, role: 'agent', clientId: hdId },
      { email: 'disabled@avp.test', passwordHash, role: 'superadmin', isActive: false },
    ],
  });
  app = await makeApp();
}, 60_000);

afterAll(async () => {
  await app?.close();
  await t?.stop();
});

beforeEach(() => {
  evo.sent = [];
  evo.webhooks = [];
  evo.failWith = null;
  ai.calls = [];
  ai.failWith = null;
});

async function login(email: string, password = PASSWORD, on: FastifyInstance = app) {
  const res = await on.inject({ method: 'POST', url: '/api/auth/login', payload: { email, password } });
  const c = res.cookies.find((x) => x.name === 'avp_sid');
  return { res, cookie: c ? `avp_sid=${c.value}` : '', raw: c };
}

const cookies = new Map<string, string>();

/** Request helper for a logged-in user (one login per user, so the login rate limit is not hit). */
async function as(email: string) {
  let cookie = cookies.get(email);
  if (!cookie) {
    cookie = (await login(email)).cookie;
    cookies.set(email, cookie);
  }
  return (method: 'GET' | 'POST' | 'PUT' | 'PATCH', url: string, payload?: unknown) =>
    app.inject({ method, url, payload: payload as object | undefined, headers: { cookie } });
}

describe('auth', () => {
  it('rejects a wrong password and unknown emails with the same message', async () => {
    const a = await login('boss@avp.test', 'wrong-password');
    const b = await login('nobody@avp.test');
    expect(a.res.statusCode).toBe(401);
    expect(b.res.statusCode).toBe(401);
    expect(a.res.json()).toEqual(b.res.json());
  });

  it('rejects a disabled user', async () => {
    expect((await login('disabled@avp.test')).res.statusCode).toBe(401);
  });

  it('logs in with an httpOnly, secure, SameSite=Strict cookie; only a hash is stored', async () => {
    const { res, raw } = await login('boss@avp.test');
    expect(res.statusCode).toBe(200);
    expect(res.json().user).toMatchObject({ email: 'boss@avp.test', role: 'superadmin' });
    expect(raw).toMatchObject({ httpOnly: true, secure: true, sameSite: 'Strict', path: '/' });
    const sessions = await t.db.session.findMany();
    expect(sessions.some((s) => s.id === raw!.value)).toBe(false);
    expect(sessions[0]!.id).toMatch(/^[a-f0-9]{64}$/);
  });

  it('me, logout, and the session is gone afterwards', async () => {
    const { cookie } = await login('boss@avp.test');
    const me = await app.inject({ method: 'GET', url: '/api/auth/me', headers: { cookie } });
    // "Other" has no AI key yet: the dashboard warns about it
    expect(me.json()).toMatchObject({ user: { role: 'superadmin' }, app: { dryRun: false, aiMissing: ['Other'] } });
    const hdMe = await (await as('hd-admin@avp.test'))('GET', '/api/auth/me');
    expect(hdMe.json().app.aiMissing).toEqual([]);
    await app.inject({ method: 'POST', url: '/api/auth/logout', headers: { cookie } });
    expect((await app.inject({ method: 'GET', url: '/api/auth/me', headers: { cookie } })).statusCode).toBe(401);
  });

  it('401 without a cookie, 401 with a forged cookie', async () => {
    expect((await app.inject({ method: 'GET', url: '/api/clients' })).statusCode).toBe(401);
    expect((await app.inject({ method: 'GET', url: '/api/clients', headers: { cookie: 'avp_sid=forged' } })).statusCode).toBe(401);
  });

  it('rate limits login attempts per IP + email', async () => {
    const limited = await makeApp();
    const codes: number[] = [];
    for (let i = 0; i < 11; i++) codes.push((await login('boss@avp.test', 'wrong', limited)).res.statusCode);
    expect(codes.slice(0, 10).every((c) => c === 401)).toBe(true);
    expect(codes[10]).toBe(429);
    // another account from the same IP is not locked out
    expect((await login('hd-admin@avp.test', PASSWORD, limited)).res.statusCode).toBe(200);
    await limited.close();
  });

  it('writes audit rows for logins', async () => {
    const actions = (await t.db.auditLog.findMany()).map((a) => a.action);
    expect(actions).toContain('login');
    expect(actions).toContain('login.failed');
  });
});

describe('roles', () => {
  it('client_admin sees only their own client and cannot open client settings', async () => {
    const req = await as('hd-admin@avp.test');
    const list = (await req('GET', '/api/clients')).json();
    expect(list.clients).toHaveLength(1);
    expect(list.clients[0]).toEqual({ id: hdId, name: 'Humara Doctor', slug: 'humara-doctor', botEnabled: true, isActive: true });
    expect((await req('GET', `/api/clients/${hdId}`)).statusCode).toBe(403);
    expect((await req('POST', '/api/clients', {})).statusCode).toBe(403);
    expect((await req('GET', `/api/clients/${otherId}/bot`)).statusCode).toBe(403);
    expect((await req('GET', `/api/clients/${hdId}/bot`)).statusCode).toBe(200);
  });

  it('agent cannot open bot settings or the test chat', async () => {
    const req = await as('hd-agent@avp.test');
    expect((await req('GET', `/api/clients/${hdId}/bot`)).statusCode).toBe(403);
    expect((await req('POST', `/api/clients/${hdId}/test-chat`, {})).statusCode).toBe(403);
  });
});

describe('clients (superadmin)', () => {
  it('lists clients with the webhook URL and without secrets', async () => {
    const req = await as('boss@avp.test');
    const res = await req('GET', '/api/clients');
    const hd = res.json().clients.find((c: { slug: string }) => c.slug === 'humara-doctor');
    expect(hd).toMatchObject({ hasApiKey: true, webhookUrl: 'https://bot.example.test/webhook/evolution/humara-doctor/hd-secret' });
    expect(hd).toMatchObject({ aiProvider: 'anthropic', aiModel: 'claude-haiku-5-5', hasAiKey: true });
    expect(res.body).not.toContain('instance-key-hd');
    expect(res.body).not.toContain('ai-key-hd');
    expect(res.body).not.toContain('evolutionApiKeyEnc');
    expect(res.body).not.toContain('aiApiKeyEnc');
  });

  it('creates a client: encrypted key, random webhook secret, default keywords', async () => {
    const req = await as('boss@avp.test');
    const res = await req('POST', '/api/clients', {
      name: 'City Clinic',
      slug: 'City-Clinic',
      evolutionUrl: 'https://evo.avptechsolution.com/',
      instanceName: 'city clinic',
      apiKey: 'city-key-123',
      adminPhone: '+91 98765 43210',
    });
    expect(res.statusCode).toBe(201);
    const c = res.json().client;
    expect(c).toMatchObject({ slug: 'city-clinic', evolutionUrl: 'https://evo.avptechsolution.com', adminPhone: '919876543210', hasApiKey: true, aiProvider: 'gemini', aiModel: 'gemini-3.5-flash-lite', hasAiKey: false });
    expect(c.webhookUrl).toMatch(/^https:\/\/bot\.example\.test\/webhook\/evolution\/city-clinic\/[\w-]{32}$/);
    const row = await t.db.client.findUniqueOrThrow({ where: { id: c.id } });
    expect(row.evolutionApiKeyEnc).not.toContain('city-key-123');
    expect(secrets.decrypt(row.evolutionApiKeyEnc!)).toBe('city-key-123');
    expect(row.greetingKeywords).toContain('namaste');
    expect(row.welcomeMenu).toContain('{{menu}}');
  });

  it('validates: duplicate slug 409, /manager URL 400, bad slug 400', async () => {
    const req = await as('boss@avp.test');
    const base = { name: 'X', evolutionUrl: 'https://evo.example.test', instanceName: 'x' };
    expect((await req('POST', '/api/clients', { ...base, slug: 'humara-doctor' })).statusCode).toBe(409);
    const manager = await req('POST', '/api/clients', { ...base, slug: 'x1', evolutionUrl: 'https://evo.avptechsolution.com/manager' });
    expect(manager.statusCode).toBe(400);
    expect(manager.json().error).toMatch(/without \/manager/);
    expect((await req('POST', '/api/clients', { ...base, slug: 'has space' })).statusCode).toBe(400);
  });

  it('PATCH: an empty apiKey keeps the stored key; a new one replaces it', async () => {
    const req = await as('boss@avp.test');
    await req('PATCH', `/api/clients/${otherId}`, { apiKey: 'first-key' });
    await req('PATCH', `/api/clients/${otherId}`, { apiKey: '', name: 'Other Renamed', botEnabled: false });
    const row = await t.db.client.findUniqueOrThrow({ where: { id: otherId } });
    expect(secrets.decrypt(row.evolutionApiKeyEnc!)).toBe('first-key');
    expect(row).toMatchObject({ name: 'Other Renamed', botEnabled: false });
  });

  it('AI settings: provider default model, encrypted write-only key, custom needs a base URL', async () => {
    const req = await as('boss@avp.test');
    const base = { name: 'AI Co', evolutionUrl: 'https://evo.example.test', instanceName: 'ai' };
    const created = await req('POST', '/api/clients', { ...base, slug: 'ai-co', aiProvider: 'openai', aiApiKey: 'sk-openai-123' });
    expect(created.statusCode).toBe(201);
    expect(created.json().client).toMatchObject({
      aiProvider: 'openai',
      aiModel: 'gpt-6-luna',
      aiBackupModel: null,
      aiBaseUrl: null,
      hasAiKey: true,
    });
    expect(created.body).not.toContain('sk-openai-123');
    const id = created.json().client.id;
    const row = await t.db.client.findUniqueOrThrow({ where: { id } });
    expect(row.aiApiKeyEnc).not.toContain('sk-openai-123');
    expect(secrets.decrypt(row.aiApiKeyEnc!)).toBe('sk-openai-123');

    // custom without a base URL -> field error
    const noUrl = await req('POST', '/api/clients', { ...base, slug: 'ai-co-2', aiProvider: 'custom', aiModel: 'deepseek-chat' });
    expect(noUrl.statusCode).toBe(400);
    expect(noUrl.json().details).toEqual([{ path: 'aiBaseUrl', message: expect.stringMatching(/base URL/) }]);

    // switching provider needs a key for the new provider (the saved one is for OpenAI)
    const noKey = await req('PATCH', `/api/clients/${id}`, { aiProvider: 'anthropic' });
    expect(noKey.statusCode).toBe(400);
    expect(noKey.json().details[0]).toMatchObject({ path: 'aiApiKey', message: expect.stringMatching(/saved key is for OpenAI/) });

    // custom + base URL (a pasted /chat/completions is trimmed), key replaced, model given
    const custom = await req('PATCH', `/api/clients/${id}`, {
      aiProvider: 'custom',
      aiModel: 'meta-llama/llama-4-maverick:free',
      aiApiKey: 'or-key-456',
      aiBaseUrl: 'https://openrouter.ai/api/v1/chat/completions',
    });
    expect(custom.statusCode).toBe(200);
    expect(custom.json().client).toMatchObject({ aiProvider: 'custom', aiModel: 'meta-llama/llama-4-maverick:free', aiBaseUrl: 'https://openrouter.ai/api/v1' });
    expect(secrets.decrypt((await t.db.client.findUniqueOrThrow({ where: { id } })).aiApiKeyEnc!)).toBe('or-key-456');

    // back to Gemini with an empty model -> the Gemini default; base URL dropped; other fields untouched
    const gemini = await req('PATCH', `/api/clients/${id}`, { aiProvider: 'gemini', aiModel: '', aiApiKey: 'gm-key' });
    expect(gemini.json().client).toMatchObject({ aiProvider: 'gemini', aiModel: 'gemini-3.5-flash-lite', aiBaseUrl: null, name: 'AI Co' });

    // a backup model must differ from the main one
    const sameAsMain = await req('PATCH', `/api/clients/${id}`, { aiBackupModel: 'gemini-3.5-flash-lite' });
    expect(sameAsMain.statusCode).toBe(400);
    expect(sameAsMain.json().details).toEqual([{ path: 'aiBackupModel', message: expect.stringMatching(/different model/) }]);
    const backup = await req('PATCH', `/api/clients/${id}`, { aiBackupModel: 'gemini-3.8-flash' });
    expect(backup.json().client).toMatchObject({ aiModel: 'gemini-3.5-flash-lite', aiBackupModel: 'gemini-3.8-flash' });
    // a PATCH without AI fields leaves them alone
    await req('PATCH', `/api/clients/${id}`, { name: 'AI Co 2' });
    expect(await t.db.client.findUniqueOrThrow({ where: { id } })).toMatchObject({
      aiProvider: 'gemini',
      aiModel: 'gemini-3.5-flash-lite',
      aiBackupModel: 'gemini-3.8-flash',
    });
    // changing only the main model keeps the backup; empty removes it
    const mainOnly = await req('PATCH', `/api/clients/${id}`, { aiModel: 'gemini-3.5-flash' });
    expect(mainOnly.json().client).toMatchObject({ aiModel: 'gemini-3.5-flash', aiBackupModel: 'gemini-3.8-flash' });
    expect((await req('PATCH', `/api/clients/${id}`, { aiBackupModel: '' })).json().client.aiBackupModel).toBeNull();
    // the backup model belongs to the provider: switching provider drops it
    await req('PATCH', `/api/clients/${id}`, { aiBackupModel: 'gemini-3.8-flash' });
    const switched = await req('PATCH', `/api/clients/${id}`, { aiProvider: 'openai', aiModel: '', aiApiKey: 'sk-openai-789' });
    expect(switched.json().client).toMatchObject({ aiProvider: 'openai', aiModel: 'gpt-6-luna', aiBackupModel: null });
  });

  it('test AI sends one small request with the stored provider, model and key', async () => {
    const req = await as('boss@avp.test');
    ai.reply = 'OK';
    const res = await req('POST', `/api/clients/${hdId}/test-ai`);
    expect(res.json()).toMatchObject({ ok: true, reply: 'OK' });
    expect(ai.calls.at(-1)).toMatchObject({ provider: 'anthropic', model: 'claude-haiku-5-5', apiKey: 'ai-key-hd' });
    ai.failWith = new Error('Anthropic 401: the API key is not valid');
    expect((await req('POST', `/api/clients/${hdId}/test-ai`)).json()).toMatchObject({ ok: false, error: /not valid/ });
    // no key saved -> 400; client_admin may not test
    expect((await req('POST', `/api/clients/${otherId}/test-ai`)).statusCode).toBe(400);
    expect((await (await as('hd-admin@avp.test'))('POST', `/api/clients/${hdId}/test-ai`)).statusCode).toBe(403);
    const audits = await t.db.auditLog.findMany({ where: { action: 'client.test_ai' } });
    expect(JSON.stringify(audits)).not.toContain('ai-key-hd');
  });

  it('test AI with a backup model tests each model on its own', async () => {
    const req = await as('boss@avp.test');
    await t.db.client.update({ where: { id: hdId }, data: { aiBackupModel: 'claude-sonnet-5-5' } });
    try {
      ai.reply = 'OK';
      const res = await req('POST', `/api/clients/${hdId}/test-ai`);
      expect(res.json()).toMatchObject({
        ok: true,
        model: 'claude-haiku-5-5',
        reply: 'OK',
        backup: { ok: true, model: 'claude-sonnet-5-5', reply: 'OK' },
      });
      // Neither test falls back to the other model
      const tested = ai.calls.slice(-2).map((c) => `${c.model}/${c.backupModel}`);
      expect(tested.sort()).toEqual(['claude-haiku-5-5/null', 'claude-sonnet-5-5/null']);
      const audit = await t.db.auditLog.findFirstOrThrow({ where: { action: 'client.test_ai' }, orderBy: { createdAt: 'desc' } });
      expect(audit.details).toMatchObject({ model: 'claude-haiku-5-5', ok: true, backupModel: 'claude-sonnet-5-5', backup: { ok: true } });
    } finally {
      await t.db.client.update({ where: { id: hdId }, data: { aiBackupModel: null } });
    }
  });

  it('CRM settings: switching on needs the address, token and ids; the token is write-only', async () => {
    const req = await as('boss@avp.test');
    const base = { name: 'CRM Co', slug: 'crm-co', evolutionUrl: 'https://evo.example.test', instanceName: 'crm' };
    let res = await req('POST', '/api/clients', { ...base, crmEnabled: true, crmUrl: 'https://ai.lyicrm.com/admin/' });
    expect(res.statusCode).toBe(400);
    expect(res.json().details).toEqual([{ path: 'crmApiToken', message: expect.stringMatching(/API token/) }]);
    res = await req('POST', '/api/clients', base);
    expect(res.statusCode).toBe(201);
    const id = res.json().client.id as string;
    expect(res.json().client).toMatchObject({ crmEnabled: false, crmUrl: null, hasCrmToken: false, crmLeadSourceId: null });

    res = await req('PATCH', `/api/clients/${id}`, { crmEnabled: true });
    expect(res.json().details[0].path).toBe('crmUrl');
    res = await req('PATCH', `/api/clients/${id}`, { crmUrl: 'ai.lyicrm.com' });
    expect(res.json().details[0]).toMatchObject({ path: 'crmUrl', message: expect.stringMatching(/CRM address/) });
    const full = {
      crmEnabled: true,
      crmUrl: 'https://ai.lyicrm.com/admin/',
      crmApiToken: 'perfex-token-123',
      crmLeadSourceId: '2',
      crmLeadStatusId: 1,
      crmAssignedStaffId: 'five',
    };
    res = await req('PATCH', `/api/clients/${id}`, full);
    expect(res.json().details[0]).toMatchObject({ path: 'crmAssignedStaffId', message: expect.stringMatching(/id number/) });
    res = await req('PATCH', `/api/clients/${id}`, { ...full, crmAssignedStaffId: ' 5 ' });
    expect(res.statusCode).toBe(200);
    expect(res.json().client).toMatchObject({
      crmEnabled: true,
      crmUrl: 'https://ai.lyicrm.com',
      hasCrmToken: true,
      crmLeadSourceId: 2,
      crmLeadStatusId: 1,
      crmAssignedStaffId: 5,
    });
    expect(res.body).not.toContain('perfex-token-123');
    const row = await t.db.client.findUniqueOrThrow({ where: { id } });
    expect(secrets.decrypt(row.crmApiTokenEnc!)).toBe('perfex-token-123');

    // Empty token keeps the saved one; switching off keeps the settings; ids can be cleared only when off
    res = await req('PATCH', `/api/clients/${id}`, { crmEnabled: false, crmApiToken: '' });
    expect(res.json().client).toMatchObject({ crmEnabled: false, hasCrmToken: true, crmLeadSourceId: 2 });
    expect((await req('PATCH', `/api/clients/${id}`, { crmEnabled: true, crmLeadSourceId: null })).statusCode).toBe(400);
    expect((await req('PATCH', `/api/clients/${id}`, { crmEnabled: true })).statusCode).toBe(200);

    // Test CRM uses the stored address and token
    expect((await req('POST', `/api/clients/${id}/test-crm`)).json()).toMatchObject({ ok: true });
    expect(crm.tests.at(-1)).toEqual({ baseUrl: 'https://ai.lyicrm.com', token: 'perfex-token-123' });
    crm.failWith = new CrmError('Token is not valid.: check the API token (Perfex: Setup > API > API Management)', 404);
    expect((await req('POST', `/api/clients/${id}/test-crm`)).json()).toEqual({
      ok: false,
      status: 404,
      error: expect.stringMatching(/API Management/),
    });
    crm.failWith = null;
    expect((await req('POST', `/api/clients/${otherId}/test-crm`)).statusCode).toBe(400);
    expect((await (await as('hd-admin@avp.test'))('POST', `/api/clients/${hdId}/test-crm`)).statusCode).toBe(403);
    const audits = await t.db.auditLog.findMany({ where: { action: { in: ['client.update', 'client.test_crm'] } } });
    expect(audits.some((a) => a.action === 'client.test_crm')).toBe(true);
    expect(JSON.stringify(audits)).not.toContain('perfex-token-123');
  });

  it('test connection reports the instance state or the Evolution error', async () => {
    const req = await as('boss@avp.test');
    expect((await req('POST', `/api/clients/${hdId}/test-connection`)).json()).toEqual({ ok: true, state: 'open' });
    evo.failWith = new Error('Unauthorized: wrong Evolution API key for this instance');
    expect((await req('POST', `/api/clients/${hdId}/test-connection`)).json()).toMatchObject({ ok: false, error: /wrong Evolution API key/ });
  });

  it('set webhook needs an explicit confirm and uses the stored key + app URL', async () => {
    const req = await as('boss@avp.test');
    expect((await req('POST', `/api/clients/${hdId}/set-webhook`, {})).statusCode).toBe(400);
    expect(evo.webhooks).toHaveLength(0);
    const res = await req('POST', `/api/clients/${hdId}/set-webhook`, { confirm: true });
    expect(res.json()).toEqual({ ok: true });
    expect(evo.webhooks).toEqual([
      { instance: 'vimal test', apiKey: 'instance-key-hd', url: 'https://bot.example.test/webhook/evolution/humara-doctor/hd-secret' },
    ]);
  });

  it('client actions need an Evolution key', async () => {
    const req = await as('boss@avp.test');
    const noKey = await t.db.client.create({
      data: { name: 'NoKey', slug: 'nokey', evolutionUrl: 'https://e.test', instanceName: 'n', webhookSecretEnc: secrets.encrypt('s') },
    });
    const res = await req('POST', `/api/clients/${noKey.id}/test-connection`);
    expect(res.statusCode).toBe(400);
    expect(res.json().error).toMatch(/API key/);
  });
});

describe('bot settings', () => {
  it('saves menu items in the given order and the WhatsApp flow uses them', async () => {
    const req = await as('hd-admin@avp.test');
    const current = (await req('GET', `/api/clients/${hdId}/bot`)).json();
    expect(current.settings.menuItems.map((m: { key: string }) => m.key)).toEqual(['1', '2', '3', '4', '5', '6', '7']);

    const items = current.settings.menuItems.slice(0, 2).reverse(); // 2 then 1
    const saved = await req('PUT', `/api/clients/${hdId}/bot`, { ...current.settings, menuItems: items, greetingKeywords: ['hi', 'menu'] });
    expect(saved.statusCode).toBe(200);
    expect(saved.json().settings.menuItems.map((m: { key: string }) => m.key)).toEqual(['2', '1']);

    await app.inject({ method: 'POST', url: '/webhook/evolution/humara-doctor/hd-secret', payload: upsert({ text: 'menu' }) });
    await new Promise((r) => setImmediate(r));
    await ctx.processor.idle();
    expect(evo.sent.at(-1)!.text).toMatch(/2️⃣ Appointment kaise book karein\n1️⃣ Humara Doctor kya hai\?/);

    // restore
    await req('PUT', `/api/clients/${hdId}/bot`, current.settings);
  });

  it('rejects duplicate menu numbers and numbers outside 1-9', async () => {
    const req = await as('boss@avp.test');
    const { settings } = (await req('GET', `/api/clients/${hdId}/bot`)).json();
    const dup = await req('PUT', `/api/clients/${hdId}/bot`, { ...settings, menuItems: [settings.menuItems[0], settings.menuItems[0]] });
    expect(dup.statusCode).toBe(400);
    expect(dup.json().error).toMatch(/only once/);
    const ten = await req('PUT', `/api/clients/${hdId}/bot`, { ...settings, menuItems: [{ key: '10', title: 'x', reply: 'y' }] });
    expect(ten.statusCode).toBe(400);
  });
});

describe('test chat (same logic, nothing sent, nothing stored)', () => {
  async function chat(text: string, settingsPatch: Record<string, unknown> = {}, history: unknown[] = []) {
    const req = await as('hd-admin@avp.test');
    const { settings } = (await req('GET', `/api/clients/${hdId}/bot`)).json();
    return (await req('POST', `/api/clients/${hdId}/test-chat`, { settings: { ...settings, ...settingsPatch }, history, text })).json();
  }

  it('greeting / menu number / handoff / AI', async () => {
    const before = await t.db.message.count();
    expect(await chat('hi')).toEqual({ reply: n8n.MENU, kind: 'welcome' });
    expect(await chat('3️⃣')).toEqual({ reply: n8n.REPLIES['3'], kind: 'menu_item' });
    expect(await chat('agent please')).toMatchObject({ kind: 'handoff', reply: 'Team will contact you.', note: /Needs human/ });
    ai.reply = 'Live OPD se aap token dekh sakte hain.';
    expect(await chat('Live OPD kya hai?', {}, [{ role: 'customer', text: 'hi' }, { role: 'bot', text: 'menu…' }])).toMatchObject({
      kind: 'ai',
      reply: 'Live OPD se aap token dekh sakte hain.',
    });
    expect(ai.calls.at(-1)!.history.map((h) => h.role)).toEqual(['user', 'model', 'user']);
    expect(evo.sent).toHaveLength(0);
    expect(await t.db.message.count()).toBe(before);
  });

  it('call-back question, then the answer read into details', async () => {
    const ask = 'Naam, hospital aur problem bhejein.';
    expect(await chat('please call me', { callbackAskReply: ask })).toMatchObject({ kind: 'callback_ask', reply: ask, note: /30 minutes/ });
    ai.detailsReply = '{"name": "Vimal", "organization": "City Hospital", "problem": "OPD time"}';
    const history = [
      { role: 'customer', text: 'please call me' },
      { role: 'bot', text: ask },
    ];
    const res = await chat('Vimal, City Hospital, OPD time', { callbackAskReply: ask }, history);
    expect(res).toMatchObject({ kind: 'handoff', reply: 'Team will contact you.' });
    expect(res.note).toContain('Name: Vimal · Hospital / company: City Hospital · Problem: OPD time');
    // A call request only the AI recognises gets the same question
    ai.reply = '[[CALLBACK]]';
    ai.detailsReply = '{"name": null, "organization": null, "phone": null, "problem": null}';
    expect(await chat('Sb to clear h call ke liye', { callbackAskReply: ask })).toMatchObject({
      kind: 'callback_ask',
      reply: ask,
      note: /^The AI recognised a call request\. .*30 minutes/,
    });
    // Details sent without being asked are saved at once
    ai.detailsReply = '{"name": "Vimal", "organization": "Demo Hospital", "phone": "9876543210", "problem": "Registration"}';
    const direct = await chat('Vimal, Demo Hospital, 9876543210, registration karna hai', { callbackAskReply: ask });
    expect(direct).toMatchObject({ kind: 'handoff', reply: 'Team will contact you.' });
    expect(direct.note).toContain(
      'The AI recognised a call request. The message already had the details. Call-back request: Name: Vimal · Hospital / company: Demo Hospital · Phone: 9876543210 · Problem: Registration.',
    );
    // Without the question the same message is just a question for the AI
    ai.reply = 'AI answer';
    expect(await chat('Vimal, City Hospital, OPD time', { callbackAskReply: '' }, history)).toMatchObject({ kind: 'ai' });
  });

  it('uses the unsaved draft (knowledge base and keywords)', async () => {
    await chat('what is new?', { knowledgeBase: 'DRAFT KB TEXT' });
    expect(ai.calls.at(-1)!.systemPrompt).toContain('DRAFT KB TEXT');
    expect(await chat('yo', { greetingKeywords: ['yo'] })).toMatchObject({ kind: 'welcome' });
  });

  it('the call-back question is saved, and kept when a dashboard tab without the field saves', async () => {
    const req = await as('hd-admin@avp.test');
    const { settings } = (await req('GET', `/api/clients/${hdId}/bot`)).json();
    expect(settings.callbackAskReply).toBe('');
    expect((await req('PUT', `/api/clients/${hdId}/bot`, { ...settings, callbackAskReply: 'Details bhejein' })).statusCode).toBe(200);
    const { callbackAskReply: _omit, ...oldTab } = settings;
    expect((await req('PUT', `/api/clients/${hdId}/bot`, oldTab)).json().settings.callbackAskReply).toBe('Details bhejein');
    await req('PUT', `/api/clients/${hdId}/bot`, { ...settings, callbackAskReply: '' });
  });

  it('bot settings show the AI provider and whether a key is saved', async () => {
    const req = await as('hd-admin@avp.test');
    expect((await req('GET', `/api/clients/${hdId}/bot`)).json()).toMatchObject({ aiProvider: 'anthropic', aiModel: 'claude-haiku-5-5', hasAiKey: true });
  });

  it('AI failure -> fallback with the error shown', async () => {
    ai.failWith = new Error('model not found');
    expect(await chat('price?')).toMatchObject({ kind: 'ai_fallback', reply: 'Our team will get back to you shortly.', error: 'AI: model not found' });
  });
});

describe('database rules', () => {
  it('dedup is enforced by the (clientId, evolutionMessageId) unique index', async () => {
    const store = new PrismaBotStore(t.db);
    const contact = await store.upsertContact({ clientId: hdId, jid: '911@s.whatsapp.net', phone: '911', name: 'A', touchSeen: true, now: new Date() });
    const msg = { clientId: hdId, contactId: contact.id, direction: 'in' as const, source: 'customer' as const, text: 'hi', evolutionMessageId: 'DUP-1', status: 'received' as const };
    expect(await store.insertMessage(msg)).not.toBeNull();
    expect(await store.insertMessage(msg)).toBeNull();
    expect(await store.insertMessage({ ...msg, clientId: otherId, contactId: (await store.upsertContact({ clientId: otherId, jid: '911@s.whatsapp.net', phone: '911', name: 'A', touchSeen: true, now: new Date() })).id })).not.toBeNull();
  });

  it('a duplicated webhook gives one stored message and one reply', async () => {
    const body = upsert({ text: '5', id: 'WEBHOOK-DUP', remoteJid: '919000000555@s.whatsapp.net' });
    for (let i = 0; i < 3; i++) await app.inject({ method: 'POST', url: '/webhook/evolution/humara-doctor/hd-secret', payload: body });
    await new Promise((r) => setImmediate(r));
    await ctx.processor.idle();
    expect(await t.db.message.count({ where: { evolutionMessageId: 'WEBHOOK-DUP' } })).toBe(1);
    expect(evo.sent.filter((s) => s.jid === '919000000555@s.whatsapp.net')).toHaveLength(1);
  });
});

describe('dashboard files', () => {
  it('serves index.html for app routes and JSON 404 for unknown API paths', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'web-'));
    writeFileSync(join(dir, 'index.html'), '<!doctype html><title>AVP</title>');
    const web = await makeApp(dir);
    const page = await web.inject({ method: 'GET', url: '/clients/abc/bot' });
    expect(page.statusCode).toBe(200);
    expect(page.body).toContain('<title>AVP</title>');
    expect(page.headers['x-frame-options']).toBe('DENY');
    const api = await web.inject({ method: 'GET', url: '/api/nope' });
    expect(api.statusCode).toBe(404);
    expect(api.json()).toEqual({ error: 'Not found' });
    await web.close();
  });
});

describe('unanswered call-back requests (sweep)', () => {
  it('saves the requests that waited too long, once, and leaves the others waiting', async () => {
    const at = (minutesAgo: number) => new Date(Date.now() - minutesAgo * 60_000);
    const late = await t.db.contact.create({
      data: { clientId: hdId, jid: '919800000001@s.whatsapp.net', phone: '919800000001', name: 'Late', callbackAskedAt: at(31) },
    });
    const fresh = await t.db.contact.create({
      data: { clientId: hdId, jid: '919800000002@s.whatsapp.net', phone: '919800000002', name: 'Fresh', callbackAskedAt: at(5) },
    });
    evo.sent = [];

    expect(await sweepCallbacks(t.db, ctx.processor, testConfig.callbackWaitMs)).toBe(1);
    expect(await t.db.contact.findUniqueOrThrow({ where: { id: late.id } })).toMatchObject({ callbackAskedAt: null, needsHuman: true });
    expect(await t.db.contact.findUniqueOrThrow({ where: { id: fresh.id } })).toMatchObject({ callbackAskedAt: fresh.callbackAskedAt, needsHuman: false });
    expect(evo.sent).toHaveLength(0);

    expect(await sweepCallbacks(t.db, ctx.processor, testConfig.callbackWaitMs)).toBe(0);
  });
});
