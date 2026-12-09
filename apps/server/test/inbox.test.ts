/**
 * Milestone 3 API on a real PostgreSQL (PGlite): inbox, dashboard replies, pause / resume, notes, tags,
 * contacts + CSV, stats and the live event stream. Evolution and Gemini are faked.
 */
import { randomBytes } from 'node:crypto';
import type { FastifyInstance } from 'fastify';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { buildApp } from '../src/app.js';
import { hashPassword } from '../src/auth/password.js';
import { SessionService } from '../src/auth/session.js';
import { BotProcessor } from '../src/bot/processor.js';
import { PrismaBotStore } from '../src/bot/store.js';
import { loadConfig } from '../src/config.js';
import type { AppContext } from '../src/context.js';
import { CrmLeads } from '../src/crm/leads.js';
import { CrmError } from '../src/crm/perfex.js';
import { EventBus } from '../src/events.js';
import { SecretBox } from '../src/lib/crypto.js';
import { csvCell, csvPhone, formatDateTime } from '../src/routes/contacts.js';
import { crmOn, FakeAi, FakeCrm, FakeEvolution, makeClient, silentLog, testConfig, upsert } from './helpers.js';
import { startTestDb, type TestDb } from './pg.js';

const PASSWORD = 'correct horse battery';
const key = randomBytes(32).toString('base64');
const secrets = new SecretBox(key);
const HOOK = '/webhook/evolution/humara-doctor/hd-secret';

let t: TestDb;
let evo: FakeEvolution;
let crm: FakeCrm;
let ctx: AppContext;
let app: FastifyInstance;
let hdId: string;
let otherId: string;

const RAMESH = '919811111111@s.whatsapp.net';
const SITA = '919822222222@s.whatsapp.net';

beforeAll(async () => {
  t = await startTestDb();
  const config = loadConfig({ DATABASE_URL: t.url, APP_ENCRYPTION_KEY: key, APP_TIMEZONE: 'Asia/Kolkata' });
  evo = new FakeEvolution();
  const ai = new FakeAi();
  const events = new EventBus();
  crm = new FakeCrm();
  const store = new PrismaBotStore(t.db);
  const crmLeads = new CrmLeads({ crm, secrets, store, events, log: silentLog });
  ctx = {
    config,
    db: t.db,
    log: silentLog,
    secrets,
    sessions: new SessionService(t.db, false),
    evolution: evo,
    ai,
    events,
    processor: new BotProcessor({ store, evolution: evo, ai, secrets, events, crmLeads, log: silentLog, config: testConfig }),
    crm,
    crmLeads,
  };
  const hd = makeClient();
  hdId = (
    await t.db.client.create({
      data: {
        name: hd.name,
        slug: hd.slug,
        evolutionUrl: hd.evolutionUrl,
        instanceName: hd.instanceName,
        evolutionApiKeyEnc: secrets.encrypt('instance-key-hd'),
        webhookSecretEnc: secrets.encrypt('hd-secret'),
        welcomeMenu: hd.welcomeMenu,
        greetingKeywords: hd.greetingKeywords,
        handoffKeywords: hd.handoffKeywords,
        handoffReply: hd.handoffReply,
        menuItems: { create: hd.menuItems.map(({ key, title, reply, sortOrder }) => ({ key, title, reply, sortOrder })) },
      },
    })
  ).id;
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
      { email: 'other-agent@avp.test', passwordHash, role: 'agent', clientId: otherId },
    ],
  });
  app = await buildApp(ctx, { webDir: null });

  // Two customers: Ramesh greets and asks for a human, Sita picks a menu item.
  await webhook(upsert({ text: 'hi', remoteJid: RAMESH, pushName: 'Ramesh Kumar' }));
  await webhook(upsert({ text: '3', remoteJid: SITA, pushName: 'Sita' }));
  await webhook(upsert({ text: 'mujhe human se baat karni hai', remoteJid: RAMESH, pushName: 'Ramesh Kumar' }));
}, 60_000);

afterAll(async () => {
  await app?.close();
  await t?.stop();
});

beforeEach(() => {
  evo.sent = [];
  evo.failWith = null;
});

