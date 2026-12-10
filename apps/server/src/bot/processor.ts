import PQueue from 'p-queue';
import type { Logger } from 'pino';
import type { Client, Contact, MenuItem, Message } from '../db.js';
import { crmReady, type CrmLeads } from '../crm/leads.js';
import type { EvolutionApi, EvolutionConn } from '../evolution/client.js';
import type { EventBus } from '../events.js';
import type { SecretBox } from '../lib/crypto.js';
import { preview } from '../logger.js';
import type { AiReplier, ChatTurn } from './ai.js';
import { generateAiReply } from './ai-reply.js';
import { detailLines, extractCallbackDetails, hasEnoughDetails, mayHoldDetails, type CallbackDetails } from './callback.js';
import { DEFAULT_HANDOFF_REPLY } from './defaults.js';
import { callRequestDecision, decideReply, isMenuMessage, type Decision } from './engine.js';
import { parseWebhook, type IncomingMessage, type ParseResult } from './extract.js';
import { hasCallbackMarker } from './prompt.js';
import type { BotStore, Source, Status } from './store.js';

export type ClientWithMenu = Client & { menuItems: MenuItem[] };

export interface BotConfig {
  dryRun: boolean;
  humanTakeoverPauseMs: number;
  handoffPauseMs: number;
  /** How long the bot waits for call-back details before it saves the request without them */
  callbackWaitMs: number;
  contactReplyGapMs: number;
  instanceRateLimitPerMinute: number;
  typingDelayMs: number;
  aiHistoryLimit: number;
  maxConcurrentJobs: number;
}

export type Outcome =
  | { action: 'duplicate' }
  | { action: 'echo' }
  | { action: 'agent_message'; pausedUntil: Date }
  | { action: 'stored_only'; reason: string }
  | { action: 'replied'; decision: Decision['type']; source: Source; kind: string; status: Status; text: string }
  | { action: 'error'; error: string };

export interface ProcessorDeps {
  store: BotStore;
  evolution: EvolutionApi;
  ai: AiReplier;
  secrets: SecretBox;
  config: BotConfig;
  log: Logger;
  events?: EventBus;
  /** Saves call requests as leads in the client's CRM (when the client has it switched on). */
  crmLeads?: CrmLeads;
  now?: () => Date;
}

const ECHO_WINDOW_MS = 2 * 60_000;
/** Messages read back when a call-back request is saved (the question and the answers after it) */
const CALLBACK_HISTORY = 20;

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

/**
 * Turns parsed webhook messages into stored messages and replies.
 *
 * Anti-ban rules enforced here:
 *  - only ever replies to an incoming customer message (no broadcast path exists)
 *  - one message at a time per contact, in arrival order (p-queue, concurrency 1, per contact)
 *  - at least CONTACT_REPLY_GAP_MS between two replies to the same contact
 *  - INSTANCE_RATE_LIMIT_PER_MINUTE sends per Evolution instance
 */
export class BotProcessor {
  private readonly contactQueues = new Map<string, PQueue>();
  private readonly instanceLimiters = new Map<string, PQueue>();
  private readonly lastReplyAt = new Map<string, number>();
  private readonly inflightSends = new Map<string, Set<Promise<unknown>>>();
  private readonly globalQueue: PQueue;
  private readonly now: () => Date;

  constructor(private readonly deps: ProcessorDeps) {
    this.globalQueue = new PQueue({ concurrency: deps.config.maxConcurrentJobs });
    this.now = deps.now ?? (() => new Date());
  }

  /** Parse a webhook body and queue every processable message. Never throws. */
  enqueueWebhook(client: ClientWithMenu, body: unknown): ParseResult[] {
    const results = parseWebhook(body);
    for (const r of results) {
      if (!r.ok) {
        this.deps.log.debug({ client: client.slug, reason: r.reason }, 'webhook event skipped');
        continue;
      }
      void this.enqueue(client, r.message);
    }
    return results;
  }

