import { randomBytes } from 'node:crypto';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { CRM_LEAD_TAG, CrmLeads, crmLeadUrl, crmSafe, leadDescription, leadName } from '../src/crm/leads.js';
import { CrmError, normalizeCrmUrl, PerfexClient, type NewLead } from '../src/crm/perfex.js';
import type { Contact, Message } from '../src/db.js';
import { SecretBox } from '../src/lib/crypto.js';
import { crmOn, FakeCrm, makeClient, MemoryStore, secrets, silentLog } from './helpers.js';

type Reply = { status: number; body?: unknown; raw?: string } | Error;

function mockFetch(responses: Reply[]) {
  const calls: { url: string; init: RequestInit }[] = [];
  let i = 0;
  vi.stubGlobal('fetch', async (url: string, init: RequestInit) => {
    calls.push({ url, init });
    const r = responses[Math.min(i++, responses.length - 1)]!;
    if (r instanceof Error) throw r;
    return new Response(r.raw ?? (r.body === undefined ? '' : JSON.stringify(r.body)), { status: r.status });
  });
  return calls;
}

afterEach(() => vi.unstubAllGlobals());

const conn = { baseUrl: 'https://crm.example.test/admin/', token: 'tok' };
const lead: NewLead = {
  name: 'Ramesh',
  phonenumber: '+919811111111',
  source: 2,
  status: 1,
  assigned: 5,
  company: '',
  description: 'Call request',
  tags: CRM_LEAD_TAG,
};

describe('PerfexClient', () => {
  it('normalizes the CRM address an admin pastes', () => {
    expect(normalizeCrmUrl('https://ai.lyicrm.com/admin/')).toBe('https://ai.lyicrm.com');
    expect(normalizeCrmUrl(' https://ai.lyicrm.com/admin/authentication ')).toBe('https://ai.lyicrm.com');
    expect(normalizeCrmUrl('https://x.test/crm/api/leads')).toBe('https://x.test/crm');
    expect(normalizeCrmUrl('https://api.example.com/')).toBe('https://api.example.com');
  });

  it('createLead: POST <crm>/api/leads with the authtoken header and a form body; reads record_id', async () => {
    const calls = mockFetch([{ status: 200, body: { status: true, message: 'Lead add successful.', record_id: 42 } }]);
    expect(await new PerfexClient().createLead(conn, lead)).toEqual({ id: 42 });
    expect(calls[0]!.url).toBe('https://crm.example.test/api/leads');
    expect(calls[0]!.init.method).toBe('POST');
    expect((calls[0]!.init.headers as Record<string, string>).authtoken).toBe('tok');
    expect(Object.fromEntries(calls[0]!.init.body as URLSearchParams)).toEqual({
      name: 'Ramesh',
      phonenumber: '+919811111111',
      source: '2',
      status: '1',
      assigned: '5',
      description: 'Call request',
      tags: 'WhatsApp Bot',
    });
  });

  it('createLead: older module versions answer without the id', async () => {
    mockFetch([{ status: 200, body: { status: true, message: 'Lead add successful.' } }]);
    expect(await new PerfexClient().createLead(conn, lead)).toEqual({ id: null });
  });

  it('createLead: a validation error says which field', async () => {
    mockFetch([{ status: 422, body: { status: false, error: { source: 'The Source field is required.' } } }]);
    const err = await new PerfexClient().createLead(conn, lead).catch((e: unknown) => e);
    expect(err).toBeInstanceOf(CrmError);
    expect((err as CrmError).status).toBe(422);
    expect((err as Error).message).toMatch(/Source field is required/);
  });

  it('createLead: { status: false } with HTTP 200 is a failure too', async () => {
    mockFetch([{ status: 200, body: { status: false, message: 'Lead add fail.' } }]);
    await expect(new PerfexClient().createLead(conn, lead)).rejects.toThrow(/Lead add fail/);
  });

  it('findLeadsByPhone: searches the last 10 digits and keeps only the same number', async () => {
    const calls = mockFetch([
      {
        status: 200,
        body: [
          { id: '7', name: 'A', phonenumber: '+91 98111 11111' },
          { id: '9', name: 'B', phonenumber: '09811111111' },
          { id: '8', name: 'C', phonenumber: '+44 98111 111112' },
          { id: '6', name: 'D (email matched)', phonenumber: '' },
        ],
      },
    ]);
    const found = await new PerfexClient().findLeadsByPhone(conn, '919811111111');
    expect(found.map((l) => l.id)).toEqual([7, 9]);
    expect(calls[0]!.url).toBe('https://crm.example.test/api/leads/search/9811111111');
    expect(calls[0]!.init.method).toBe('GET');
  });

  it('findLeadsByPhone: the paginated { data } answer works too; "No data" is an empty list', async () => {
    mockFetch([{ status: 200, body: { data: [{ id: 3, name: 'A', phonenumber: '9811111111' }], meta: {} } }]);
    expect(await new PerfexClient().findLeadsByPhone(conn, '919811111111')).toHaveLength(1);
    mockFetch([{ status: 404, body: { status: false, message: 'No data were found' } }]);
    expect(await new PerfexClient().findLeadsByPhone(conn, '919811111111')).toEqual([]);
  });

  it('a missing or wrong token explains where tokens are made', async () => {
    mockFetch([{ status: 404, body: { status: false, message: 'Token is not defined.' } }]);
    await expect(new PerfexClient().findLeadsByPhone(conn, '919811111111')).rejects.toThrow(/API Management/);
  });

  it('403 asks for the Leads permissions', async () => {
    mockFetch([{ status: 403, body: { status: false, message: 'You do not have permission' } }]);
    await expect(new PerfexClient().createLead(conn, lead)).rejects.toThrow(/Leads permissions "get" and "create"/);
  });

  it('an HTML page (wrong address, API module off) and a network error are clear errors', async () => {
    mockFetch([{ status: 404, raw: '<!doctype html><html><body>Not found</body></html>' }]);
    await expect(new PerfexClient().testConnection(conn)).rejects.toThrow(/did not answer like the Perfex REST API/);
    mockFetch([new TypeError('fetch failed')]);
    await expect(new PerfexClient().testConnection(conn)).rejects.toThrow(/Cannot reach the CRM: fetch failed/);
  });

  it('testConnection: a search with no match means the address, token and permission work', async () => {
    const calls = mockFetch([{ status: 404, body: { status: false, message: 'No data were found' } }]);
    await expect(new PerfexClient().testConnection(conn)).resolves.toBeUndefined();
    expect(calls[0]!.url).toBe('https://crm.example.test/api/leads/search/avp-connection-test');
  });

  it('never retries (a retried create could make the lead twice)', async () => {
    const calls = mockFetch([{ status: 502, raw: 'Bad gateway' }]);
    await expect(new PerfexClient().createLead(conn, lead)).rejects.toThrow(CrmError);
    expect(calls).toHaveLength(1);
  });
});

