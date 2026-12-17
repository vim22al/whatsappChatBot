import { randomBytes, randomUUID } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { pino } from 'pino';
import type { AiReplier, AiRequest } from '../src/bot/ai.js';
import { CALLBACK_EXTRACT_PROMPT } from '../src/bot/callback.js';
import type { BotConfig, ClientWithMenu } from '../src/bot/processor.js';
import type { BotStore, ContactPatch, NewMessage, Status } from '../src/bot/store.js';
import type { CrmApi, CrmConn, FoundLead, NewLead } from '../src/crm/perfex.js';
import type { Contact, Message } from '../src/db.js';
import type { EvolutionApi, EvolutionConn } from '../src/evolution/client.js';
import { SecretBox } from '../src/lib/crypto.js';

export const silentLog = pino({ level: 'silent' });
export const secrets = new SecretBox(randomBytes(32).toString('base64'));

const seedDir = join(import.meta.dirname, '..', 'prisma', 'seed-data');
export const n8n = JSON.parse(readFileSync(join(import.meta.dirname, 'fixtures', 'n8n-menu-replies.json'), 'utf8')) as {
  MENU: string;
  REPLIES: Record<string, string>;
  GREETINGS: string[];
};
const menuSeed = JSON.parse(readFileSync(join(seedDir, 'humara-doctor.menu.json'), 'utf8')) as {
  welcomeMenu: string;
  greetingKeywords: string[];
  menuItems: { key: string; title: string; reply: string; sortOrder: number }[];
};

/** Humara Doctor client as seeded, with overrides. */
export function makeClient(overrides: Partial<ClientWithMenu> = {}): ClientWithMenu {
  const id = overrides.id ?? 'client_hd';
  return {
    id,
    name: 'Humara Doctor',
    slug: 'humara-doctor',
    isActive: true,
    evolutionUrl: 'https://evo.example.test',
    instanceName: 'vimal test',
    evolutionApiKeyEnc: secrets.encrypt('test-instance-key'),
    webhookSecretEnc: secrets.encrypt('s3cret'),
    adminPhone: null,
    aiProvider: 'gemini',
    aiModel: 'gemini-3.8-flash',
    aiBackupModel: null,
    aiApiKeyEnc: secrets.encrypt('test-ai-key'),
    aiBaseUrl: null,
    isHealthcare: true,
    botEnabled: true,
    systemPrompt: 'You are the assistant of Humara Doctor.',
    knowledgeBase: '## About\n- Humara Doctor is a hospital management platform.',
    welcomeMenu: menuSeed.welcomeMenu,
    greetingKeywords: menuSeed.greetingKeywords,
    handoffKeywords: ['agent', 'human', 'call me', 'baat karni hai'],
    handoffReply: 'Team will contact you.',
    callbackAskReply: '',
    nonTextReply: 'Please type your question.',
    fallbackReply: 'Our team will get back to you shortly.',
    crmEnabled: false,
    crmUrl: null,
    crmApiTokenEnc: null,
    crmLeadSourceId: null,
    crmLeadStatusId: null,
    crmAssignedStaffId: null,
    createdAt: new Date(),
    updatedAt: new Date(),
    menuItems: menuSeed.menuItems.map((m) => ({ ...m, id: `mi_${m.key}`, clientId: id })),
    ...overrides,
  };
}

export const testConfig: BotConfig = {
  dryRun: false,
  humanTakeoverPauseMs: 30 * 60_000,
  handoffPauseMs: 24 * 3_600_000,
  callbackWaitMs: 30 * 60_000,
  contactReplyGapMs: 0,
  instanceRateLimitPerMinute: 1000,
  typingDelayMs: 1,
  aiHistoryLimit: 10,
  maxConcurrentJobs: 10,
};

/** In-memory BotStore with the same unique rule as the DB: (clientId, evolutionMessageId). */
export class MemoryStore implements BotStore {
  contacts: Contact[] = [];
  messages: Message[] = [];
  private seq = 0;