  /** Queue one message behind earlier messages of the same contact. */
  enqueue(client: ClientWithMenu, msg: IncomingMessage): Promise<Outcome> {
    return this.contactQueue(client.id, msg.jid).add(() => this.globalQueue.add(() => this.processMessage(client, msg)));
  }

  /** One queue per contact: everything for a contact (bot replies, dashboard replies) runs in order, one at a time. */
  private contactQueue(clientId: string, jid: string): PQueue {
    const key = `${clientId}:${jid}`;
    let queue = this.contactQueues.get(key);
    if (!queue) {
      const q = new PQueue({ concurrency: 1 });
      q.addEventListener('idle', () => {
        if (this.contactQueues.get(key) === q && q.size === 0 && q.pending === 0) this.contactQueues.delete(key);
      });
      this.contactQueues.set(key, q);
      queue = q;
    }
    return queue;
  }

  /**
   * A reply typed in the dashboard inbox. It is stored at once (pending) and then delivered through the
   * same per-contact queue, reply gap and instance rate limit as bot replies. Like a reply from the phone,
   * it pauses the bot for this contact (HUMAN_TAKEOVER_PAUSE_MINUTES, never shortening a longer pause).
   */
  async sendManual(client: Client, contact: Contact, text: string): Promise<Message> {
    const { store, config } = this.deps;
    const log = this.deps.log.child({ client: client.slug, contactId: contact.id });
    const now = this.now();
    const row = await store.insertMessage({
      clientId: client.id,
      contactId: contact.id,
      direction: 'out',
      source: 'agent',
      kind: 'manual',
      text,
      status: 'pending',
    });
    if (!row) throw new Error('could not store outgoing message');

    const takeoverUntil = new Date(now.getTime() + config.humanTakeoverPauseMs);
    const pausedUntil =
      contact.botPausedUntil && contact.botPausedUntil > takeoverUntil ? contact.botPausedUntil : takeoverUntil;
    await store.updateContact(contact.id, { botPausedUntil: pausedUntil, lastMessageAt: now });
    this.deps.events?.emit({ type: 'contact', clientId: client.id, contactId: contact.id });
    this.emitMessage(client.id, contact.id, row.id);
    log.info({ pausedUntil }, 'dashboard reply queued, bot paused');

    void this.contactQueue(client.id, contact.jid).add(() =>
      this.globalQueue.add(() => this.deliver(client, contact, row.id, text, 'agent', 'manual', null, log)),
    );
    return row;
  }

  get callbackWaitMs(): number {
    return this.deps.config.callbackWaitMs;
  }

  /** Resolves when every queued message has been handled (tests, graceful shutdown). */
  async idle(): Promise<void> {
    while (this.contactQueues.size > 0 || this.globalQueue.size > 0 || this.globalQueue.pending > 0) {
      await Promise.all([...this.contactQueues.values()].map((q) => q.onIdle()));
      await this.globalQueue.onIdle();
    }
  }

  /**
   * Saves a call-back request whose details never came, once `callbackWaitMs` is over. Runs in the
   * contact's queue, so it never races a message being handled, and skips a request saved meanwhile.
   * Nothing is sent to the customer. Never throws.
   */
  expireCallback(client: ClientWithMenu, contact: Pick<Contact, 'id' | 'jid'>): Promise<boolean> {
    return this.contactQueue(client.id, contact.jid).add(() =>
      this.globalQueue.add(async () => {
        const log = this.deps.log.child({ client: client.slug, contactId: contact.id });
        try {
          const current = await this.deps.store.findContact(contact.id);
          if (!current?.callbackAskedAt) return false;
          if (this.now().getTime() - current.callbackAskedAt.getTime() < this.deps.config.callbackWaitMs) return false;
          await this.finishCallback(client, current, false, log);
          return true;
        } catch (err) {
          log.error({ err: (err as Error).message }, 'could not save the unanswered call-back request');
          return false;
        }
      }),
    );
  }

