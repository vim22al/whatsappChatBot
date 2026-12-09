import type { FastifyInstance, FastifyRequest } from 'fastify';
import { z } from 'zod';
import { HttpError, requireClientAccess } from '../auth/guard.js';
import type { Role } from '../auth/session.js';
import type { AppContext } from '../context.js';
import { crmLeadUrl, crmMissing } from '../crm/leads.js';
import type { Client, Contact, Message, Prisma } from '../db.js';
import { audit } from '../lib/audit.js';
import { IdParams, parseBody } from './validation.js';

/** Who may use the inbox of a client (superadmin always). */
const INBOX_ROLES: Role[] = ['client_admin', 'agent'];

const PREVIEW_CHARS = 120;
const MAX_TAGS = 20;

export function contactDto(c: Contact, now = new Date()) {
  const paused = c.botPausedUntil !== null && c.botPausedUntil > now;
  return {
    id: c.id,
    clientId: c.clientId,
    name: c.name,
    phone: c.phone,
    jid: c.jid,
    tags: c.tags,
    needsHuman: c.needsHuman,
    paused,
    botPausedUntil: paused ? c.botPausedUntil : null,
    firstSeenAt: c.firstSeenAt,
    lastSeenAt: c.lastSeenAt,
    lastMessageAt: c.lastMessageAt,
    crmLeadId: c.crmLeadId,
    crmLeadAt: c.crmLeadAt,
    crmError: c.crmError,
  };
}

type CrmFields = Pick<
  Client,
  'id' | 'slug' | 'name' | 'crmEnabled' | 'crmUrl' | 'crmApiTokenEnc' | 'crmLeadSourceId' | 'crmLeadStatusId' | 'crmAssignedStaffId'
>;

/** CRM state of a chat for the inbox; null when the client does not use CRM leads. */
function crmInfo(client: CrmFields, contact: Contact) {
  if (!client.crmEnabled || !client.crmUrl) return null;
  return {
    ready: crmMissing(client) === null,
    leadUrl: contact.crmLeadId ? crmLeadUrl(client.crmUrl, contact.crmLeadId) : null,
  };
}

const CRM_SELECT = {
  id: true,
  slug: true,
  name: true,
  isActive: true,
  crmEnabled: true,
  crmUrl: true,
  crmApiTokenEnc: true,
  crmLeadSourceId: true,
  crmLeadStatusId: true,
  crmAssignedStaffId: true,
} as const;

export function messageDto(m: Message) {
  return {
    id: m.id,
    direction: m.direction,
    source: m.source,
    kind: m.kind,
    messageType: m.messageType,
    text: m.text,
    status: m.status,
    error: m.error,
    createdAt: m.createdAt,
  };
}

/** Keyset cursor "<ISO date>|<id>" for lists ordered by (date desc, id desc). */
const Cursor = z
  .string()
  .max(120)
  .transform((v, ctx) => {
    const [iso, id] = v.split('|');
    const date = iso ? new Date(iso) : null;
    if (!date || Number.isNaN(date.getTime()) || !id) {
      ctx.addIssue({ code: 'custom', message: 'Invalid cursor' });
      return z.NEVER;
    }
    return { date, id };
  });
const cursorOf = (date: Date, id: string) => `${date.toISOString()}|${id}`;

const ConversationsQuery = z.object({
  filter: z.enum(['all', 'needs_human', 'paused']).default('all'),
  q: z.string().trim().max(100).optional(),
  cursor: Cursor.optional(),
  limit: z.coerce.number().int().min(1).max(100).default(40),
});

const MessagesQuery = z.object({
  before: Cursor.optional(),
  limit: z.coerce.number().int().min(1).max(200).default(60),
});

const ContactParams = z.object({ contactId: z.string().min(1).max(100) });
const NoteParams = ContactParams.extend({ noteId: z.string().min(1).max(100) });