  async upsertContact(input: Parameters<BotStore['upsertContact']>[0]): Promise<Contact> {
    const existing = this.contacts.find((c) => c.clientId === input.clientId && c.jid === input.jid);
    if (existing) {
      if (input.phone) existing.phone = input.phone;
      if (input.name) existing.name = input.name;
      if (input.touchSeen) existing.lastSeenAt = input.now;
      existing.lastMessageAt = input.now;
      return { ...existing };
    }
    const contact: Contact = {
      id: `ct_${++this.seq}`,
      clientId: input.clientId,
      jid: input.jid,
      phone: input.phone,
      name: input.name,
      botPausedUntil: null,
      needsHuman: false,
      awaitingText: false,
      tags: [],
      firstSeenAt: input.now,
      lastSeenAt: input.now,
      lastMessageAt: input.now,
      callbackAskedAt: null,
      crmLeadId: null,
      crmLeadAt: null,
      crmError: null,
    };
    this.contacts.push(contact);
    return { ...contact };
  }

  async insertMessage(input: NewMessage): Promise<Message | null> {
    if (
      input.evolutionMessageId &&
      this.messages.some((m) => m.clientId === input.clientId && m.evolutionMessageId === input.evolutionMessageId)
    ) {
      return null;
    }
    const msg: Message = {
      id: `msg_${++this.seq}`,
      clientId: input.clientId,
      contactId: input.contactId,
      direction: input.direction,
      source: input.source,
      kind: input.kind ?? null,
      messageType: input.messageType ?? null,
      text: input.text,
      evolutionMessageId: input.evolutionMessageId ?? null,
      status: input.status,
      error: input.error ?? null,
      createdAt: new Date(),
    };
    this.messages.push(msg);
    return { ...msg };
  }

  async messageIdExists(clientId: string, id: string): Promise<boolean> {
    return this.messages.some((m) => m.clientId === clientId && m.evolutionMessageId === id);
  }

  async updateMessage(id: string, patch: { status: Status; evolutionMessageId?: string | null; error?: string | null }) {
    const m = this.messages.find((x) => x.id === id);
    if (m) Object.assign(m, patch);
  }

  async recentMessages(contactId: string, limit: number): Promise<Message[]> {
    return this.messages.filter((m) => m.contactId === contactId).slice(-limit);
  }

  async appSentTextSince(contactId: string, text: string, since: Date): Promise<boolean> {
    return this.messages.some(
      (m) =>
        m.contactId === contactId &&
        m.direction === 'out' &&
        (['menu', 'ai', 'system'].includes(m.source) || (m.source === 'agent' && m.kind === 'manual')) &&
        m.text === text &&
        m.createdAt >= since,
    );
  }

  async updateContact(id: string, patch: ContactPatch): Promise<Contact> {
    const c = this.contacts.find((x) => x.id === id);
    if (!c) throw new Error('contact not found');
    Object.assign(c, patch);
    return { ...c };
  }

  async findContact(id: string): Promise<Contact | null> {
    const c = this.contacts.find((x) => x.id === id);
    return c ? { ...c } : null;
  }

  outgoing(): Message[] {
    return this.messages.filter((m) => m.direction === 'out');
  }
}

export class FakeEvolution implements EvolutionApi {
  sent: { jid: string; text: string; instance: string; apiKey: string }[] = [];
  presence: string[] = [];
  webhooks: { instance: string; url: string; apiKey: string }[] = [];
  state = 'open';
  failWith: Error | null = null;

  async sendPresence(_conn: EvolutionConn, jid: string): Promise<void> {
    this.presence.push(jid);
  }

  async sendText(conn: EvolutionConn, jid: string, text: string): Promise<{ messageId: string | null }> {
    if (this.failWith) throw this.failWith;
    this.sent.push({ jid, text, instance: conn.instance, apiKey: conn.apiKey });
    return { messageId: `OUT-${randomUUID()}` };
  }

  async connectionState(): Promise<{ state: string; raw: unknown }> {
    if (this.failWith) throw this.failWith;
    return { state: this.state, raw: {} };
  }

