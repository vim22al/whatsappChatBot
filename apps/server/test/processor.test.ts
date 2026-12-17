import { beforeEach, describe, expect, it } from 'vitest';
import { CALLBACK_EXTRACT_PROMPT } from '../src/bot/callback.js';
import { parseWebhook, type IncomingMessage } from '../src/bot/extract.js';
import { BotProcessor, type BotConfig } from '../src/bot/processor.js';
import { CrmLeads } from '../src/crm/leads.js';
import { CrmError } from '../src/crm/perfex.js';
import { crmOn, FakeAi, FakeCrm, FakeEvolution, makeClient, MemoryStore, n8n, secrets, silentLog, testConfig, upsert } from './helpers.js';

function msgOf(body: unknown): IncomingMessage {
  const [r] = parseWebhook(body);
  if (!r?.ok) throw new Error(`not processable: ${JSON.stringify(r)}`);
  return r.message;
}

let store: MemoryStore;
let evo: FakeEvolution;
let ai: FakeAi;
let clock: Date;

function makeProcessor(config: Partial<BotConfig> = {}) {
  return new BotProcessor({
    store,
    evolution: evo,
    ai,
    secrets,
    log: silentLog,
    config: { ...testConfig, ...config },
    now: () => clock,
  });
}

beforeEach(() => {
  store = new MemoryStore();
  evo = new FakeEvolution();
  ai = new FakeAi();
  clock = new Date('2026-12-05T10:15:00Z');
});