async function webhook(body: unknown) {
  const res = await app.inject({ method: 'POST', url: HOOK, payload: body as object });
  expect(res.statusCode).toBe(200);
  await new Promise((r) => setImmediate(r));
  await ctx.processor.idle();
}

const cookies = new Map<string, string>();
async function as(email: string) {
  let cookie = cookies.get(email);
  if (!cookie) {
    const res = await app.inject({ method: 'POST', url: '/api/auth/login', payload: { email, password: PASSWORD } });
    const c = res.cookies.find((x) => x.name === 'avp_sid');
    cookie = `avp_sid=${c!.value}`;
    cookies.set(email, cookie);
  }
  return (method: 'GET' | 'POST' | 'PATCH' | 'DELETE', url: string, payload?: unknown) =>
    app.inject({ method, url, payload: payload as object | undefined, headers: { cookie } });
}

async function contactId(jid: string) {
  return (await t.db.contact.findUniqueOrThrow({ where: { clientId_jid: { clientId: hdId, jid } } })).id;
}

describe('inbox list', () => {
  it('lists conversations newest first with the last message and filter counts', async () => {
    const req = await as('hd-agent@avp.test');
    const res = await req('GET', `/api/clients/${hdId}/conversations`);
    expect(res.statusCode).toBe(200);
    const body = res.json();
    expect(body.conversations.map((c: { name: string }) => c.name)).toEqual(['Ramesh Kumar', 'Sita']);
    const [ramesh] = body.conversations;
    expect(ramesh).toMatchObject({ phone: '919811111111', needsHuman: true, paused: true });
    expect(ramesh.lastMessage).toMatchObject({ direction: 'out', source: 'system', kind: 'handoff', status: 'sent' });
    expect(body.counts).toEqual({ all: 2, needsHuman: 1, paused: 1 });
    expect(body.nextCursor).toBeNull();
  });

  it('filters and searches (name, phone digits, message text)', async () => {
    const req = await as('hd-admin@avp.test');
    const names = async (qs: string) =>
      (await req('GET', `/api/clients/${hdId}/conversations?${qs}`)).json().conversations.map((c: { name: string }) => c.name);
    expect(await names('filter=needs_human')).toEqual(['Ramesh Kumar']);
    expect(await names('filter=paused')).toEqual(['Ramesh Kumar']);
    expect(await names('q=sita')).toEqual(['Sita']);
    expect(await names('q=98222')).toEqual(['Sita']);
    expect(await names(`q=${encodeURIComponent('human se baat')}`)).toEqual(['Ramesh Kumar']);
  });

  it('pages with a cursor', async () => {
    const req = await as('hd-admin@avp.test');
    const first = (await req('GET', `/api/clients/${hdId}/conversations?limit=1`)).json();
    expect(first.conversations).toHaveLength(1);
    expect(first.nextCursor).toBeTruthy();
    const second = (await req('GET', `/api/clients/${hdId}/conversations?limit=1&cursor=${encodeURIComponent(first.nextCursor)}`)).json();
    expect(second.conversations.map((c: { name: string }) => c.name)).toEqual(['Sita']);
  });

  it('keeps clients apart', async () => {
    const other = await as('other-agent@avp.test');
    expect((await other('GET', `/api/clients/${hdId}/conversations`)).statusCode).toBe(403);
    expect((await other('GET', `/api/contacts/${await contactId(SITA)}`)).statusCode).toBe(403);
    expect((await other('GET', `/api/contacts/${await contactId(SITA)}/messages`)).statusCode).toBe(403);
    const boss = await as('boss@avp.test');
    expect((await boss('GET', `/api/clients/${hdId}/conversations`)).statusCode).toBe(200);
    expect((await app.inject({ method: 'GET', url: `/api/clients/${hdId}/conversations` })).statusCode).toBe(401);
  });
});

