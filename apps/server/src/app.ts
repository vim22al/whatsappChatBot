import fastifyCookie from '@fastify/cookie';
import fastifyRateLimit from '@fastify/rate-limit';
import Fastify, { LogController, type FastifyBaseLogger, type FastifyInstance } from 'fastify';
import { HttpError, sendError } from './auth/guard.js';
import type { AppContext } from './context.js';
import { maskUrl } from './logger.js';
import { authRoutes } from './routes/auth.js';
import { clientRoutes } from './routes/clients.js';
import { contactRoutes } from './routes/contacts.js';
import { eventRoutes } from './routes/events.js';
import { inboxRoutes } from './routes/inbox.js';
import { statsRoutes } from './routes/stats.js';
import { webRoutes } from './routes/web.js';
import { webhookRoutes } from './routes/webhook.js';

const SECURITY_HEADERS: Record<string, string> = {
  'x-content-type-options': 'nosniff',
  'x-frame-options': 'DENY',
  'referrer-policy': 'same-origin',
  'content-security-policy':
    "default-src 'self'; img-src 'self' data:; style-src 'self' 'unsafe-inline'; script-src 'self'; connect-src 'self'; frame-ancestors 'none'; base-uri 'self'; form-action 'self'",
};

export async function buildApp(ctx: AppContext, opts: { webDir?: string | null } = {}): Promise<FastifyInstance> {
  const app = Fastify({
    loggerInstance: ctx.log as FastifyBaseLogger,
    trustProxy: true,
    // Fastify's built-in request log prints the raw URL, which contains the webhook secret.
    logController: new LogController({ disableRequestLogging: true }),
    bodyLimit: 1024 * 1024,
  });

  app.decorateRequest('user', null);
  await app.register(fastifyCookie);
  await app.register(fastifyRateLimit, { global: false });

  app.addHook('onRequest', async (req, reply) => {
    for (const [k, v] of Object.entries(SECURITY_HEADERS)) reply.header(k, v);
    if (req.url.startsWith('/api/')) {
      req.user = await ctx.sessions.resolve(ctx.sessions.tokenFrom(req));
      reply.header('cache-control', 'no-store');
    }
  });

  app.addHook('onResponse', async (req, reply) => {
    if (req.url === '/healthz' || !(req.url.startsWith('/api/') || req.url.startsWith('/webhook/'))) return;
    req.log.info(
      { method: req.method, url: maskUrl(req.url), status: reply.statusCode, ms: Math.round(reply.elapsedTime), user: req.user?.id },
      'request',
    );
  });

  app.setErrorHandler((err: Error & { statusCode?: number }, req, reply) => {
    if (err instanceof HttpError) return sendError(reply, err);
    const status = err.statusCode ?? 500;
    if (status < 500) return reply.code(status).send({ error: err.message });
    req.log.error({ err }, 'unhandled error');
    return reply.code(500).send({ error: 'Something went wrong. Check the server logs.' });
  });

  app.get('/healthz', async (_req, reply) => {
    try {
      await ctx.db.$queryRaw`SELECT 1`;
      return { ok: true };
    } catch {
      return reply.code(503).send({ ok: false, db: 'down' });
    }
  });

  await webhookRoutes(app, ctx);
  await authRoutes(app, ctx);
  await clientRoutes(app, ctx);
  await inboxRoutes(app, ctx);
  await contactRoutes(app, ctx);
  await statsRoutes(app, ctx);
  await eventRoutes(app, ctx);
  await webRoutes(app, opts.webDir ?? null);

  return app;
}