  async processMessage(client: ClientWithMenu, msg: IncomingMessage): Promise<Outcome> {
    const log = this.deps.log.child({ client: client.slug, msgId: msg.messageId });
    try {
      return msg.fromMe ? await this.handleOwnMessage(client, msg, log) : await this.handleCustomerMessage(client, msg, log);
    } catch (err) {
      log.error({ err }, 'message processing failed');
      return { action: 'error', error: (err as Error).message };
    }
  }

  // ---------------------------------------------------------------------------
  // fromMe: a message sent from the WhatsApp phone / linked device (human takeover)

  private async handleOwnMessage(client: ClientWithMenu, msg: IncomingMessage, log: Logger): Promise<Outcome> {
    const { store } = this.deps;
    // Our own API sends may echo back as fromMe. Let in-flight sends store their ids first.
    await this.waitForInflightSends(client.id);
    if (await store.messageIdExists(client.id, msg.messageId)) return { action: 'echo' };

    const now = this.now();
    const contact = await store.upsertContact({ clientId: client.id, jid: msg.jid, phone: msg.phone, name: null, touchSeen: false, now });
    if (msg.text && (await store.appSentTextSince(contact.id, msg.text, new Date(now.getTime() - ECHO_WINDOW_MS)))) {
      return { action: 'echo' };
    }

    const saved = await store.insertMessage({
      clientId: client.id,
      contactId: contact.id,
      direction: 'out',
      source: 'agent',
      kind: 'phone',
      messageType: msg.messageType,
      text: msg.text,
      evolutionMessageId: msg.messageId,
      status: 'sent',
    });
    if (!saved) return { action: 'duplicate' };

    const takeoverUntil = new Date(now.getTime() + this.deps.config.humanTakeoverPauseMs);
    const pausedUntil =
      contact.botPausedUntil && contact.botPausedUntil > takeoverUntil ? contact.botPausedUntil : takeoverUntil;
    await store.updateContact(contact.id, { botPausedUntil: pausedUntil });
    this.emitMessage(client.id, contact.id, saved.id);
    log.info({ contactId: contact.id, pausedUntil }, 'agent replied from phone, bot paused');
    return { action: 'agent_message', pausedUntil };
  }

  // ---------------------------------------------------------------------------
  // Customer message

  private async handleCustomerMessage(client: ClientWithMenu, msg: IncomingMessage, log: Logger): Promise<Outcome> {
    const { store } = this.deps;
    const now = this.now();
    const contact = await store.upsertContact({
      clientId: client.id,
      jid: msg.jid,
      phone: msg.phone,
      name: msg.pushName,
      touchSeen: true,
      now,
    });

    const saved = await store.insertMessage({
      clientId: client.id,
      contactId: contact.id,
      direction: 'in',
      source: 'customer',
      messageType: msg.messageType,
      text: msg.text,
      evolutionMessageId: msg.messageId,
      status: 'received',
    });
    if (!saved) {
      log.debug('duplicate message id, skipped');
      return { action: 'duplicate' };
    }
    this.emitMessage(client.id, contact.id, saved.id);
    log.info({ contactId: contact.id, type: msg.messageType }, 'customer message received');
    log.debug({ text: preview(msg.text) }, 'customer text');

    const decision = decideReply({ text: msg.text, settings: client, contact, now });
    let current: Contact = contact;
    if (msg.text && contact.awaitingText) current = await store.updateContact(contact.id, { awaitingText: false });

    switch (decision.type) {
      case 'ignore':
        log.info({ reason: decision.reason }, 'no reply');
        return { action: 'stored_only', reason: decision.reason };

      case 'reply': {
        if (decision.kind === 'non_text') current = await store.updateContact(contact.id, { awaitingText: true });
        const status = await this.sendReply(client, current, decision.text, decision.source, decision.kind, null, log);
        return { action: 'replied', decision: 'reply', source: decision.source, kind: decision.kind, status, text: decision.text };
      }

      case 'handoff':
      case 'callback_ask':
        return this.callRequest(client, current, decision, msg.text, log);

      case 'callback_details': {
        const status = await this.finishCallback(client, current, true, log);
        const text = client.handoffReply || DEFAULT_HANDOFF_REPLY;
        return { action: 'replied', decision: 'callback_details', source: 'system', kind: 'handoff', status: status!, text };
      }

      case 'ai': {
        const ai = await this.generateAiReply(client, current, log);
        if (ai.kind === 'ai' && hasCallbackMarker(ai.text)) {
          // The AI recognised a call request the keywords missed: same as a keyword, its text is not sent
          log.info({ contactId: contact.id }, 'AI recognised a call request');
          return this.callRequest(client, current, callRequestDecision(client), msg.text, log);
        }
        const status = await this.sendReply(client, current, ai.text, ai.source, ai.kind, ai.error, log);
        return { action: 'replied', decision: 'ai', source: ai.source, kind: ai.kind, status, text: ai.text };
      }
    }
  }