describe('conversation', () => {
  it('returns messages oldest first, with an older-page cursor', async () => {
    const req = await as('hd-agent@avp.test');
    const id = await contactId(RAMESH);
    const all = (await req('GET', `/api/contacts/${id}/messages`)).json();
    expect(all.messages.map((m: { direction: string; kind: string | null }) => `${m.direction}:${m.kind ?? ''}`)).toEqual([
      'in:',
      'out:welcome',
      'in:',
      'out:handoff',
    ]);
    expect(all.olderCursor).toBeNull();
    const latest = (await req('GET', `/api/contacts/${id}/messages?limit=2`)).json();
    expect(latest.messages.map((m: { kind: string | null }) => m.kind)).toEqual([null, 'handoff']);
    const older = (await req('GET', `/api/contacts/${id}/messages?limit=2&before=${encodeURIComponent(latest.olderCursor)}`)).json();
    expect(older.messages.map((m: { kind: string | null }) => m.kind)).toEqual([null, 'welcome']);
  });

  it('dashboard reply: stored at once, sent through the queue, pauses the bot, echo not stored twice', async () => {
    const req = await as('hd-agent@avp.test');
    const id = await contactId(SITA);
    const before = Date.now();
    const res = await req('POST', `/api/contacts/${id}/messages`, { text: 'Hello Sita, main Priya hoon.' });
    expect(res.statusCode).toBe(202);
    expect(res.json().message).toMatchObject({ direction: 'out', source: 'agent', kind: 'manual', status: 'pending' });

    await ctx.processor.idle();
    expect(evo.sent).toEqual([{ jid: SITA, text: 'Hello Sita, main Priya hoon.', instance: 'vimal test', apiKey: 'instance-key-hd' }]);
    const stored = await t.db.message.findUniqueOrThrow({ where: { id: res.json().message.id } });
    expect(stored.status).toBe('sent');
    const contact = await t.db.contact.findUniqueOrThrow({ where: { id } });
    expect(contact.botPausedUntil!.getTime()).toBeGreaterThanOrEqual(before + 29 * 60_000);

    // Evolution echoes our send back as fromMe with a different id: not stored again, no extra pause logic
    await webhook(upsert({ text: 'Hello Sita, main Priya hoon.', remoteJid: SITA, fromMe: true, id: 'ECHO-1' }));
    expect(await t.db.message.count({ where: { contactId: id, kind: 'manual' } })).toBe(1);
    expect(await t.db.message.count({ where: { contactId: id, kind: 'phone' } })).toBe(0);

    // The bot stays quiet while paused
    evo.sent = [];
    await webhook(upsert({ text: 'Ji, batayein', remoteJid: SITA, pushName: 'Sita' }));
    expect(evo.sent).toHaveLength(0);
  });

  it('a failed send is stored as failed with the error', async () => {
    const req = await as('hd-agent@avp.test');
    const id = await contactId(SITA);
    evo.failWith = new Error('Evolution API 401: Unauthorized');
    const res = await req('POST', `/api/contacts/${id}/messages`, { text: 'Second try' });
    await ctx.processor.idle();
    const stored = await t.db.message.findUniqueOrThrow({ where: { id: res.json().message.id } });
    expect(stored).toMatchObject({ status: 'failed' });
    expect(stored.error).toContain('401');
  });

  it('refuses empty text, disabled clients and people who never wrote first', async () => {
    const req = await as('boss@avp.test');
    expect((await req('POST', `/api/contacts/${await contactId(SITA)}/messages`, { text: '   ' })).statusCode).toBe(400);

    const cold = await t.db.contact.create({ data: { clientId: hdId, jid: '919833333333@s.whatsapp.net', phone: '919833333333' } });
    const res = await req('POST', `/api/contacts/${cold.id}/messages`, { text: 'Offer!' });
    expect(res.statusCode).toBe(409);
    expect(res.json().error).toMatch(/never messaged/);

    await t.db.client.update({ where: { id: hdId }, data: { isActive: false } });
    try {
      expect((await req('POST', `/api/contacts/${await contactId(SITA)}/messages`, { text: 'Hi' })).statusCode).toBe(409);
    } finally {
      await t.db.client.update({ where: { id: hdId }, data: { isActive: true } });
      await t.db.contact.delete({ where: { id: cold.id } });
    }
    expect(evo.sent).toHaveLength(0);
  });

  it('pause and resume (resume also clears Needs human), with audit rows', async () => {
    const req = await as('hd-agent@avp.test');
    const id = await contactId(RAMESH);
    const paused = (await req('POST', `/api/contacts/${id}/pause`, { minutes: 60 })).json().contact;
    expect(paused.paused).toBe(true);
    expect(new Date(paused.botPausedUntil).getTime()).toBeGreaterThan(Date.now() + 59 * 60_000);
    expect((await req('POST', `/api/contacts/${id}/pause`, { minutes: 1 })).statusCode).toBe(400);

    const resumed = (await req('POST', `/api/contacts/${id}/resume`)).json().contact;
    expect(resumed).toMatchObject({ paused: false, botPausedUntil: null, needsHuman: false });
    const actions = (await t.db.auditLog.findMany({ where: { action: { startsWith: 'contact.' } } })).map((a) => a.action);
    expect(actions).toEqual(expect.arrayContaining(['contact.pause', 'contact.resume']));

    // The bot answers again
    await webhook(upsert({ text: 'menu', remoteJid: RAMESH, pushName: 'Ramesh Kumar' }));
    expect(evo.sent.map((s) => s.jid)).toEqual([RAMESH]);
  });

  it('tags are trimmed, lower-cased and de-duplicated; Mark as handled keeps the pause', async () => {
    const req = await as('hd-agent@avp.test');
    const id = await contactId(SITA);
    const res = await req('PATCH', `/api/contacts/${id}`, { tags: [' VIP ', 'vip', 'Follow up'] });
    expect(res.json().contact.tags).toEqual(['vip', 'follow up']);
    await t.db.contact.update({ where: { id }, data: { needsHuman: true } });
    const handled = (await req('PATCH', `/api/contacts/${id}`, { needsHuman: false })).json().contact;
    expect(handled).toMatchObject({ needsHuman: false, paused: true });
    expect((await req('PATCH', `/api/contacts/${id}`, { needsHuman: true })).statusCode).toBe(400);
  });

  it('notes: anyone in the inbox adds; agents delete only their own', async () => {
    const admin = await as('hd-admin@avp.test');
    const agent = await as('hd-agent@avp.test');
    const id = await contactId(SITA);
    const adminNote = (await admin('POST', `/api/contacts/${id}/notes`, { text: 'Called back on 5 Dec' })).json().note;
    const agentNote = (await agent('POST', `/api/contacts/${id}/notes`, { text: 'Wants clinic demo' })).json().note;
    const detail = (await agent('GET', `/api/contacts/${id}`)).json();
    expect(detail.notes.map((n: { text: string }) => n.text)).toEqual(['Wants clinic demo', 'Called back on 5 Dec']);
    expect(detail.notes[1]).toMatchObject({ author: 'hd-admin@avp.test', canDelete: false });
    expect(detail.canReply).toBe(true);

    expect((await agent('DELETE', `/api/contacts/${id}/notes/${adminNote.id}`)).statusCode).toBe(403);
    expect((await agent('DELETE', `/api/contacts/${id}/notes/${agentNote.id}`)).statusCode).toBe(200);
    expect((await admin('DELETE', `/api/contacts/${id}/notes/${adminNote.id}`)).statusCode).toBe(200);
    expect(await t.db.note.count({ where: { contactId: id } })).toBe(0);
  });
});