describe('customer messages', () => {
  it('greeting -> welcome menu sent to the JID with the stored key (payload apikey ignored)', async () => {
    const p = makeProcessor();
    const client = makeClient();
    const out = await p.processMessage(client, msgOf(upsert({ text: 'hi' })));
    expect(out).toMatchObject({ action: 'replied', source: 'menu', kind: 'welcome', status: 'sent' });
    expect(evo.sent).toEqual([{ jid: '919999999999@s.whatsapp.net', text: n8n.MENU, instance: 'vimal test', apiKey: 'test-instance-key' }]);
    expect(evo.presence).toEqual(['919999999999@s.whatsapp.net']);
    expect(store.messages.map((m) => [m.direction, m.source, m.status])).toEqual([
      ['in', 'customer', 'received'],
      ['out', 'menu', 'sent'],
    ]);
    expect(store.outgoing()[0]!.evolutionMessageId).toMatch(/^OUT-/);
    expect(store.contacts[0]).toMatchObject({ name: 'Ramesh', phone: '919999999999' });
  });

  it('menu number -> fixed reply', async () => {
    const p = makeProcessor();
    await p.processMessage(makeClient(), msgOf(upsert({ text: '3️⃣' })));
    expect(evo.sent[0]!.text).toBe(n8n.REPLIES['3']);
  });

  it('question -> AI with system prompt, history and model', async () => {
    const p = makeProcessor();
    const client = makeClient({ aiBackupModel: 'gemini-3.5-flash-lite' });
    await p.processMessage(client, msgOf(upsert({ text: 'hi' })));
    await p.processMessage(client, msgOf(upsert({ text: 'Live OPD kya hai?' })));
    expect(ai.calls).toHaveLength(1);
    const call = ai.calls[0]!;
    expect(call).toMatchObject({
      provider: 'gemini',
      model: 'gemini-3.8-flash',
      backupModel: 'gemini-3.5-flash-lite',
      apiKey: 'test-ai-key',
      baseUrl: null,
    });
    expect(call.systemPrompt).toContain('108 / 112');
    expect(call.systemPrompt).toContain('KNOWLEDGE');
    expect(call.history.map((t) => t.role)).toEqual(['user', 'model', 'user']);
    expect(call.history.at(-1)!.text).toBe('Live OPD kya hai?');
    expect(evo.sent.at(-1)!.text).toBe('AI answer');
    expect(store.outgoing().at(-1)).toMatchObject({ source: 'ai', kind: 'ai', status: 'sent' });
  });

  it('AI history is limited to the last N messages', async () => {
    const p = makeProcessor({ aiHistoryLimit: 4 });
    const client = makeClient();
    for (let i = 0; i < 5; i++) await p.processMessage(client, msgOf(upsert({ text: `question ${i}` })));
    expect(ai.calls.at(-1)!.history.length).toBeLessThanOrEqual(4);
  });

  it('AI error -> fallback reply, error stored', async () => {
    ai.failWith = new Error('quota exceeded');
    const p = makeProcessor();
    const out = await p.processMessage(makeClient(), msgOf(upsert({ text: 'price?' })));
    expect(out).toMatchObject({ action: 'replied', source: 'system', kind: 'ai_fallback', status: 'sent' });
    expect(evo.sent[0]!.text).toBe('Our team will get back to you shortly.');
    expect(store.outgoing()[0]!.error).toContain('quota exceeded');
  });

  it('no AI key saved -> fallback reply without calling any provider', async () => {
    const p = makeProcessor();
    const out = await p.processMessage(makeClient({ aiProvider: 'xai', aiApiKeyEnc: null }), msgOf(upsert({ text: 'price?' })));
    expect(out).toMatchObject({ action: 'replied', source: 'system', kind: 'ai_fallback', status: 'sent' });
    expect(ai.calls).toHaveLength(0);
    expect(store.outgoing()[0]!.error).toMatch(/No API key saved for xAI \(Grok\)/);
  });

  it('handoff -> reply, needs human, paused, admin alerted', async () => {
    const p = makeProcessor();
    const client = makeClient({ adminPhone: '+91 98765-43210' });
    const out = await p.processMessage(client, msgOf(upsert({ text: 'mujhe agent se baat karni hai' })));
    expect(out).toMatchObject({ action: 'replied', decision: 'handoff', kind: 'handoff' });
    expect(store.contacts[0]!.needsHuman).toBe(true);
    expect(store.contacts[0]!.botPausedUntil!.getTime()).toBe(clock.getTime() + testConfig.handoffPauseMs);
    expect(evo.sent.map((s) => s.jid)).toEqual(['919999999999@s.whatsapp.net', '919876543210@s.whatsapp.net']);
    expect(evo.sent[1]!.text).toContain('Needs human');

    // next message while paused: stored only
    const next = await p.processMessage(client, msgOf(upsert({ text: 'hello?' })));
    expect(next).toEqual({ action: 'stored_only', reason: 'paused' });
    expect(evo.sent).toHaveLength(2);
  });

  it('bot switched off -> stored, no reply', async () => {
    const p = makeProcessor();
    const out = await p.processMessage(makeClient({ botEnabled: false }), msgOf(upsert({ text: 'hi' })));
    expect(out).toEqual({ action: 'stored_only', reason: 'bot_disabled' });
    expect(evo.sent).toHaveLength(0);
    expect(store.messages).toHaveLength(1);
  });

  it('non-text -> "please type" once', async () => {
    const p = makeProcessor();
    const client = makeClient();
    const audio = () => msgOf(upsert({ message: { audioMessage: { seconds: 3 } }, messageType: 'audioMessage' }));
    expect(await p.processMessage(client, audio())).toMatchObject({ kind: 'non_text' });
    expect(await p.processMessage(client, audio())).toEqual({ action: 'stored_only', reason: 'non_text_already_notified' });
    await p.processMessage(client, msgOf(upsert({ text: 'hi' })));
    expect(await p.processMessage(client, audio())).toMatchObject({ kind: 'non_text' });
    expect(evo.sent.map((s) => s.text)).toEqual(['Please type your question.', n8n.MENU, 'Please type your question.']);
  });

  it('missing Evolution key -> stored as failed, no crash', async () => {
    const p = makeProcessor();
    const out = await p.processMessage(makeClient({ evolutionApiKeyEnc: null }), msgOf(upsert({ text: 'hi' })));
    expect(out).toMatchObject({ action: 'replied', status: 'failed' });
    expect(store.outgoing()[0]!.error).toContain('API key is not set');
  });

  it('Evolution failure -> status failed with error', async () => {
    evo.failWith = new Error('HTTP 500');
    const p = makeProcessor();
    await p.processMessage(makeClient(), msgOf(upsert({ text: '1' })));
    expect(store.outgoing()[0]).toMatchObject({ status: 'failed', error: 'send: HTTP 500' });
  });
});