  async setWebhook(conn: EvolutionConn, url: string): Promise<unknown> {
    if (this.failWith) throw this.failWith;
    this.webhooks.push({ instance: conn.instance, url, apiKey: conn.apiKey });
    return {};
  }
}

/** CRM settings that make the bot push call requests (Perfex ids 2 / 1 / 5). */
export function crmOn(token = 'crm-token', box: SecretBox = secrets) {
  return {
    crmEnabled: true,
    crmUrl: 'https://crm.example.test',
    crmApiTokenEnc: box.encrypt(token),
    crmLeadSourceId: 2,
    crmLeadStatusId: 1,
    crmAssignedStaffId: 5,
  };
}

/** In-memory Perfex: leads are matched by the last 10 digits of the phone, like the real search. */
export class FakeCrm implements CrmApi {
  leads: (NewLead & { id: number; token: string })[] = [];
  searches: string[] = [];
  tests: CrmConn[] = [];
  failWith: Error | null = null;
  /** Older module versions answer a create without the new id */
  returnsId = true;
  private seq = 100;

  async findLeadsByPhone(conn: CrmConn, phoneDigits: string): Promise<FoundLead[]> {
    if (this.failWith) throw this.failWith;
    const tail = phoneDigits.replace(/\D/g, '').slice(-10);
    this.searches.push(tail);
    return this.leads
      .filter((l) => l.token === conn.token && l.phonenumber.replace(/\D/g, '').endsWith(tail))
      .map((l) => ({ id: l.id, name: l.name, phonenumber: l.phonenumber }));
  }

  async createLead(conn: CrmConn, lead: NewLead): Promise<{ id: number | null }> {
    if (this.failWith) throw this.failWith;
    const id = ++this.seq;
    this.leads.push({ ...lead, id, token: conn.token });
    return { id: this.returnsId ? id : null };
  }

  async testConnection(conn: CrmConn): Promise<void> {
    this.tests.push(conn);
    if (this.failWith) throw this.failWith;
  }
}

export class FakeAi implements AiReplier {
  calls: AiRequest[] = [];
  reply = 'AI answer';
  /** Answer to the call-back details question (the extraction prompt), as the model would send it */
  detailsReply = '{"name": null, "organization": null, "problem": null}';
  failWith: Error | null = null;

  async generate(req: AiRequest): Promise<string> {
    this.calls.push(req);
    if (this.failWith) throw this.failWith;
    return req.systemPrompt === CALLBACK_EXTRACT_PROMPT ? this.detailsReply : this.reply;
  }

  /** Calls made to answer customers (without the call-back details extraction) */
  replyCalls(): AiRequest[] {
    return this.calls.filter((c) => c.systemPrompt !== CALLBACK_EXTRACT_PROMPT);
  }
}

/** Realistic Evolution v2 messages.upsert payload. */
export function upsert(opts: {
  text?: string;
  message?: Record<string, unknown>;
  messageType?: string;
  remoteJid?: string;
  fromMe?: boolean;
  id?: string;
  pushName?: string;
  keyExtra?: Record<string, unknown>;
  event?: string;
}) {
  const remoteJid = opts.remoteJid ?? '919999999999@s.whatsapp.net';
  return {
    event: opts.event ?? 'messages.upsert',
    instance: 'vimal test',
    data: {
      key: { remoteJid, fromMe: opts.fromMe ?? false, id: opts.id ?? `3EB0${randomUUID().slice(0, 8).toUpperCase()}`, ...opts.keyExtra },
      pushName: opts.pushName ?? 'Ramesh',
      message: opts.message ?? { conversation: opts.text ?? 'hi' },
      messageType: opts.messageType ?? 'conversation',
      messageTimestamp: 1796467990,
    },
    destination: 'https://bot.avptechsolution.com/webhook/evolution/humara-doctor/<secret>',
    date_time: '2026-12-05T10:15:00.000Z',
    sender: remoteJid,
    server_url: 'https://evo.avptechsolution.com',
    apikey: 'payload-key-must-be-ignored',
  };
}