function msg(direction: 'in' | 'out', text: string | null, extra: Partial<Message> = {}): Message {
  return {
    id: `m_${Math.random()}`,
    clientId: 'client_hd',
    contactId: 'ct_1',
    direction,
    source: direction === 'in' ? 'customer' : 'menu',
    kind: null,
    messageType: 'conversation',
    text,
    evolutionMessageId: null,
    status: direction === 'in' ? 'received' : 'sent',
    error: null,
    createdAt: new Date(),
    ...extra,
  };
}

describe('lead text', () => {
  const contact = { name: 'Gita 🌸', phone: '919833333333', jid: '919833333333@s.whatsapp.net' };

  it('name: WhatsApp name without emoji, else the number', () => {
    expect(leadName(contact)).toBe('Gita');
    expect(leadName({ ...contact, name: '🌸' })).toBe('WhatsApp +919833333333');
    expect(leadName({ name: null, phone: null, jid: '12345@lid' })).toBe('WhatsApp 12345');
  });

  it('description: why, who, what they asked, and the chat without failed sends or emoji', () => {
    const text = leadDescription({
      clientName: 'Humara Doctor',
      trigger: 'call_request',
      contact,
      history: [
        msg('in', 'hi'),
        msg('out', 'Hello 🙏 Welcome!\nReply with a number'),
        msg('out', 'lost', { status: 'failed' }),
        msg('in', null, { messageType: 'audioMessage' }),
        msg('out', 'Typed by staff', { source: 'agent', kind: 'manual' }),
        msg('in', 'please call me back'),
      ],
    });
    expect(text).toBe(
      [
        'Call request on WhatsApp (Humara Doctor bot).',
        'Customer: Gita, +919833333333',
        'Asked: "please call me back"',
        '',
        'Recent chat (oldest first):',
        'Customer: hi',
        'Bot: Hello Welcome! Reply with a number',
        'Customer: [audioMessage]',
        'Team: Typed by staff',
        'Customer: please call me back',
      ].join('\n'),
    );
    expect(crmSafe('a🙏b1️⃣')).toBe('ab1️⃣');
  });

  it('description: manual save names the user; long chats are cut', () => {
    const text = leadDescription({
      clientName: 'Humara Doctor',
      trigger: 'manual',
      byUser: 'agent@avp.test',
      contact,
      history: Array.from({ length: 30 }, () => msg('in', 'x'.repeat(1000))),
    });
    expect(text.startsWith('Saved from the WhatsApp inbox (Humara Doctor) by agent@avp.test.')).toBe(true);
    expect(text.length).toBeLessThanOrEqual(4000);
  });

  it('lead link opens the lead in the Perfex admin', () => {
    expect(crmLeadUrl('https://ai.lyicrm.com/admin', 12)).toBe('https://ai.lyicrm.com/admin/leads/index/12');
  });
});