describe('CRM leads (call requests)', () => {
  let crm: FakeCrm;
  const processor = () => {
    crm = new FakeCrm();
    const crmLeads = new CrmLeads({ crm, secrets, store, log: silentLog, now: () => clock });
    return new BotProcessor({ store, evolution: evo, ai, secrets, crmLeads, log: silentLog, config: testConfig, now: () => clock });
  };

  it('call request -> the customer gets the reply, then the lead is saved; a later request does not duplicate it', async () => {
    const p = processor();
    const client = makeClient(crmOn());
    await p.processMessage(client, msgOf(upsert({ text: 'hi' })));
    const out = await p.processMessage(client, msgOf(upsert({ text: 'please call me' })));
    expect(out).toMatchObject({ action: 'replied', decision: 'handoff', status: 'sent' });
    expect(evo.sent.at(-1)!.text).toBe('Team will contact you.');
    expect(crm.leads).toHaveLength(1);
    expect(crm.leads[0]).toMatchObject({
      name: 'Ramesh',
      phonenumber: '+919999999999',
      source: 2,
      status: 1,
      assigned: 5,
      tags: 'WhatsApp Bot',
      token: 'crm-token',
    });
    expect(crm.leads[0]!.description).toContain('Asked: "please call me"');
    expect(crm.leads[0]!.description).toContain('Bot: Team will contact you.');
    expect(store.contacts[0]).toMatchObject({ needsHuman: true, crmLeadId: 101, crmLeadAt: clock, crmError: null });

    // After the handoff pause the customer asks again: linked to the same lead
    clock = new Date(clock.getTime() + testConfig.handoffPauseMs + 60_000);
    await p.processMessage(client, msgOf(upsert({ text: 'call me' })));
    expect(crm.leads).toHaveLength(1);
    expect(crm.searches).toEqual(['9999999999', '9999999999']);
  });

  it('CRM switched off or settings incomplete -> no CRM request', async () => {
    const p = processor();
    await p.processMessage(makeClient({ ...crmOn(), crmEnabled: false }), msgOf(upsert({ text: 'call me', remoteJid: '919811111111@s.whatsapp.net' })));
    await p.processMessage(makeClient({ ...crmOn(), crmLeadStatusId: null }), msgOf(upsert({ text: 'call me', remoteJid: '919822222222@s.whatsapp.net' })));
    expect(crm.searches).toHaveLength(0);
    expect(evo.sent).toHaveLength(2);
  });

  it('CRM down -> the reply still goes out and the error is kept on the chat', async () => {
    const p = processor();
    crm.failWith = new CrmError('Cannot reach the CRM: timeout', null);
    const out = await p.processMessage(makeClient(crmOn()), msgOf(upsert({ text: 'call me' })));
    expect(out).toMatchObject({ decision: 'handoff', status: 'sent' });
    expect(store.contacts[0]).toMatchObject({ needsHuman: true, crmLeadId: null, crmError: 'Cannot reach the CRM: timeout' });
  });

  it('questions and menu replies never create leads', async () => {
    const p = processor();
    const client = makeClient(crmOn());
    await p.processMessage(client, msgOf(upsert({ text: 'hi' })));
    await p.processMessage(client, msgOf(upsert({ text: '3' })));
    await p.processMessage(client, msgOf(upsert({ text: 'OPD timing?' })));
    expect(crm.leads).toHaveLength(0);
    expect(crm.searches).toHaveLength(0);
  });
});

