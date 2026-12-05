import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import { requireClientAccess } from '../auth/guard.js';
import type { AppContext } from '../context.js';
import { IdParams, parseBody } from './validation.js';

const StatsQuery = z.object({ days: z.coerce.number().int().refine((d) => [7, 30, 90].includes(d), 'Use 7, 30 or 90').default(7) });

interface TotalsRow {
  incoming: bigint;
  incoming_non_text: bigint;
  menu: bigint;
  ai: bigint;
  ai_fallback: bigint;
  handoffs: bigint;
  non_text_notices: bigint;
  agent_dashboard: bigint;
  agent_phone: bigint;
  failed: bigint;
  active_contacts: bigint;
}

interface DayRow {
  day: string;
  incoming: bigint;
  bot: bigint;
  agent: bigint;
}

const n = (v: bigint | number | null | undefined) => Number(v ?? 0);

/** "2026-12-05" + k days, as a date string (UTC arithmetic on a calendar date). */
function addDays(day: string, k: number): string {
  const d = new Date(`${day}T00:00:00Z`);
  d.setUTCDate(d.getUTCDate() + k);
  return d.toISOString().slice(0, 10);
}

/**
 * Message and contact numbers for the last N calendar days in APP_TIMEZONE (today included).
 * Timestamps are stored as UTC without a time zone, hence the double AT TIME ZONE.
 */
export async function statsRoutes(app: FastifyInstance, ctx: AppContext): Promise<void> {
  const { db } = ctx;

  app.get('/api/clients/:id/stats', async (req) => {
    const { id } = parseBody(IdParams, req.params);
    requireClientAccess(req, id, ['client_admin']);
    const { days } = parseBody(StatsQuery, req.query);
    const tz = ctx.config.APP_TIMEZONE;

    // Start of the first day (local midnight) as a UTC timestamp, plus that day as text
    const [bounds] = await db.$queryRaw<{ since: Date; first_day: string }[]>`
      WITH local AS (SELECT date_trunc('day', now() AT TIME ZONE ${tz}) - make_interval(days => ${days - 1}) AS start)
      SELECT (start AT TIME ZONE ${tz}) AT TIME ZONE 'UTC' AS since, to_char(start, 'YYYY-MM-DD') AS first_day FROM local`;
    const since = bounds!.since;

    const [totalsRows, dayRows, newContacts, needsHuman, paused] = await Promise.all([
      db.$queryRaw<TotalsRow[]>`
        SELECT
          count(*) FILTER (WHERE "direction" = 'in') AS incoming,
          count(*) FILTER (WHERE "direction" = 'in' AND "text" IS NULL) AS incoming_non_text,
          count(*) FILTER (WHERE "direction" = 'out' AND "source" = 'menu') AS menu,
          count(*) FILTER (WHERE "direction" = 'out' AND "kind" = 'ai') AS ai,
          count(*) FILTER (WHERE "direction" = 'out' AND "kind" = 'ai_fallback') AS ai_fallback,
          count(*) FILTER (WHERE "direction" = 'out' AND "kind" = 'handoff') AS handoffs,
          count(*) FILTER (WHERE "direction" = 'out' AND "kind" = 'non_text') AS non_text_notices,
          count(*) FILTER (WHERE "direction" = 'out' AND "source" = 'agent' AND "kind" = 'manual') AS agent_dashboard,
          count(*) FILTER (WHERE "direction" = 'out' AND "source" = 'agent' AND "kind" = 'phone') AS agent_phone,
          count(*) FILTER (WHERE "direction" = 'out' AND "status" = 'failed') AS failed,
          count(DISTINCT "contactId") FILTER (WHERE "direction" = 'in') AS active_contacts
        FROM "Message"
        WHERE "clientId" = ${id} AND "createdAt" >= ${since}`,
      db.$queryRaw<DayRow[]>`
        SELECT
          to_char(("createdAt" AT TIME ZONE 'UTC') AT TIME ZONE ${tz}, 'YYYY-MM-DD') AS day,
          count(*) FILTER (WHERE "direction" = 'in') AS incoming,
          count(*) FILTER (WHERE "direction" = 'out' AND "source" IN ('menu', 'ai', 'system')) AS bot,
          count(*) FILTER (WHERE "direction" = 'out' AND "source" = 'agent') AS agent
        FROM "Message"
        WHERE "clientId" = ${id} AND "createdAt" >= ${since}
        GROUP BY 1
        ORDER BY 1`,
      // New customers: first seen in the range and wrote at least once (a chat staff started from the phone is not one)
      db.contact.count({ where: { clientId: id, firstSeenAt: { gte: since }, messages: { some: { direction: 'in' } } } }),
      db.contact.count({ where: { clientId: id, needsHuman: true } }),
      db.contact.count({ where: { clientId: id, botPausedUntil: { gt: new Date() } } }),
    ]);

    const t = totalsRows[0];
    const byDay = new Map(dayRows.map((r) => [r.day, r]));
    const series = Array.from({ length: days }, (_, k) => {
      const day = addDays(bounds!.first_day, k);
      const r = byDay.get(day);
      return { day, incoming: n(r?.incoming), bot: n(r?.bot), agent: n(r?.agent) };
    });

    return {
      days,
      timeZone: tz,
      since,
      totals: {
        incoming: n(t?.incoming),
        incomingNonText: n(t?.incoming_non_text),
        menuReplies: n(t?.menu),
        aiReplies: n(t?.ai),
        aiFallbacks: n(t?.ai_fallback),
        handoffs: n(t?.handoffs),
        nonTextNotices: n(t?.non_text_notices),
        agentDashboard: n(t?.agent_dashboard),
        agentPhone: n(t?.agent_phone),
        failedSends: n(t?.failed),
        activeContacts: n(t?.active_contacts),
        newContacts,
      },
      now: { needsHuman, paused },
      series,
    };
  });
}