  /**
   * A call request: ask the call-back question, or hand off at once when the client set none. When
   * the message already holds the details ("Vimal, Demo Hospital, registration karna hai"), the
   * request is saved at once instead of asking for them again.
   */
  private async callRequest(
    client: ClientWithMenu,
    contact: Contact,
    decision: Extract<Decision, { type: 'callback_ask' | 'handoff' }>,
    customerText: string | null,
    log: Logger,
  ): Promise<Outcome> {
    const { store } = this.deps;
    const now = this.now();
    if (decision.type === 'callback_ask') {
      if (mayHoldDetails(customerText)) {
        const details = await extractCallbackDetails(this.deps.ai, this.deps.secrets, client, [customerText], log);
        if (hasEnoughDetails(details)) {
          const status = await this.finishCallback(client, contact, true, log, { details, texts: [customerText] });
          const text = client.handoffReply || DEFAULT_HANDOFF_REPLY;
          return { action: 'replied', decision: 'callback_details', source: 'system', kind: 'handoff', status: status!, text };
        }
      }
      const current = await store.updateContact(contact.id, { callbackAskedAt: now });
      this.deps.events?.emit({ type: 'contact', clientId: client.id, contactId: contact.id });
      const status = await this.sendReply(client, current, decision.text, 'system', 'callback_ask', null, log);
      return { action: 'replied', decision: 'callback_ask', source: 'system', kind: 'callback_ask', status, text: decision.text };
    }
    const current = await store.updateContact(contact.id, {
      needsHuman: true,
      botPausedUntil: new Date(now.getTime() + this.deps.config.handoffPauseMs),
    });
    this.deps.events?.emit({ type: 'contact', clientId: client.id, contactId: contact.id });
    const status = await this.sendReply(client, current, decision.text, 'system', 'handoff', null, log);
    await this.alertAdmin(client, current, customerText, log);
    // After the reply: a slow or broken CRM must never hold up the customer's answer
    if (this.deps.crmLeads && crmReady(client)) await this.deps.crmLeads.push(client, current, { trigger: 'call_request' });
    return { action: 'replied', decision: 'handoff', source: 'system', kind: 'handoff', status, text: decision.text };
  }