describe('call-back details (the client set a call-back question)', () => {
  const ASK = 'Zaroor! Ek message mein bhejein: naam, hospital ka naam aur problem.';
  const ADMIN = '919876543210@s.whatsapp.net';
  let crm: FakeCrm;
  const processor = () => {
    crm = new FakeCrm();
    const crmLeads = new CrmLeads({ crm, secrets, store, log: silentLog, now: () => clock });
    return new BotProcessor({ store, evolution: evo, ai, secrets, crmLeads, log: silentLog, config: testConfig, now: () => clock });
  };
  const client = () => makeClient({ ...crmOn(), callbackAskReply: ASK, adminPhone: '919876543210' });

  it('call request -> the question; the answer -> handoff reply, admin alert and a lead with the details', async () => {
    const p = processor();
    const c = client();
    ai.detailsReply = '```json\n{"name": "Vimal Patel", "hospital": "City Hospital", "problem": "Doctor ka OPD time galat dikh raha hai"}\n```';

    const asked = await p.processMessage(c, msgOf(upsert({ text: 'please call me' })));
    expect(asked).toMatchObject({ action: 'replied', decision: 'callback_ask', kind: 'callback_ask', status: 'sent', text: ASK });
    expect(evo.sent.map((s) => s.text)).toEqual([ASK]);
    expect(store.contacts[0]).toMatchObject({ callbackAskedAt: clock, needsHuman: false, botPausedUntil: null });
    expect(crm.leads).toHaveLength(0);

    const answer = 'Vimal Patel, City Hospital. Doctor ka OPD time galat dikh raha hai';
    const out = await p.processMessage(c, msgOf(upsert({ text: answer })));
    expect(out).toMatchObject({ action: 'replied', decision: 'callback_details', kind: 'handoff', status: 'sent', text: 'Team will contact you.' });
    expect(evo.sent.map((s) => s.jid)).toEqual(['919999999999@s.whatsapp.net', '919999999999@s.whatsapp.net', ADMIN]);
    expect(evo.sent[1]!.text).toBe('Team will contact you.');
    expect(evo.sent[2]!.text).toBe(
      '🔔 *Call back request* — Humara Doctor\nCustomer: Ramesh (+919999999999)\nName: Vimal Patel\nHospital / company: City Hospital\nProblem: Doctor ka OPD time galat dikh raha hai',
    );
    expect(store.contacts[0]).toMatchObject({
      callbackAskedAt: null,
      needsHuman: true,
      botPausedUntil: new Date(clock.getTime() + testConfig.handoffPauseMs),
      crmLeadId: 101,
      crmError: null,
    });

    // The details were read by the client's own AI, from the answer only; no AI reply was written
    const read = ai.calls.find((x) => x.systemPrompt === CALLBACK_EXTRACT_PROMPT)!;
    expect(read).toMatchObject({ provider: 'gemini', apiKey: 'test-ai-key', history: [{ role: 'user', text: answer }] });
    expect(ai.replyCalls()).toHaveLength(0);

    expect(crm.leads).toHaveLength(1);
    expect(crm.leads[0]).toMatchObject({ name: 'Vimal Patel', company: 'City Hospital', phonenumber: '+919999999999', source: 2 });
    const d = crm.leads[0]!.description;
    expect(d).toContain('Call back request on WhatsApp (Humara Doctor bot).\nName: Vimal Patel\nHospital / company: City Hospital');
    expect(d).toContain('Problem: Doctor ka OPD time galat dikh raha hai');
    expect(d).toContain(`Customer's answer: "${answer}"`);
    expect(d).toContain('WhatsApp: Ramesh, +919999999999');
    expect(d).toContain(`Bot: ${ASK}`);
  });

  it('every call-back request gets its own lead, even when the CRM has the number', async () => {
    const p = processor();
    const c = client();
    crm.leads.push({ id: 7, token: 'crm-token', name: 'Old lead', phonenumber: '+91 99999 99999' } as (typeof crm.leads)[number]);
    await p.processMessage(c, msgOf(upsert({ text: 'call me' })));
    await p.processMessage(c, msgOf(upsert({ text: 'Ramesh, Apollo Clinic, login nahi ho raha' })));
    expect(crm.leads.map((l) => l.id)).toEqual([7, 101]);
    expect(store.contacts[0]!.crmLeadId).toBe(101);
  });

  it('a call request the keywords miss -> the AI marks it, the bot asks the question instead of sending the AI text', async () => {
    const p = processor();
    const c = client();
    ai.reply = '[[CALLBACK]]';
    const asked = await p.processMessage(c, msgOf(upsert({ text: 'Sb to clear h call ke liye' })));
    expect(asked).toMatchObject({ action: 'replied', decision: 'callback_ask', kind: 'callback_ask', status: 'sent', text: ASK });
    expect(evo.sent.map((s) => s.text)).toEqual([ASK]);
    expect(store.contacts[0]!.callbackAskedAt).toEqual(clock);
    expect(store.messages.some((m) => m.text?.includes('CALLBACK'))).toBe(false);
    // The AI was told how to mark a call request
    expect(ai.replyCalls()[0]!.systemPrompt).toContain('reply with exactly [[CALLBACK]] and nothing else');

    ai.detailsReply = '{"name": "Vimal", "organization": "Demo Hospital", "problem": "Registration karna hai"}';
    await p.processMessage(c, msgOf(upsert({ text: 'Vimal\nDemo Hospital\nMje registration Krna h full details ke sath' })));
    expect(crm.leads).toHaveLength(1);
    expect(crm.leads[0]).toMatchObject({ name: 'Vimal', company: 'Demo Hospital' });
    expect(crm.leads[0]!.description).toContain('Problem: Registration karna hai');
  });

  it('details sent with the call request -> saved at once, without asking; the number they wrote goes into the lead', async () => {
    const p = processor();
    const c = client();
    ai.reply = '[[CALLBACK]]';
    ai.detailsReply = '{"name": "Vimal", "organization": "Demo Hospital", "phone": "+91 98765 43210", "problem": "Registration karni hai"}';
    const text = 'Vimal\nDemo Hospital\n9876543210\nMje registration Krna h full details ke sath';
    const out = await p.processMessage(c, msgOf(upsert({ text })));
    expect(out).toMatchObject({ action: 'replied', decision: 'callback_details', kind: 'handoff', status: 'sent', text: 'Team will contact you.' });
    expect(evo.sent.map((s) => s.text)).toEqual(['Team will contact you.', expect.stringContaining('Phone: +919876543210')]);
    expect(evo.sent.some((s) => s.text === ASK)).toBe(false);
    expect(store.contacts[0]).toMatchObject({ callbackAskedAt: null, needsHuman: true, crmLeadId: 101 });
    expect(crm.leads[0]).toMatchObject({ name: 'Vimal', company: 'Demo Hospital', phonenumber: '+919876543210' });
    const d = crm.leads[0]!.description;
    expect(d).toContain('Phone: +919876543210');
    expect(d).toContain('Problem: Registration karni hai');
    expect(d).toContain('WhatsApp: Ramesh, +919999999999');
    // The details were read from that one message
    expect(ai.calls.find((x) => x.systemPrompt === CALLBACK_EXTRACT_PROMPT)!.history).toEqual([{ role: 'user', text }]);
  });

  it('a keyword with too few details still gets the question; short ones are not even read', async () => {
    const p = processor();
    const c = client();
    ai.detailsReply = '{"name": "Vimal", "organization": null, "phone": "9876543210", "problem": null}';
    expect(await p.processMessage(c, msgOf(upsert({ text: 'call me' })))).toMatchObject({ decision: 'callback_ask' });
    expect(ai.calls).toHaveLength(0);
    // Another customer: name and number only -> read, but not enough, so the question still goes out
    const other = '918888888888@s.whatsapp.net';
    expect(await p.processMessage(c, msgOf(upsert({ remoteJid: other, text: 'Vimal here, 9876543210, please call me' })))).toMatchObject({
      decision: 'callback_ask',
      text: ASK,
    });
    expect(ai.calls).toHaveLength(1);
    expect(crm.leads).toHaveLength(0);
  });

  it('the marker inside a longer AI answer still counts; without a question the AI-marked request hands off at once', async () => {
    const p = processor();
    ai.reply = 'Sure! [[ callback ]]';
    const out = await p.processMessage(makeClient({ ...crmOn(), adminPhone: '919876543210' }), msgOf(upsert({ text: 'mujhe phone pe samjhao' })));
    expect(out).toMatchObject({ decision: 'handoff', kind: 'handoff', text: 'Team will contact you.' });
    expect(evo.sent.map((s) => s.text)).toEqual(['Team will contact you.', expect.stringContaining('mujhe phone pe samjhao')]);
    expect(store.contacts[0]).toMatchObject({ needsHuman: true, crmLeadId: 101 });
  });

  it('the answer may contain a call keyword, and greetings or menu numbers sent meanwhile are answered as usual', async () => {
    const p = processor();
    const c = client();
    await p.processMessage(c, msgOf(upsert({ text: 'agent' })));
    expect(await p.processMessage(c, msgOf(upsert({ text: 'hi' })))).toMatchObject({ kind: 'welcome' });
    expect(await p.processMessage(c, msgOf(upsert({ text: '3' })))).toMatchObject({ kind: 'menu_item' });
    expect(store.contacts[0]!.callbackAskedAt).toEqual(clock);

    const out = await p.processMessage(c, msgOf(upsert({ text: 'Sita, Sunrise Hospital, please call me back' })));
    expect(out).toMatchObject({ decision: 'callback_details' });
    expect(ai.calls.at(-1)!.history).toEqual([{ role: 'user', text: 'Sita, Sunrise Hospital, please call me back' }]);
  });

  it('details the AI cannot read -> the lead keeps the answer as it was written', async () => {
    const p = processor();
    const c = client();
    ai.detailsReply = 'Sorry, I cannot help with that.';
    await p.processMessage(c, msgOf(upsert({ text: 'call me' })));
    await p.processMessage(c, msgOf(upsert({ text: 'mera naam Gita, clinic Shanti' })));
    expect(crm.leads[0]).toMatchObject({ name: 'Ramesh', company: '' });
    expect(crm.leads[0]!.description).toContain(`Customer's answer: "mera naam Gita, clinic Shanti"`);
    expect(evo.sent.at(-1)!.text).toContain('Message: "mera naam Gita, clinic Shanti"');
  });

  it('no answer -> after the wait the request is saved without details and nothing is sent to the customer', async () => {
    const p = processor();
    const c = client();
    await p.processMessage(c, msgOf(upsert({ text: 'call me' })));
    const contact = store.contacts[0]!;

    clock = new Date(clock.getTime() + testConfig.callbackWaitMs - 60_000);
    expect(await p.expireCallback(c, contact)).toBe(false);
    expect(crm.leads).toHaveLength(0);

    clock = new Date(clock.getTime() + 2 * 60_000);
    expect(await p.expireCallback(c, contact)).toBe(true);
    expect(evo.sent.map((s) => s.jid)).toEqual(['919999999999@s.whatsapp.net', ADMIN]);
    expect(evo.sent[1]!.text).toContain('No details sent.');
    expect(store.contacts[0]).toMatchObject({ callbackAskedAt: null, needsHuman: true, botPausedUntil: null, crmLeadId: 101 });
    expect(crm.leads[0]!.description).toContain('The customer did not send their details.');
    expect(ai.calls).toHaveLength(0);

    // Already saved: a second sweep does nothing
    expect(await p.expireCallback(c, contact)).toBe(false);
    expect(crm.leads).toHaveLength(1);
  });

  it('an answered request is not saved again by the sweep', async () => {
    const p = processor();
    const c = client();
    await p.processMessage(c, msgOf(upsert({ text: 'call me' })));
    await p.processMessage(c, msgOf(upsert({ text: 'Ramesh, City Hospital, OPD' })));
    clock = new Date(clock.getTime() + testConfig.callbackWaitMs + 60_000);
    expect(await p.expireCallback(c, store.contacts[0]!)).toBe(false);
    expect(crm.leads).toHaveLength(1);
  });

  it('CRM off -> the details still reach the admin and the chat is handed over', async () => {
    const p = processor();
    const c = makeClient({ callbackAskReply: ASK, adminPhone: '919876543210' });
    ai.detailsReply = '{"name": "Ramesh", "organization": null, "problem": "Billing"}';
    await p.processMessage(c, msgOf(upsert({ text: 'call me' })));
    await p.processMessage(c, msgOf(upsert({ text: 'Ramesh, billing issue' })));
    expect(crm.leads).toHaveLength(0);
    expect(evo.sent.at(-1)!.text).toContain('Name: Ramesh\nProblem: Billing');
    expect(store.contacts[0]).toMatchObject({ needsHuman: true, callbackAskedAt: null });
  });
});

