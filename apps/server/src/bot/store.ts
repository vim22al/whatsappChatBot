import { isUniqueViolation, type Contact, type Db, type Message } from '../db.js';

export type Direction = 'in' | 'out';
export type Source = 'customer' | 'menu' | 'ai' | 'agent' | 'system';
export type Status = 'received' | 'pending' | 'sent' | 'failed';

export interface NewMessage {
  clientId: string;
  contactId: string;
  direction: Direction;
  source: Source;
  kind?: string | null;
  messageType?: string | null;
  text: string | null;
  evolutionMessageId?: string | null;
  status: Status;
  error?: string | null;
}

export type ContactPatch = Partial<
  Pick<
    Contact,
    'botPausedUntil' | 'needsHuman' | 'awaitingText' | 'callbackAskedAt' | 'lastMessageAt' | 'crmLeadId' | 'crmLeadAt' | 'crmError'
  >
>;

/** Persistence used by the bot processor. Prisma in production, in-memory in tests. */
export interface BotStore {
  upsertContact(input: {
    clientId: string;
    jid: string;
    phone: string | null;
    /** Only set for customer messages (on our own messages pushName is our name). */
    name: string | null;
    /** Customer message: update lastSeenAt. */
    touchSeen: boolean;
    now: Date;
  }): Promise<Contact>;
  /** Returns null when the (clientId, evolutionMessageId) pair already exists: duplicate webhook. */
  insertMessage(input: NewMessage): Promise<Message | null>;
  messageIdExists(clientId: string, evolutionMessageId: string): Promise<boolean>;
  updateMessage(id: string, patch: { status: Status; evolutionMessageId?: string | null; error?: string | null }): Promise<void>;
  /** Last `limit` messages of the contact, oldest first. */
  recentMessages(contactId: string, limit: number): Promise<Message[]>;
  /** Did this app (bot reply or dashboard reply) send exactly this text to the contact since `since`? */
  appSentTextSince(contactId: string, text: string, since: Date): Promise<boolean>;
  updateContact(id: string, patch: ContactPatch): Promise<Contact>;
  findContact(id: string): Promise<Contact | null>;
}

export class PrismaBotStore implements BotStore {
  constructor(private readonly db: Db) {}

  upsertContact(input: Parameters<BotStore['upsertContact']>[0]): Promise<Contact> {
    const { clientId, jid, phone, name, touchSeen, now } = input;
    return this.db.contact.upsert({
      where: { clientId_jid: { clientId, jid } },
      create: { clientId, jid, phone, name, firstSeenAt: now, lastSeenAt: now, lastMessageAt: now },
      update: {
        ...(phone ? { phone } : {}),
        ...(name ? { name } : {}),
        ...(touchSeen ? { lastSeenAt: now } : {}),
        lastMessageAt: now,
      },
    });
  }

  async insertMessage(input: NewMessage): Promise<Message | null> {
    try {
      return await this.db.message.create({ data: input });
    } catch (err) {
      if (isUniqueViolation(err)) return null;
      throw err;
    }
  }

  async messageIdExists(clientId: string, evolutionMessageId: string): Promise<boolean> {
    const found = await this.db.message.findUnique({
      where: { clientId_evolutionMessageId: { clientId, evolutionMessageId } },
      select: { id: true },
    });
    return found !== null;
  }

  async updateMessage(id: string, patch: { status: Status; evolutionMessageId?: string | null; error?: string | null }): Promise<void> {
    await this.db.message.update({ where: { id }, data: patch });
  }

  async recentMessages(contactId: string, limit: number): Promise<Message[]> {
    const rows = await this.db.message.findMany({
      where: { contactId },
      orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
      take: limit,
    });
    return rows.reverse();
  }

  async appSentTextSince(contactId: string, text: string, since: Date): Promise<boolean> {
    const found = await this.db.message.findFirst({
      where: {
        contactId,
        direction: 'out',
        OR: [{ source: { in: ['menu', 'ai', 'system'] } }, { source: 'agent', kind: 'manual' }],
        text,
        createdAt: { gte: since },
      },
      select: { id: true },
    });
    return found !== null;
  }

  updateContact(id: string, patch: ContactPatch): Promise<Contact> {
    return this.db.contact.update({ where: { id }, data: patch });
  }

  findContact(id: string): Promise<Contact | null> {
    return this.db.contact.findUnique({ where: { id } });
  }
}
