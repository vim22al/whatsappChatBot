import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import { HttpError, requireClientAccess, requireRole, requireUser } from '../auth/guard.js';
import { DEFAULT_GREETING_KEYWORDS, DEFAULT_HANDOFF_KEYWORDS } from '../bot/defaults.js';
import { sortMenuItems } from '../bot/engine.js';
import { runTestChat } from '../bot/test-chat.js';
import type { AppContext } from '../context.js';
import { isUniqueViolation, type Client, type MenuItem } from '../db.js';
import { EvolutionError, type EvolutionConn } from '../evolution/client.js';
import { audit } from '../lib/audit.js';
import { generateWebhookSecret } from '../lib/crypto.js';
import { BotSettingsSchema, ClientCreateSchema, ClientUpdateSchema, TestChatSchema } from './schemas.js';
import { IdParams, parseBody } from './validation.js';

const defaultWelcomeMenu = (name: string) =>
  `Hello 🙏 Welcome to *${name}*!\n\nReply with a number:\n{{menu}}\n\nOr just type your question.`;

export async function clientRoutes(app: FastifyInstance, ctx: AppContext): Promise<void> {
  const webhookUrl = (c: Client) =>
    `${ctx.config.PUBLIC_BASE_URL}/webhook/evolution/${encodeURIComponent(c.slug)}/${ctx.secrets.decrypt(c.webhookSecretEnc)}`;

  /** Full view for the superadmin. Secrets are never returned, only whether the key is set. */
  const toDto = (c: Client) => ({
    id: c.id,
    name: c.name,
    slug: c.slug,
    isActive: c.isActive,
    evolutionUrl: c.evolutionUrl,
    instanceName: c.instanceName,
    hasApiKey: c.evolutionApiKeyEnc !== null,
    adminPhone: c.adminPhone,
    geminiModel: c.geminiModel,
    isHealthcare: c.isHealthcare,
    botEnabled: c.botEnabled,
    webhookUrl: webhookUrl(c),
    createdAt: c.createdAt,
    updatedAt: c.updatedAt,
  });

  const toBotDto = (c: Client & { menuItems: MenuItem[] }) => ({
    clientId: c.id,
    name: c.name,
    geminiModel: c.geminiModel,
    isHealthcare: c.isHealthcare,
    settings: {
      botEnabled: c.botEnabled,
      welcomeMenu: c.welcomeMenu,
      greetingKeywords: c.greetingKeywords,
      handoffKeywords: c.handoffKeywords,
      handoffReply: c.handoffReply,
      nonTextReply: c.nonTextReply,
      fallbackReply: c.fallbackReply,
      systemPrompt: c.systemPrompt,
      knowledgeBase: c.knowledgeBase,
      menuItems: sortMenuItems(c.menuItems).map(({ key, title, reply }) => ({ key, title, reply })),
    },
  });

  async function loadClient(id: string): Promise<Client> {
    const client = await ctx.db.client.findUnique({ where: { id } });
    if (!client) throw new HttpError(404, 'Client not found');
    return client;
  }

  function connOf(c: Client): EvolutionConn {
    if (!c.evolutionApiKeyEnc) throw new HttpError(400, 'Add the Evolution API key first');
    return { baseUrl: c.evolutionUrl, instance: c.instanceName, apiKey: ctx.secrets.decrypt(c.evolutionApiKeyEnc) };
  }

  // ---------- Clients (superadmin) ----------

  app.get('/api/clients', async (req) => {
    const user = requireUser(req);
    if (user.role === 'superadmin') {
      const clients = await ctx.db.client.findMany({ orderBy: { name: 'asc' } });
      return { clients: clients.map(toDto) };
    }
    const own = user.clientId
      ? await ctx.db.client.findUnique({ where: { id: user.clientId }, select: { id: true, name: true, slug: true, botEnabled: true, isActive: true } })
      : null;
    return { clients: own ? [own] : [] };
  });

  app.get('/api/clients/:id', async (req) => {
    requireRole(req, 'superadmin');
    const { id } = parseBody(IdParams, req.params);
    return { client: toDto(await loadClient(id)) };
  });

  app.post('/api/clients', async (req, reply) => {
    const user = requireRole(req, 'superadmin');
    const body = parseBody(ClientCreateSchema, req.body);
    try {
      const client = await ctx.db.client.create({
        data: {
          name: body.name,
          slug: body.slug,
          evolutionUrl: body.evolutionUrl,
          instanceName: body.instanceName,
          evolutionApiKeyEnc: body.apiKey ? ctx.secrets.encrypt(body.apiKey) : null,
          webhookSecretEnc: ctx.secrets.encrypt(generateWebhookSecret()),
          adminPhone: body.adminPhone ?? null,
          geminiModel: body.geminiModel,
          isHealthcare: body.isHealthcare,
          botEnabled: body.botEnabled,
          isActive: body.isActive,
          welcomeMenu: defaultWelcomeMenu(body.name),
          greetingKeywords: DEFAULT_GREETING_KEYWORDS,
          handoffKeywords: DEFAULT_HANDOFF_KEYWORDS,
        },
      });
      await audit(ctx.db, ctx.log, user.id, 'client.create', { clientId: client.id, slug: client.slug });
      return reply.code(201).send({ client: toDto(client) });
    } catch (err) {
      if (isUniqueViolation(err)) throw new HttpError(409, `The slug "${body.slug}" is already used by another client`);
      throw err;
    }
  });

  app.patch('/api/clients/:id', async (req) => {
    const user = requireRole(req, 'superadmin');
    const { id } = parseBody(IdParams, req.params);
    const body = parseBody(ClientUpdateSchema, req.body);
    await loadClient(id);
    const { apiKey, ...fields } = body;
    const client = await ctx.db.client.update({
      where: { id },
      data: { ...fields, ...(apiKey ? { evolutionApiKeyEnc: ctx.secrets.encrypt(apiKey) } : {}) },
    });
    await audit(ctx.db, ctx.log, user.id, 'client.update', {
      clientId: id,
      fields: Object.keys(fields),
      apiKeyChanged: Boolean(apiKey),
    });
    return { client: toDto(client) };
  });

  /** GET /instance/connectionState/{instance} with the stored settings. */
  app.post('/api/clients/:id/test-connection', async (req) => {
    const user = requireRole(req, 'superadmin');
    const { id } = parseBody(IdParams, req.params);
    const client = await loadClient(id);
    const conn = connOf(client);
    try {
      const { state } = await ctx.evolution.connectionState(conn);
      await audit(ctx.db, ctx.log, user.id, 'client.test_connection', { clientId: id, state });
      return { ok: true, state };
    } catch (err) {
      const status = err instanceof EvolutionError ? err.status : null;
      await audit(ctx.db, ctx.log, user.id, 'client.test_connection', { clientId: id, error: (err as Error).message.slice(0, 200) });
      return { ok: false, status, error: (err as Error).message };
    }
  });

  /** POST /webhook/set/{instance}: replaces the instance's current webhook. The UI asks first; the body must confirm. */
  app.post('/api/clients/:id/set-webhook', async (req) => {
    const user = requireRole(req, 'superadmin');
    const { id } = parseBody(IdParams, req.params);
    parseBody(z.object({ confirm: z.literal(true) }), req.body);
    const client = await loadClient(id);
    const conn = connOf(client);
    try {
      await ctx.evolution.setWebhook(conn, webhookUrl(client));
      await audit(ctx.db, ctx.log, user.id, 'client.set_webhook', { clientId: id, instance: client.instanceName });
      return { ok: true };
    } catch (err) {
      const status = err instanceof EvolutionError ? err.status : null;
      await audit(ctx.db, ctx.log, user.id, 'client.set_webhook_failed', { clientId: id, error: (err as Error).message.slice(0, 200) });
      return { ok: false, status, error: (err as Error).message };
    }
  });

  // ---------- Bot settings (superadmin, client_admin of that client) ----------

  app.get('/api/clients/:id/bot', async (req) => {
    const { id } = parseBody(IdParams, req.params);
    requireClientAccess(req, id, ['client_admin']);
    const client = await ctx.db.client.findUnique({ where: { id }, include: { menuItems: true } });
    if (!client) throw new HttpError(404, 'Client not found');
    return toBotDto(client);
  });

  app.put('/api/clients/:id/bot', async (req) => {
    const { id } = parseBody(IdParams, req.params);
    const user = requireClientAccess(req, id, ['client_admin']);
    const s = parseBody(BotSettingsSchema, req.body);
    await loadClient(id);
    const client = await ctx.db.$transaction(async (tx) => {
      await tx.menuItem.deleteMany({ where: { clientId: id } });
      if (s.menuItems.length > 0) {
        await tx.menuItem.createMany({ data: s.menuItems.map((m, i) => ({ ...m, clientId: id, sortOrder: i + 1 })) });
      }
      return tx.client.update({
        where: { id },
        data: {
          botEnabled: s.botEnabled,
          welcomeMenu: s.welcomeMenu,
          greetingKeywords: s.greetingKeywords,
          handoffKeywords: s.handoffKeywords,
          handoffReply: s.handoffReply,
          nonTextReply: s.nonTextReply,
          fallbackReply: s.fallbackReply,
          systemPrompt: s.systemPrompt,
          knowledgeBase: s.knowledgeBase,
        },
        include: { menuItems: true },
      });
    });
    await audit(ctx.db, ctx.log, user.id, 'bot.update', {
      clientId: id,
      botEnabled: s.botEnabled,
      menuItems: s.menuItems.length,
      knowledgeBaseChars: s.knowledgeBase.length,
    });
    return toBotDto(client);
  });

  app.post('/api/clients/:id/test-chat', { config: { rateLimit: { max: 30, timeWindow: '1 minute' } } }, async (req) => {
    const { id } = parseBody(IdParams, req.params);
    requireClientAccess(req, id, ['client_admin']);
    const body = parseBody(TestChatSchema, req.body);
    const client = await loadClient(id);
    return runTestChat(
      { ai: ctx.ai, log: ctx.log.child({ mod: 'test-chat', client: client.slug }), aiHistoryLimit: ctx.config.AI_HISTORY_LIMIT },
      client,
      body,
    );
  });
}