describe('dedup', () => {
  it('the same Evolution message id is processed once', async () => {
    const p = makeProcessor();
    const client = makeClient();
    const body = upsert({ text: 'hi', id: '3EB0DUPLICATE' });
    const first = await p.processMessage(client, msgOf(body));
    const second = await p.processMessage(client, msgOf(body));
    expect(first.action).toBe('replied');
    expect(second).toEqual({ action: 'duplicate' });
    expect(evo.sent).toHaveLength(1);
    expect(store.messages.filter((m) => m.direction === 'in')).toHaveLength(1);
  });

  it('concurrent duplicate webhooks through the queue -> one reply', async () => {
    const p = makeProcessor();
    const client = makeClient();
    const body = upsert({ text: 'hi', id: '3EB0RACE' });
    p.enqueueWebhook(client, body);
    p.enqueueWebhook(client, body);
    p.enqueueWebhook(client, body);
    await p.idle();
    expect(evo.sent).toHaveLength(1);
  });

  it('the same id for two different clients is not a duplicate', async () => {
    const p = makeProcessor();
    await p.processMessage(makeClient({ id: 'a' }), msgOf(upsert({ text: 'hi', id: 'SAME' })));
    await p.processMessage(makeClient({ id: 'b', slug: 'b' }), msgOf(upsert({ text: 'hi', id: 'SAME' })));
    expect(evo.sent).toHaveLength(2);
  });
});