  /**
   * Saves a call-back request: reads the details from the customer's messages after the question,
   * marks the chat "Needs human", alerts the admin and creates the CRM lead (when switched on).
   * With `reply` (the customer just sent their details) it also sends the handoff reply and pauses
   * the bot, like a plain handoff. `given`: details already read from the call request itself.
   * Returns the reply's status, or null when nothing was sent.
   */
  private async finishCallback(
    client: ClientWithMenu,
    contact: Contact,
    reply: boolean,
    log: Logger,
    given?: { details: CallbackDetails | null; texts: string[] },
  ): Promise<Status | null> {
    const { store, config } = this.deps;
    const now = this.now();
    let texts = given?.texts;
    if (!texts) {
      const history = await store.recentMessages(contact.id, CALLBACK_HISTORY);
      const asked = history.findLastIndex((m) => m.direction === 'out' && m.kind === 'callback_ask');
      // The customer's free text after the question (a greeting or menu number they sent meanwhile is not a detail)
      texts = history
        .slice(asked + 1)
        .filter((m) => m.direction === 'in' && m.text && !isMenuMessage(m.text, client))
        .map((m) => m.text!);
    }
    const details = given ? given.details : await extractCallbackDetails(this.deps.ai, this.deps.secrets, client, texts, log);

    const current = await store.updateContact(contact.id, {
      callbackAskedAt: null,
      needsHuman: true,
      ...(reply ? { botPausedUntil: new Date(now.getTime() + config.handoffPauseMs) } : {}),
    });
    this.deps.events?.emit({ type: 'contact', clientId: client.id, contactId: contact.id });
    const status = reply
      ? await this.sendReply(client, current, client.handoffReply || DEFAULT_HANDOFF_REPLY, 'system', 'handoff', null, log)
      : null;
    log.info({ contactId: contact.id, answered: texts.length > 0, details: details !== null }, 'call-back request saved');
    await this.alertAdmin(client, current, texts.at(-1) ?? null, log, { details, texts });
    // After the reply: a slow or broken CRM must never hold up the customer's answer
    if (this.deps.crmLeads && crmReady(client)) {
      await this.deps.crmLeads.push(client, current, { trigger: 'call_request', callback: { details, texts } });
    }
    return status;
  }

  private async generateAiReply(
    client: ClientWithMenu,
    contact: Contact,
    log: Logger,
  ): Promise<{ text: string; source: Source; kind: string; error: string | null }> {
    const history = await this.deps.store.recentMessages(contact.id, this.deps.config.aiHistoryLimit);
    const turns: ChatTurn[] = history
      .filter((m) => m.text && !(m.direction === 'out' && m.status === 'failed'))
      .map((m) => ({ role: m.direction === 'in' ? 'user' : 'model', text: m.text! }));
    return generateAiReply(this.deps.ai, this.deps.secrets, client, contact.name, turns, log);
  }

  // ---------------------------------------------------------------------------
  // Sending

  private conn(client: Client): EvolutionConn {
    const apiKey = client.evolutionApiKeyEnc ? this.deps.secrets.decrypt(client.evolutionApiKeyEnc) : '';
    return { baseUrl: client.evolutionUrl, instance: client.instanceName, apiKey };
  }

  private instanceLimiter(conn: EvolutionConn): PQueue {
    const key = `${conn.baseUrl}|${conn.instance}`;
    let limiter = this.instanceLimiters.get(key);
    if (!limiter) {
      limiter = new PQueue({ concurrency: 1, interval: 60_000, intervalCap: this.deps.config.instanceRateLimitPerMinute });
      this.instanceLimiters.set(key, limiter);
    }
    return limiter;
  }

  private async waitForContactGap(key: string): Promise<void> {
    const last = this.lastReplyAt.get(key);
    if (last === undefined) return;
    const wait = last + this.deps.config.contactReplyGapMs - Date.now();
    if (wait > 0) await sleep(wait);
  }

  private markReplied(key: string): void {
    this.lastReplyAt.set(key, Date.now());
    if (this.lastReplyAt.size > 5000) {
      const cutoff = Date.now() - this.deps.config.contactReplyGapMs;
      for (const [k, t] of this.lastReplyAt) if (t < cutoff) this.lastReplyAt.delete(k);
    }
  }

  private async waitForInflightSends(clientId: string): Promise<void> {
    const set = this.inflightSends.get(clientId);
    if (set && set.size > 0) await Promise.allSettled([...set]);
  }

  private trackInflight<T>(clientId: string, p: Promise<T>): Promise<T> {
    let set = this.inflightSends.get(clientId);
    if (!set) {
      set = new Set();
      this.inflightSends.set(clientId, set);
    }
    set.add(p);
    const done = () => set.delete(p);
    p.then(done, done);
    return p;
  }