const Tag = z
  .string()
  .trim()
  .toLowerCase()
  .min(1)
  .max(30)
  .transform((t) => t.replace(/\s+/g, ' '));

const ContactPatchSchema = z
  .object({
    tags: z
      .array(Tag)
      .max(MAX_TAGS)
      .transform((tags) => [...new Set(tags)]),
    needsHuman: z.literal(false),
    name: z.string().trim().max(100),
  })
  .partial();

/** Search: name / tag / message text, and the phone number when the query has 3+ digits. */
export function contactSearch(q: string | undefined): Prisma.ContactWhereInput {
  if (!q) return {};
  const digits = q.replace(/\D/g, '');
  const or: Prisma.ContactWhereInput[] = [
    { name: { contains: q, mode: 'insensitive' } },
    { tags: { has: q.toLowerCase() } },
    { messages: { some: { text: { contains: q, mode: 'insensitive' } } } },
  ];
  if (digits.length >= 3) or.push({ phone: { contains: digits } }, { jid: { contains: digits } });
  return { OR: or };
}

interface LastMessageRow {
  contactId: string;
  direction: Message['direction'];
  source: Message['source'];
  kind: string | null;
  messageType: string | null;
  text: string | null;
  status: Message['status'];
  createdAt: Date;
}

export async function inboxRoutes(app: FastifyInstance, ctx: AppContext): Promise<void> {
  const { db } = ctx;

  /** Load a contact and check that the user may see its client's inbox. */
  async function loadContact(req: FastifyRequest): Promise<Contact> {
    const { contactId } = parseBody(ContactParams, req.params);
    const contact = await db.contact.findUnique({ where: { id: contactId } });
    if (!contact) throw new HttpError(404, 'Conversation not found');
    requireClientAccess(req, contact.clientId, INBOX_ROLES);
    return contact;
  }

  const contactChanged = (c: Contact) => ctx.events.emit({ type: 'contact', clientId: c.clientId, contactId: c.id });

  // ---------- Conversation list ----------

  app.get('/api/clients/:id/conversations', async (req) => {
    const { id } = parseBody(IdParams, req.params);
    requireClientAccess(req, id, INBOX_ROLES);
    const query = parseBody(ConversationsQuery, req.query);
    const now = new Date();

    const filterWhere: Prisma.ContactWhereInput =
      query.filter === 'needs_human' ? { needsHuman: true } : query.filter === 'paused' ? { botPausedUntil: { gt: now } } : {};
    const where: Prisma.ContactWhereInput = { clientId: id, ...filterWhere, ...contactSearch(query.q) };
    if (query.cursor) {
      const { date, id: cid } = query.cursor;
      where.AND = [{ OR: [{ lastMessageAt: { lt: date } }, { lastMessageAt: date, id: { lt: cid } }] }];
    }

    const [rows, all, needsHuman, paused] = await Promise.all([
      db.contact.findMany({ where, orderBy: [{ lastMessageAt: 'desc' }, { id: 'desc' }], take: query.limit + 1 }),
      db.contact.count({ where: { clientId: id } }),
      db.contact.count({ where: { clientId: id, needsHuman: true } }),
      db.contact.count({ where: { clientId: id, botPausedUntil: { gt: now } } }),
    ]);
    const page = rows.slice(0, query.limit);
    const ids = page.map((c) => c.id);

    // Latest message per contact in one query (uses the (contactId, createdAt) index)
    const last = ids.length
      ? await db.$queryRaw<LastMessageRow[]>`
          SELECT DISTINCT ON ("contactId") "contactId", "direction", "source", "kind", "messageType", "text", "status", "createdAt"
          FROM "Message"
          WHERE "contactId" = ANY(${ids})
          ORDER BY "contactId", "createdAt" DESC, "id" DESC`
      : [];
    const lastBy = new Map(last.map((m) => [m.contactId, m]));

    const lastRow = page.at(-1);
    return {
      conversations: page.map((c) => {
        const m = lastBy.get(c.id);
        return {
          ...contactDto(c, now),
          lastMessage: m
            ? {
                direction: m.direction,
                source: m.source,
                kind: m.kind,
                messageType: m.messageType,
                text: m.text ? m.text.slice(0, PREVIEW_CHARS) : null,
                status: m.status,
                createdAt: m.createdAt,
              }
            : null,
        };
      }),
      nextCursor: rows.length > query.limit && lastRow ? cursorOf(lastRow.lastMessageAt, lastRow.id) : null,
      counts: { all, needsHuman, paused },
    };
  });

  // ---------- One conversation ----------

  app.get('/api/contacts/:contactId', async (req) => {
    const contact = await loadContact(req);
    const user = req.user!;
    const [client, notes, incoming] = await Promise.all([
      db.client.findUniqueOrThrow({ where: { id: contact.clientId }, select: CRM_SELECT }),
      db.note.findMany({
        where: { contactId: contact.id },
        orderBy: { createdAt: 'desc' },
        take: 100,
        include: { user: { select: { email: true } } },
      }),
      db.message.count({ where: { contactId: contact.id, direction: 'in' } }),
    ]);
    return {
      contact: contactDto(contact),
      client: { id: client.id, name: client.name, isActive: client.isActive },
      crm: crmInfo(client, contact),
      canReply: client.isActive && incoming > 0,
      takeoverMinutes: ctx.config.HUMAN_TAKEOVER_PAUSE_MINUTES,
      notes: notes.map((n) => ({
        id: n.id,
        text: n.text,
        createdAt: n.createdAt,
        author: n.user?.email ?? null,
        canDelete: n.userId === user.id || user.role !== 'agent',
      })),
    };
  });

  app.get('/api/contacts/:contactId/messages', async (req) => {
    const contact = await loadContact(req);
    const query = parseBody(MessagesQuery, req.query);
    const where: Prisma.MessageWhereInput = { contactId: contact.id };
    if (query.before) {
      const { date, id } = query.before;
      where.OR = [{ createdAt: { lt: date } }, { createdAt: date, id: { lt: id } }];
    }
    const rows = await db.message.findMany({
      where,
      orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
      take: query.limit + 1,
    });
    const page = rows.slice(0, query.limit);
    const oldest = page.at(-1);
    return {
      // Oldest first, ready to render
      messages: page.reverse().map(messageDto),
      olderCursor: rows.length > query.limit && oldest ? cursorOf(oldest.createdAt, oldest.id) : null,
    };
  });

  // ---------- Actions ----------

  /** Reply typed in the dashboard: sent through the bot's queue and rate limits; pauses the bot for this chat. */
  app.post(
    '/api/contacts/:contactId/messages',
    {
      config: {
        rateLimit: {
          max: 30,
          timeWindow: '1 minute',
          hook: 'preHandler',
          keyGenerator: (req: FastifyRequest) => `reply|${req.user?.id ?? req.ip}`,
        },
      },
    },
    async (req, reply) => {
      const contact = await loadContact(req);
      const { text } = parseBody(z.object({ text: z.string().trim().min(1, 'Type a message').max(4000) }), req.body);
      const client = await db.client.findUniqueOrThrow({ where: { id: contact.clientId } });
      if (!client.isActive) throw new HttpError(409, 'This client is disabled. Enable it before replying.');
      // Anti-ban: the app only ever replies to people who wrote to the business first.
      const incoming = await db.message.count({ where: { contactId: contact.id, direction: 'in' } });
      if (incoming === 0) throw new HttpError(409, 'This person has never messaged this number, so the app cannot write to them.');

      const message = await ctx.processor.sendManual(client, contact, text);
      req.log.info({ contactId: contact.id, userId: req.user!.id }, 'dashboard reply');
      return reply.code(202).send({ message: messageDto(message) });
    },
  );

  app.post('/api/contacts/:contactId/pause', async (req) => {
    const contact = await loadContact(req);
    const { minutes } = parseBody(z.object({ minutes: z.number().int().min(5).max(7 * 24 * 60) }), req.body);
    const updated = await db.contact.update({
      where: { id: contact.id },
      data: { botPausedUntil: new Date(Date.now() + minutes * 60_000) },
    });
    await audit(db, ctx.log, req.user!.id, 'contact.pause', { contactId: contact.id, minutes });
    contactChanged(updated);
    return { contact: contactDto(updated) };
  });

  /** Hand the chat back to the bot: clears the pause and "Needs human". */
  app.post('/api/contacts/:contactId/resume', async (req) => {
    const contact = await loadContact(req);
    const updated = await db.contact.update({
      where: { id: contact.id },
      data: { botPausedUntil: null, needsHuman: false },
    });
    await audit(db, ctx.log, req.user!.id, 'contact.resume', { contactId: contact.id });
    contactChanged(updated);
    return { contact: contactDto(updated) };
  });

  /** Tags, display name, or "Mark as handled" (needsHuman: false; the pause stays). */
  app.patch('/api/contacts/:contactId', async (req) => {
    const contact = await loadContact(req);
    const patch = parseBody(ContactPatchSchema, req.body);
    const updated = await db.contact.update({
      where: { id: contact.id },
      data: {
        ...(patch.tags !== undefined ? { tags: patch.tags } : {}),
        ...(patch.needsHuman === false ? { needsHuman: false } : {}),
        ...(patch.name !== undefined ? { name: patch.name || null } : {}),
      },
    });
    contactChanged(updated);
    return { contact: contactDto(updated) };
  });

  /** "Save in CRM": the same lead push as a call request (an existing lead with the number is linked, not duplicated). */
  app.post('/api/contacts/:contactId/crm-lead', { config: { rateLimit: { max: 20, timeWindow: '1 minute' } } }, async (req) => {
    const contact = await loadContact(req);
    const client = await db.client.findUniqueOrThrow({ where: { id: contact.clientId }, select: CRM_SELECT });
    if (!client.crmEnabled) throw new HttpError(409, 'CRM leads are switched off for this client.');
    const missing = crmMissing(client);
    if (missing) throw new HttpError(409, `${missing} (client settings).`);
    const user = req.user!;
    const result = await ctx.crmLeads.push(client, contact, { trigger: 'manual', byUser: user.email });
    await audit(db, ctx.log, user.id, 'contact.crm_lead', {
      contactId: contact.id,
      ok: result.ok,
      ...(result.ok ? { action: result.action, leadId: result.leadId } : { error: result.error.slice(0, 200) }),
    });
    const updated = await db.contact.findUniqueOrThrow({ where: { id: contact.id } });
    return { result, contact: contactDto(updated), crm: crmInfo(client, updated) };
  });

  app.post('/api/contacts/:contactId/notes', async (req, reply) => {
    const contact = await loadContact(req);
    const { text } = parseBody(z.object({ text: z.string().trim().min(1, 'Write a note').max(2000) }), req.body);
    const note = await db.note.create({ data: { contactId: contact.id, userId: req.user!.id, text } });
    contactChanged(contact);
    return reply.code(201).send({
      note: { id: note.id, text: note.text, createdAt: note.createdAt, author: req.user!.email, canDelete: true },
    });
  });

  /** Agents delete only their own notes; admins any note. */
  app.delete('/api/contacts/:contactId/notes/:noteId', async (req) => {
    const contact = await loadContact(req);
    const { noteId } = parseBody(NoteParams, req.params);
    const note = await db.note.findFirst({ where: { id: noteId, contactId: contact.id } });
    if (!note) throw new HttpError(404, 'Note not found');
    const user = req.user!;
    if (user.role === 'agent' && note.userId !== user.id) throw new HttpError(403, 'You can delete only your own notes');
    await db.note.delete({ where: { id: note.id } });
    contactChanged(contact);
    return { ok: true };
  });
}