describe('fromMe (human takeover from the phone)', () => {
  it('stores an agent message, pauses 30 min, never replies', async () => {
    const p = makeProcessor();
    const client = makeClient();
    const out = await p.processMessage(client, msgOf(upsert({ fromMe: true, text: 'Ji, main Vimal bol raha hoon', pushName: 'AVP' })));
    expect(out).toEqual({ action: 'agent_message', pausedUntil: new Date(clock.getTime() + 30 * 60_000) });
    expect(evo.sent).toHaveLength(0);
    expect(store.messages[0]).toMatchObject({ direction: 'out', source: 'agent', kind: 'phone', status: 'sent' });
    expect(store.contacts[0]!.name).toBeNull(); // pushName of our own message is not the customer's name

    expect(await p.processMessage(client, msgOf(upsert({ text: 'hi' })))).toEqual({ action: 'stored_only', reason: 'paused' });

    clock = new Date(clock.getTime() + 31 * 60_000);
    expect(await p.processMessage(client, msgOf(upsert({ text: 'hi' })))).toMatchObject({ action: 'replied' });
  });

  it('does not shorten a longer pause (e.g. after a handoff)', async () => {
    const p = makeProcessor();
    const client = makeClient();
    await p.processMessage(client, msgOf(upsert({ text: 'agent' })));
    const handoffUntil = store.contacts[0]!.botPausedUntil!;
    await p.processMessage(client, msgOf(upsert({ fromMe: true, text: 'Calling you now' })));
    expect(store.contacts[0]!.botPausedUntil).toEqual(handoffUntil);
  });

  it('an echo of our own bot reply (same id) is ignored and does not pause', async () => {
    const p = makeProcessor();
    const client = makeClient();
    await p.processMessage(client, msgOf(upsert({ text: '1' })));
    const sentId = store.outgoing()[0]!.evolutionMessageId!;
    const echo = await p.processMessage(client, msgOf(upsert({ fromMe: true, id: sentId, text: n8n.REPLIES['1'] })));
    expect(echo).toEqual({ action: 'echo' });
    expect(store.contacts[0]!.botPausedUntil).toBeNull();
  });

  it('an echo with an unknown id but the same text as a recent bot reply is ignored', async () => {
    const p = makeProcessor();
    const client = makeClient();
    await p.processMessage(client, msgOf(upsert({ text: '2' })));
    const echo = await p.processMessage(client, msgOf(upsert({ fromMe: true, id: 'OTHER', text: n8n.REPLIES['2'] })));
    expect(echo).toEqual({ action: 'echo' });
  });
});

