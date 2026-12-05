import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import type { ClientWithMenu } from '../bot/processor.js';
import { safeEqual } from '../lib/crypto.js';
import type { AppContext } from '../context.js';

const Params = z.object({
  clientSlug: z.string().min(1).max(100),
  webhookSecret: z.string().min(1).max(200),
});

/**
 * POST /webhook/evolution/:clientSlug/:webhookSecret
 * Unknown client or wrong secret -> 404. Otherwise 200 immediately; processing continues in the background.
 */
export async function webhookRoutes(app: FastifyInstance, ctx: AppContext): Promise<void> {
  app.post('/webhook/evolution/:clientSlug/:webhookSecret', { bodyLimit: 10 * 1024 * 1024 }, async (req, reply) => {
    const params = Params.safeParse(req.params);
    if (!params.success) return reply.code(404).send({ error: 'Not found' });
    const { clientSlug, webhookSecret } = params.data;

    const client = (await ctx.db.client.findUnique({
      where: { slug: clientSlug },
      include: { menuItems: { orderBy: [{ sortOrder: 'asc' }, { key: 'asc' }] } },
    })) as ClientWithMenu | null;

    let authorised = false;
    if (client) {
      try {
        authorised = safeEqual(ctx.secrets.decrypt(client.webhookSecretEnc), webhookSecret);
      } catch (err) {
        req.log.error({ err: (err as Error).message, client: clientSlug }, 'cannot decrypt webhook secret (APP_ENCRYPTION_KEY changed?)');
      }
    }
    if (!client || !authorised) {
      req.log.warn({ client: clientSlug }, 'webhook rejected: unknown client or wrong secret');
      return reply.code(404).send({ error: 'Not found' });
    }

    reply.code(200).send({ ok: true });

    if (!client.isActive) {
      req.log.info({ client: clientSlug }, 'client disabled, webhook ignored');
      return reply;
    }
    const body = req.body;
    setImmediate(() => {
      try {
        ctx.processor.enqueueWebhook(client, body);
      } catch (err) {
        req.log.error({ err }, 'enqueue failed');
      }
    });
    return reply;
  });
}