  /** Store the outgoing message (pending), then deliver it. */
  private async sendReply(
    client: ClientWithMenu,
    contact: Contact,
    text: string,
    source: Source,
    kind: string,
    priorError: string | null,
    log: Logger,
  ): Promise<Status> {
    const row = await this.deps.store.insertMessage({
      clientId: client.id,
      contactId: contact.id,
      direction: 'out',
      source,
      kind,
      text,
      status: 'pending',
      error: priorError,
    });
    if (!row) throw new Error('could not store outgoing message');
    return this.deliver(client, contact, row.id, text, source, kind, priorError, log);
  }

  /** Show typing, wait for the contact gap and the instance rate limit, send, then store the final status. */
  private async deliver(
    client: Client,
    contact: Pick<Contact, 'id' | 'jid'>,
    rowId: string,
    text: string,
    source: Source,
    kind: string,
    priorError: string | null,
    log: Logger,
  ): Promise<Status> {
    const { store, evolution, config } = this.deps;
    const key = `${client.id}:${contact.jid}`;
    const send = async () => {
      const conn = this.conn(client);
      if (!conn.apiKey && !config.dryRun) throw new Error('Evolution API key is not set for this client');
      await this.waitForContactGap(key);
      if (config.typingDelayMs > 0) {
        await evolution.sendPresence(conn, contact.jid, config.typingDelayMs).catch((err: Error) => {
          log.warn({ err: err.message }, 'typing indicator failed (ignored)');
        });
      }
      return this.instanceLimiter(conn).add(() => evolution.sendText(conn, contact.jid, text));
    };

    let status: Status;
    try {
      const res = await this.trackInflight(client.id, send());
      status = 'sent';
      await store.updateMessage(rowId, { status, evolutionMessageId: res?.messageId ?? null });
      log.info({ contactId: contact.id, source, kind }, 'reply sent');
    } catch (err) {
      status = 'failed';
      const message = `send: ${(err as Error).message}`.slice(0, 500);
      await store.updateMessage(rowId, { status, error: priorError ? `${priorError}; ${message}` : message });
      log.error({ contactId: contact.id, source, kind, err: (err as Error).message }, 'reply failed');
    } finally {
      this.markReplied(key);
    }
    await store.updateContact(contact.id, { lastMessageAt: this.now() });
    this.emitMessage(client.id, contact.id, rowId);
    return status;
  }

  /**
   * Optional WhatsApp alert to the client's admin number when a customer asks for a human, or (with
   * `callback`) when a call-back request was saved: then with the details the customer gave.
   */
  private async alertAdmin(
    client: ClientWithMenu,
    contact: Contact,
    text: string | null,
    log: Logger,
    callback?: { details: CallbackDetails | null; texts: string[] },
  ): Promise<void> {
    const digits = (client.adminPhone ?? '').replace(/\D/g, '');
    if (!digits) return;
    const who = `${contact.name ?? 'Customer'} (${contact.phone ? `+${contact.phone}` : contact.jid})`;
    let alert = `🔔 *Needs human* — ${client.name}\nCustomer: ${who}\nMessage: "${preview(text, 200) ?? ''}"`;
    if (callback) {
      const lines = detailLines(callback.details);
      if (lines.length === 0) {
        lines.push(callback.texts.length > 0 ? `Message: "${preview(callback.texts.join(' / '), 300) ?? ''}"` : 'No details sent.');
      }
      alert = [`🔔 *Call back request* — ${client.name}`, `Customer: ${who}`, ...lines].join('\n');
    }
    try {
      const conn = this.conn(client);
      if (!conn.apiKey && !this.deps.config.dryRun) throw new Error('Evolution API key is not set');
      await this.instanceLimiter(conn).add(() => this.deps.evolution.sendText(conn, `${digits}@s.whatsapp.net`, alert));
      log.info({ contactId: contact.id }, 'admin alerted about handoff');
    } catch (err) {
      log.error({ err: (err as Error).message }, 'admin alert failed');
    }
  }

  private emitMessage(clientId: string, contactId: string, messageId: string): void {
    this.deps.events?.emit({ type: 'message', clientId, contactId, messageId });
  }
}