describe('queue and rate limits', () => {
  it('processes one contact in order, one at a time', async () => {
    const p = makeProcessor();
    const client = makeClient();
    for (const t of ['1', '2', '3', '4']) p.enqueueWebhook(client, upsert({ text: t }));
    await p.idle();
    expect(evo.sent.map((s) => s.text)).toEqual(['1', '2', '3', '4'].map((k) => n8n.REPLIES[k]));
  });

  it('waits at least the contact gap between two replies', async () => {
    const p = makeProcessor({ contactReplyGapMs: 300 });
    const client = makeClient();
    const times: number[] = [];
    const orig = evo.sendText.bind(evo);
    evo.sendText = async (...args) => {
      times.push(Date.now());
      return orig(...args);
    };
    p.enqueueWebhook(client, upsert({ text: '1' }));
    p.enqueueWebhook(client, upsert({ text: '2' }));
    await p.idle();
    expect(times).toHaveLength(2);
    expect(times[1]! - times[0]!).toBeGreaterThanOrEqual(290);
  });

  it('different contacts are not blocked by each other', async () => {
    const p = makeProcessor();
    const client = makeClient();
    p.enqueueWebhook(client, upsert({ text: 'hi', remoteJid: '911111111111@s.whatsapp.net' }));
    p.enqueueWebhook(client, upsert({ text: 'hi', remoteJid: '912222222222@s.whatsapp.net' }));
    await p.idle();
    expect(new Set(evo.sent.map((s) => s.jid)).size).toBe(2);
  });

  it('skipped events (groups, status) never reach the store', async () => {
    const p = makeProcessor();
    const client = makeClient();
    p.enqueueWebhook(client, upsert({ remoteJid: '120363012345678901@g.us' }));
    p.enqueueWebhook(client, upsert({ remoteJid: 'status@broadcast' }));
    p.enqueueWebhook(client, upsert({ event: 'messages.update' }));
    await p.idle();
    expect(store.messages).toHaveLength(0);
    expect(evo.sent).toHaveLength(0);
  });
});
