import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import { requireUser } from '../auth/guard.js';
import { dummyPasswordHash, verifyPassword } from '../auth/password.js';
import type { AppContext } from '../context.js';
import { audit } from '../lib/audit.js';
import { parseBody } from './validation.js';

const LoginBody = z.object({
  email: z.string().trim().toLowerCase().email().max(200),
  password: z.string().min(1).max(200),
});

export async function authRoutes(app: FastifyInstance, ctx: AppContext): Promise<void> {
  app.post(
    '/api/auth/login',
    {
      config: {
        // 10 attempts per 15 minutes per IP + email: stops password guessing on one account
        // without locking out colleagues behind the same office IP.
        rateLimit: {
          max: 10,
          timeWindow: '15 minutes',
          hook: 'preHandler',
          keyGenerator: (req) => {
            const email = (req.body as { email?: unknown } | undefined)?.email;
            return `${req.ip}|${typeof email === 'string' ? email.trim().toLowerCase().slice(0, 200) : ''}`;
          },
        },
      },
    },
    async (req, reply) => {
      const { email, password } = parseBody(LoginBody, req.body);
      const user = await ctx.db.user.findUnique({ where: { email } });
      // Same work whether or not the email exists.
      const ok = await verifyPassword(user?.passwordHash ?? (await dummyPasswordHash()), password);
      if (!user || !ok || !user.isActive) {
        await audit(ctx.db, ctx.log, user?.id ?? null, 'login.failed', { email, ip: req.ip });
        return reply.code(401).send({ error: 'Wrong email or password' });
      }
      await ctx.sessions.purgeExpired();
      const token = await ctx.sessions.create(user.id, { ip: req.ip, userAgent: req.headers['user-agent'] });
      await ctx.db.user.update({ where: { id: user.id }, data: { lastLoginAt: new Date() } });
      await audit(ctx.db, ctx.log, user.id, 'login', { ip: req.ip });
      ctx.sessions.setCookie(reply, token);
      return { user: { id: user.id, email: user.email, role: user.role, clientId: user.clientId } };
    },
  );

  app.post('/api/auth/logout', async (req, reply) => {
    if (req.user) {
      await ctx.sessions.destroy(req.user.sessionId);
      await audit(ctx.db, ctx.log, req.user.id, 'logout');
    }
    ctx.sessions.clearCookie(reply);
    return { ok: true };
  });

  app.get('/api/auth/me', async (req) => {
    const user = requireUser(req);
    const client = user.clientId
      ? await ctx.db.client.findUnique({ where: { id: user.clientId }, select: { id: true, name: true, slug: true } })
      : null;
    // Active clients (in this user's scope) whose AI questions get the fallback reply: no key saved
    const missingWhere =
      user.role === 'superadmin'
        ? { isActive: true, aiApiKeyEnc: null }
        : user.clientId
          ? { id: user.clientId, isActive: true, aiApiKeyEnc: null }
          : null;
    const aiMissing = missingWhere
      ? (await ctx.db.client.findMany({ where: missingWhere, select: { name: true }, orderBy: { name: 'asc' } })).map((c) => c.name)
      : [];
    return {
      user: { id: user.id, email: user.email, role: user.role, clientId: user.clientId },
      client,
      app: {
        dryRun: ctx.config.EVOLUTION_DRY_RUN,
        aiMissing,
      },
    };
  });
}
