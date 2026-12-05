import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import { HttpError, requireClientAccess } from '../auth/guard.js';
import type { Role } from '../auth/session.js';
import type { AppContext } from '../context.js';
import type { Prisma } from '../db.js';
import { audit } from '../lib/audit.js';
import { contactDto, contactSearch } from './inbox.js';
import { IdParams, parseBody } from './validation.js';

/** Contacts table and export: admins only (agents work in the inbox). */
const CONTACT_ROLES: Role[] = ['client_admin'];

const ListQuery = z.object({
  q: z.string().trim().max(100).optional(),
  filter: z.enum(['all', 'needs_human', 'paused']).default('all'),
  page: z.coerce.number().int().min(1).max(10_000).default(1),
  pageSize: z.coerce.number().int().min(10).max(100).default(50),
});

const CSV_BATCH = 1000;

/**
 * Quote a CSV cell. Text typed by customers or staff is neutralised against spreadsheet formulas
 * (=, +, -, @ at the start); `trusted` values the app built itself (phone +91...) are not.
 */
export function csvCell(value: string | number | boolean | null | undefined, trusted = false): string {
  if (value === null || value === undefined) return '';
  let s = String(value);
  if (!trusted && /^[=+\-@\t\r]/.test(s)) s = `'${s}`;
  return /[",\r\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
}

/**
 * Phone for the CSV, written like the dashboard shows it: "+91 98111 11111". The spaces keep
 * Excel and Google Sheets from turning the number into 9.19811E+11. Other countries: "+<digits>".
 */
export function csvPhone(phone: string | null): string {
  if (!phone) return '';
  if (/^91\d{10}$/.test(phone)) return `+91 ${phone.slice(2, 7)} ${phone.slice(7)}`;
  return `+${phone}`;
}

export function formatDateTime(date: Date | null, timeZone: string): string {
  if (!date) return '';
  // en-CA gives 2026-12-05; time as 24h HH:mm
  const parts = new Intl.DateTimeFormat('en-CA', {
    timeZone,
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    hourCycle: 'h23',
  }).formatToParts(date);
  const get = (t: string) => parts.find((p) => p.type === t)?.value ?? '';
  return `${get('year')}-${get('month')}-${get('day')} ${get('hour')}:${get('minute')}`;
}

export async function contactRoutes(app: FastifyInstance, ctx: AppContext): Promise<void> {
  const { db } = ctx;

  const filterWhere = (filter: 'all' | 'needs_human' | 'paused', now: Date): Prisma.ContactWhereInput =>
    filter === 'needs_human' ? { needsHuman: true } : filter === 'paused' ? { botPausedUntil: { gt: now } } : {};

  app.get('/api/clients/:id/contacts', async (req) => {
    const { id } = parseBody(IdParams, req.params);
    requireClientAccess(req, id, CONTACT_ROLES);
    const query = parseBody(ListQuery, req.query);
    const now = new Date();
    const where: Prisma.ContactWhereInput = { clientId: id, ...filterWhere(query.filter, now), ...contactSearch(query.q) };
    const [total, rows] = await Promise.all([
      db.contact.count({ where }),
      db.contact.findMany({
        where,
        orderBy: [{ lastMessageAt: 'desc' }, { id: 'desc' }],
        skip: (query.page - 1) * query.pageSize,
        take: query.pageSize,
        include: { _count: { select: { messages: true } } },
      }),
    ]);
    return {
      contacts: rows.map((c) => ({ ...contactDto(c, now), messageCount: c._count.messages })),
      total,
      page: query.page,
      pageSize: query.pageSize,
    };
  });

  /** All contacts of the client as CSV (UTF-8 with BOM so Excel shows Hindi names correctly). */
  app.get('/api/clients/:id/contacts.csv', async (req, reply) => {
    const { id } = parseBody(IdParams, req.params);
    const user = requireClientAccess(req, id, CONTACT_ROLES);
    const client = await db.client.findUnique({ where: { id }, select: { slug: true } });
    if (!client) throw new HttpError(404, 'Client not found');
    const tz = ctx.config.APP_TIMEZONE;
    const now = new Date();

    const header = ['Name', 'Phone', 'WhatsApp ID', 'Tags', 'Needs human', 'Bot paused until', 'First message', 'Last seen', 'Last message', 'Messages'];
    const lines = [header.map((h) => csvCell(h)).join(',')];
    let cursor: string | undefined;
    for (;;) {
      const batch = await db.contact.findMany({
        where: { clientId: id },
        orderBy: { id: 'asc' },
        take: CSV_BATCH,
        ...(cursor ? { skip: 1, cursor: { id: cursor } } : {}),
        include: { _count: { select: { messages: true } } },
      });
      for (const c of batch) {
        const paused = c.botPausedUntil && c.botPausedUntil > now ? c.botPausedUntil : null;
        lines.push(
          [
            csvCell(c.name),
            csvCell(csvPhone(c.phone), true),
            csvCell(c.jid),
            csvCell(c.tags.join('; ')),
            csvCell(c.needsHuman ? 'yes' : 'no'),
            csvCell(formatDateTime(paused, tz)),
            csvCell(formatDateTime(c.firstSeenAt, tz)),
            csvCell(formatDateTime(c.lastSeenAt, tz)),
            csvCell(formatDateTime(c.lastMessageAt, tz)),
            csvCell(c._count.messages),
          ].join(','),
        );
      }
      if (batch.length < CSV_BATCH) break;
      cursor = batch.at(-1)!.id;
    }

    await audit(db, ctx.log, user.id, 'contacts.export', { clientId: id, rows: lines.length - 1 });
    const date = formatDateTime(now, tz).slice(0, 10);
    return reply
      .header('content-type', 'text/csv; charset=utf-8')
      .header('content-disposition', `attachment; filename="${client.slug}-contacts-${date}.csv"`)
      .send(`﻿${lines.join('\r\n')}\r\n`);
  });
}