describe('CrmLeads', () => {
  let store: MemoryStore;
  let crm: FakeCrm;
  let leads: CrmLeads;
  let contact: Contact;
  const client = makeClient(crmOn());
  const now = new Date('2026-12-09T10:00:00Z');

  beforeEach(async () => {
    store = new MemoryStore();
    crm = new FakeCrm();
    leads = new CrmLeads({ crm, secrets, store, log: silentLog, now: () => now });
    contact = await store.upsertContact({
      clientId: client.id,
      jid: '919811111111@s.whatsapp.net',
      phone: '919811111111',
      name: 'Ramesh',
      touchSeen: true,
      now,
    });
    await store.insertMessage({ clientId: client.id, contactId: contact.id, direction: 'in', source: 'customer', text: 'call me', status: 'received' });
  });

  it('creates the lead with the client ids, the number and the chat, and stores the lead id', async () => {
    const res = await leads.push(client, contact, { trigger: 'call_request' });
    expect(res).toEqual({ ok: true, action: 'created', leadId: 101 });
    expect(crm.leads).toEqual([
      expect.objectContaining({
        name: 'Ramesh',
        phonenumber: '+919811111111',
        source: 2,
        status: 1,
        assigned: 5,
        tags: 'WhatsApp Bot',
        token: 'crm-token',
        description: expect.stringContaining('Asked: "call me"'),
      }),
    ]);
    expect(store.contacts[0]).toMatchObject({ crmLeadId: 101, crmLeadAt: now, crmError: null });
  });

  it('links the existing lead with the same number instead of making a duplicate', async () => {
    await crm.createLead({ baseUrl: '', token: 'crm-token' }, { ...lead, phonenumber: '098111 11111' });
    const res = await leads.push(client, contact, { trigger: 'call_request' });
    expect(res).toEqual({ ok: true, action: 'existing', leadId: 101 });
    expect(crm.leads).toHaveLength(1);
    expect(store.contacts[0]!.crmLeadId).toBe(101);
  });

  it('finds the new id by phone when the CRM does not return it', async () => {
    crm.returnsId = false;
    expect(await leads.push(client, contact, { trigger: 'call_request' })).toEqual({ ok: true, action: 'created', leadId: 101 });
  });

  it('without a number (hidden by WhatsApp) the linked lead is reused', async () => {
    const hidden = { ...contact, phone: null, crmLeadId: 55 };
    expect(await leads.push(client, hidden, { trigger: 'call_request' })).toEqual({ ok: true, action: 'existing', leadId: 55 });
    expect(crm.leads).toHaveLength(0);
  });

  it('a CRM error is stored on the contact and never thrown', async () => {
    crm.failWith = new CrmError('Cannot reach the CRM: timeout', null);
    expect(await leads.push(client, contact, { trigger: 'call_request' })).toEqual({ ok: false, error: 'Cannot reach the CRM: timeout' });
    expect(store.contacts[0]).toMatchObject({ crmLeadId: null, crmLeadAt: now, crmError: 'Cannot reach the CRM: timeout' });
    // the next success clears it
    crm.failWith = null;
    await leads.push(client, contact, { trigger: 'manual', byUser: 'a@b.test' });
    expect(store.contacts[0]).toMatchObject({ crmLeadId: 101, crmError: null });
  });

  it('a token saved with another encryption key gives a clear error', async () => {
    const other = new SecretBox(randomBytes(32).toString('base64'));
    const res = await leads.push(makeClient(crmOn('x', other)), contact, { trigger: 'call_request' });
    expect(res).toEqual({ ok: false, error: expect.stringMatching(/cannot be read .*Enter the token again/) });
    expect(crm.searches).toHaveLength(0);
  });

  it('incomplete settings: nothing is sent', async () => {
    const res = await leads.push(makeClient({ ...crmOn(), crmAssignedStaffId: null }), contact, { trigger: 'call_request' });
    expect(res).toEqual({ ok: false, error: 'Add the lead source, lead status and assigned staff ids first' });
    expect(crm.searches).toHaveLength(0);
  });
});