describe('contacts and CSV', () => {
  it('lists contacts with message counts for admins; agents use the inbox only', async () => {
    const admin = await as('hd-admin@avp.test');
    const body = (await admin('GET', `/api/clients/${hdId}/contacts?pageSize=10`)).json();
    expect(body.total).toBe(2);
    expect(body.contacts.find((c: { name: string }) => c.name === 'Sita').messageCount).toBeGreaterThanOrEqual(4);
    const agent = await as('hd-agent@avp.test');
    expect((await agent('GET', `/api/clients/${hdId}/contacts`)).statusCode).toBe(403);
    expect((await agent('GET', `/api/clients/${hdId}/contacts.csv`)).statusCode).toBe(403);
  });

  it('exports CSV with a BOM, safe cells and an audit row', async () => {
    await t.db.contact.update({ where: { id: await contactId(SITA) }, data: { name: '=HYPERLINK("http://x")', tags: ['vip', 'demo, today'] } });
    const admin = await as('hd-admin@avp.test');
    const res = await admin('GET', `/api/clients/${hdId}/contacts.csv`);
    expect(res.statusCode).toBe(200);
    expect(res.headers['content-type']).toContain('text/csv');
    expect(res.headers['content-disposition']).toMatch(/^attachment; filename="humara-doctor-contacts-\d{4}-\d{2}-\d{2}\.csv"$/);
    expect(res.body.charCodeAt(0)).toBe(0xfeff);
    const lines = res.body.slice(1).trim().split('\r\n');
    expect(lines[0]).toBe('Name,Phone,WhatsApp ID,Tags,Needs human,Bot paused until,First message,Last seen,Last message,Messages');
    const sita = lines.find((l) => l.includes('919822222222'))!;
    expect(sita.startsWith(`"'=HYPERLINK(""http://x"")",+91 98222 22222,919822222222@s.whatsapp.net,"vip; demo, today",no,`)).toBe(true);
    expect(await t.db.auditLog.count({ where: { action: 'contacts.export' } })).toBe(1);
  });

  it('csv helpers', () => {
    expect(csvCell('-1+2')).toBe("'-1+2");
    expect(csvCell('@SUM(A1)')).toBe("'@SUM(A1)");
    expect(csvCell('+919')).toBe("'+919");
    expect(csvCell('+919', true)).toBe('+919');
    expect(csvCell('a\nb')).toBe('"a\nb"');
    expect(csvCell(null)).toBe('');
    expect(csvPhone('919822222222')).toBe('+91 98222 22222');
    expect(csvPhone('447700900123')).toBe('+447700900123');
    expect(csvPhone(null)).toBe('');
    expect(formatDateTime(new Date('2026-12-05T20:00:00Z'), 'Asia/Kolkata')).toBe('2026-12-06 01:30');
  });
});

