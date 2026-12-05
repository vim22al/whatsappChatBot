import type { ServerResponse } from 'node:http';
import type { FastifyInstance } from 'fastify';
import { requireClientAccess } from '../auth/guard.js';
import type { AppContext } from '../context.js';
import { IdParams, parseBody } from './validation.js';

const PING_MS = 25_000;
/** Per process. A dashboard tab holds one stream. */
const MAX_STREAMS = 200;

/**
 * Live inbox: Server-Sent Events for one client. Each event only says what changed
 * (`message` / `contact` + ids); the dashboard then refetches what it shows.
 */
export async function eventRoutes(app: FastifyInstance, ctx: AppContext): Promise<void> {
  const open = new Set<ServerResponse>();

  // Open streams would keep app.close() waiting: end them first.
  app.addHook('preClose', async () => {
    for (const res of open) res.end();
    open.clear();
  });

  app.get('/api/clients/:id/events', async (req, reply) => {
    const { id } = parseBody(IdParams, req.params);
    const user = requireClientAccess(req, id, ['client_admin', 'agent']);
    if (open.size >= MAX_STREAMS) return reply.code(503).send({ error: 'Too many live connections, try again later' });

    reply.hijack();
    const res = reply.raw;
    res.writeHead(200, {
      'content-type': 'text/event-stream; charset=utf-8',
      'cache-control': 'no-store, no-transform',
      connection: 'keep-alive',
      // nginx / proxies: do not buffer the stream
      'x-accel-buffering': 'no',
      'x-content-type-options': 'nosniff',
    });
    res.write('retry: 3000\n\n');
    res.write('event: ready\ndata: {}\n\n');
    open.add(res);

    const unsubscribe = ctx.events.subscribe((event) => {
      if (event.clientId !== id) return;
      res.write(`event: ${event.type}\ndata: ${JSON.stringify({ contactId: event.contactId, ...(event.type === 'message' ? { messageId: event.messageId } : {}) })}\n\n`);
    });

    // Keep proxies from closing an idle stream, and stop streaming after logout / expiry.
    const ping = setInterval(() => {
      ctx.sessions
        .isActive(user.sessionId)
        .then((ok) => {
          if (ok) res.write(': ping\n\n');
          else {
            res.write('event: logout\ndata: {}\n\n');
            res.end();
          }
        })
        .catch(() => res.write(': ping\n\n'));
    }, PING_MS);

    const cleanup = () => {
      clearInterval(ping);
      unsubscribe();
      open.delete(res);
    };
    res.on('close', cleanup);
    req.log.debug({ clientId: id, userId: user.id, streams: open.size }, 'live inbox stream opened');
  });
}