describe('stats', () => {
  it('counts the last N days in the app time zone', async () => {
    const admin = await as('hd-admin@avp.test');
    const res = await admin('GET', `/api/clients/${hdId}/stats?days=7`);
    expect(res.statusCode).toBe(200);
    const s = res.json();
    expect(s.series).toHaveLength(7);
    expect(s.timeZone).toBe('Asia/Kolkata');
    const incoming = await t.db.message.count({ where: { clientId: hdId, direction: 'in' } });
    expect(s.totals.incoming).toBe(incoming);
    expect(s.series.reduce((sum: number, d: { incoming: number }) => sum + d.incoming, 0)).toBe(incoming);
    expect(s.series.at(-1).day).toBe(formatDateTime(new Date(), 'Asia/Kolkata').slice(0, 10));
    expect(s.totals).toMatchObject({ handoffs: 1, agentDashboard: 2, activeContacts: 2, newContacts: 2 });
    expect(s.totals.menuReplies).toBeGreaterThanOrEqual(3);
    expect(s.totals.failedSends).toBe(1);
    expect((await admin('GET', `/api/clients/${hdId}/stats?days=12`)).statusCode).toBe(400);
    const agent = await as('hd-agent@avp.test');
    expect((await agent('GET', `/api/clients/${hdId}/stats`)).statusCode).toBe(403);
  });
});

describe('live events (SSE)', () => {
  it('streams message events of its own client only', async () => {
    const address = await app.listen({ port: 0, host: '127.0.0.1' });
    const agentCookie = cookies.get('hd-agent@avp.test')!;

    const forbidden = await fetch(`${address}/api/clients/${otherId}/events`, { headers: { cookie: agentCookie } });
    expect(forbidden.status).toBe(403);

    const abort = new AbortController();
    const res = await fetch(`${address}/api/clients/${hdId}/events`, { headers: { cookie: agentCookie }, signal: abort.signal });
    expect(res.status).toBe(200);
    expect(res.headers.get('content-type')).toContain('text/event-stream');

    const reader = res.body!.getReader();
    const decoder = new TextDecoder();
    let buffer = '';
    const waitFor = async (needle: string) => {
      const deadline = Date.now() + 5000;
      while (!buffer.includes(needle)) {
        if (Date.now() > deadline) throw new Error(`no "${needle}" in stream: ${buffer}`);
        const { value, done } = await reader.read();
        if (done) throw new Error('stream ended');
        buffer += decoder.decode(value, { stream: true });
      }
    };
    await waitFor('event: ready');

    // Another client's traffic is not streamed; ours is
    ctx.events.emit({ type: 'contact', clientId: otherId, contactId: 'nope' });
    await webhook(upsert({ text: 'hello again', remoteJid: SITA, pushName: 'Sita' }));
    const sitaId = await contactId(SITA);
    await waitFor(`"contactId":"${sitaId}"`);
    expect(buffer).toContain('event: message');
    expect(buffer).not.toContain('nope');
    abort.abort();
  });
});

describe('CRM leads', () => {
  it('a call request saves a lead and the chat links to it; "Save in CRM" links or creates, and keeps errors', async () => {
    await t.db.client.update({ where: { id: hdId }, data: crmOn('hd-crm-token', secrets) });
    crm.leads = [];
    const GITA = '919833333333@s.whatsapp.net';
    await webhook(upsert({ text: 'hi', remoteJid: GITA, pushName: 'Gita 🌸' }));
    expect(crm.leads).toHaveLength(0);
    await webhook(upsert({ text: 'please call me back tomorrow', remoteJid: GITA, pushName: 'Gita 🌸' }));
    expect(crm.leads).toHaveLength(1);
    const gitaLead = crm.leads[0]!;
    expect(gitaLead).toMatchObject({ name: 'Gita', phonenumber: '+919833333333', token: 'hd-crm-token', source: 2, status: 1, assigned: 5 });

    const agent = await as('hd-agent@avp.test');
    const gita = await contactId(GITA);
    const detail = (await agent('GET', `/api/contacts/${gita}`)).json();
    expect(detail.crm).toEqual({ ready: true, leadUrl: `https://crm.example.test/admin/leads/index/${gitaLead.id}` });
    expect(detail.contact).toMatchObject({ needsHuman: true, crmLeadId: gitaLead.id, crmError: null });
    expect(JSON.stringify(detail)).not.toContain('crmApiTokenEnc');

    // Gita's number is already a lead: linked, not duplicated
    let res = await agent('POST', `/api/contacts/${gita}/crm-lead`);
    expect(res.json().result).toEqual({ ok: true, action: 'existing', leadId: gitaLead.id });
    expect(crm.leads).toHaveLength(1);

    // Ramesh asked for a human before the CRM was switched on: saved by hand
    const ramesh = await contactId(RAMESH);
    res = await agent('POST', `/api/contacts/${ramesh}/crm-lead`);
    expect(res.json()).toMatchObject({ result: { ok: true, action: 'created' }, contact: { crmLeadId: crm.leads[1]!.id } });
    expect(crm.leads[1]!.description).toContain('Saved from the WhatsApp inbox (Humara Doctor) by hd-agent@avp.test.');
    expect(await t.db.auditLog.count({ where: { action: 'contact.crm_lead' } })).toBe(2);

    // CRM down: the error is returned and kept on the chat
    crm.failWith = new CrmError('Cannot reach the CRM: timeout', null);
    const sita = await contactId(SITA);
    res = await agent('POST', `/api/contacts/${sita}/crm-lead`);
    expect(res.json()).toMatchObject({ result: { ok: false, error: 'Cannot reach the CRM: timeout' }, contact: { crmError: 'Cannot reach the CRM: timeout' } });
    crm.failWith = null;

    // Another client's agent cannot; switched off -> 409 and no CRM block
    expect((await (await as('other-agent@avp.test'))('POST', `/api/contacts/${gita}/crm-lead`)).statusCode).toBe(403);
    await t.db.client.update({ where: { id: hdId }, data: { crmEnabled: false } });
    expect((await agent('POST', `/api/contacts/${gita}/crm-lead`)).statusCode).toBe(409);
    expect((await agent('GET', `/api/contacts/${gita}`)).json().crm).toBeNull();
  });
});
