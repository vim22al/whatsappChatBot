import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import { HttpError, requireClientAccess, requireRole, requireUser } from '../auth/guard.js';
import { AI_PROVIDER_INFO, type AiProvider } from '../bot/ai.js';
import { aiRequestFor } from '../bot/ai-reply.js';
import { DEFAULT_GREETING_KEYWORDS, DEFAULT_HANDOFF_KEYWORDS } from '../bot/defaults.js';
import { sortMenuItems } from '../bot/engine.js';
import { runTestChat } from '../bot/test-chat.js';
import type { AppContext } from '../context.js';
import { CrmError } from '../crm/perfex.js';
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
    aiProvider: c.aiProvider,
    aiModel: c.aiModel,
    aiBackupModel: c.aiBackupModel,
    aiBaseUrl: c.aiBaseUrl,
    hasAiKey: c.aiApiKeyEnc !== null,
    isHealthcare: c.isHealthcare,
    botEnabled: c.botEnabled,
    crmEnabled: c.crmEnabled,
    crmUrl: c.crmUrl,
    hasCrmToken: c.crmApiTokenEnc !== null,
    crmLeadSourceId: c.crmLeadSourceId,
    crmLeadStatusId: c.crmLeadStatusId,
    crmAssignedStaffId: c.crmAssignedStaffId,
    webhookUrl: webhookUrl(c),
    createdAt: c.createdAt,
    updatedAt: c.updatedAt,
  });

  const toBotDto = (c: Client & { menuItems: MenuItem[] }) => ({
    clientId: c.id,
    name: c.name,
    aiProvider: c.aiProvider,
    aiModel: c.aiModel,
    hasAiKey: c.aiApiKeyEnc !== null,
    isHealthcare: c.isHealthcare,
    settings: {
      botEnabled: c.botEnabled,
      welcomeMenu: c.welcomeMenu,
      greetingKeywords: c.greetingKeywords,
      handoffKeywords: c.handoffKeywords,
      handoffReply: c.handoffReply,
      callbackAskReply: c.callbackAskReply,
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

  const fieldError = (path: string, message: string) => new HttpError(400, `${path}: ${message}`, [{ path, message }]);

  /**
   * AI settings to store. current = the saved client (null when creating). Rules: an empty model
   * means the provider's default; the backup model is optional, must differ from the main one and
   * is dropped with a provider switch unless a new one is given; "custom" needs a base URL;
   * switching provider needs that provider's key (the saved key belongs to the old one).
   */
  function aiData(
    body: {
      aiProvider?: AiProvider;
      aiModel?: string;
      aiBackupModel?: string | null;
      aiApiKey?: string;
      aiBaseUrl?: string | null;
    },
    current: Client | null,
  ) {
    const provider = body.aiProvider ?? current?.aiProvider ?? 'gemini';
    const info = AI_PROVIDER_INFO[provider];
    const providerChanged = current !== null && provider !== current.aiProvider;
    const model = (body.aiModel ?? (providerChanged ? '' : (current?.aiModel ?? ''))) || info.defaultModel;
    if (!model) throw fieldError('aiModel', 'Enter the model name, exactly as the provider names it');
    const backupModel =
      (body.aiBackupModel !== undefined ? body.aiBackupModel : providerChanged ? null : (current?.aiBackupModel ?? null)) || null;
    if (backupModel === model) {
      throw fieldError('aiBackupModel', 'Choose a different model than the main one, or leave it empty');
    }
    const baseUrl = provider === 'custom' ? (body.aiBaseUrl !== undefined ? body.aiBaseUrl : (current?.aiBaseUrl ?? null)) : null;
    if (provider === 'custom' && !baseUrl) {
      throw fieldError('aiBaseUrl', 'Enter the base URL of the OpenAI-compatible API, e.g. https://openrouter.ai/api/v1');
    }
    if (providerChanged && current.aiApiKeyEnc && !body.aiApiKey) {
      throw fieldError('aiApiKey', `Enter the ${info.label} API key. The saved key is for ${AI_PROVIDER_INFO[current.aiProvider].label}.`);
    }
    return {
      aiProvider: provider,
      aiModel: model,
      aiBackupModel: backupModel,
      aiBaseUrl: baseUrl,
      ...(body.aiApiKey ? { aiApiKeyEnc: ctx.secrets.encrypt(body.aiApiKey) } : {}),
    };
  }

  interface CrmBody {
    crmEnabled?: boolean;
    crmUrl?: string | null;
    crmApiToken?: string;
    crmLeadSourceId?: number | null;
    crmLeadStatusId?: number | null;
    crmAssignedStaffId?: number | null;
  }

  /** CRM settings to store. Switching CRM leads on needs the URL, a token and the three Perfex ids. */
  function crmData(body: CrmBody, current: Client | null) {
    const pick = <K extends 'crmUrl' | 'crmLeadSourceId' | 'crmLeadStatusId' | 'crmAssignedStaffId'>(k: K) =>
      body[k] !== undefined ? body[k] : (current?.[k] ?? null);
    const data = {
      crmEnabled: body.crmEnabled ?? current?.crmEnabled ?? false,
      crmUrl: pick('crmUrl'),
      crmLeadSourceId: pick('crmLeadSourceId'),
      crmLeadStatusId: pick('crmLeadStatusId'),
      crmAssignedStaffId: pick('crmAssignedStaffId'),
    };
    if (data.crmEnabled) {
      const why = 'is needed to save call requests in the CRM';
      if (!data.crmUrl) throw fieldError('crmUrl', `The CRM address ${why}`);
      if (!body.crmApiToken && !current?.crmApiTokenEnc) throw fieldError('crmApiToken', `The API token ${why}`);
      if (!data.crmLeadSourceId) throw fieldError('crmLeadSourceId', `The lead source id ${why}`);
      if (!data.crmLeadStatusId) throw fieldError('crmLeadStatusId', `The lead status id ${why}`);
      if (!data.crmAssignedStaffId) throw fieldError('crmAssignedStaffId', `The staff id ${why}`);
    }
    return { ...data, ...(body.crmApiToken ? { crmApiTokenEnc: ctx.secrets.encrypt(body.crmApiToken) } : {}) };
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
          ...aiData(body, null),
          ...crmData(body, null),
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
    const current = await loadClient(id);
    const {
      apiKey,
      aiProvider,
      aiModel,
      aiBackupModel,
      aiApiKey,
      aiBaseUrl,
      crmEnabled,
      crmUrl,
      crmApiToken,
      crmLeadSourceId,
      crmLeadStatusId,
      crmAssignedStaffId,
      ...fields
    } = body;
    const ai = { aiProvider, aiModel, aiBackupModel, aiApiKey, aiBaseUrl };
    const touchesAi = Object.values(ai).some((v) => v !== undefined);
    const crm = { crmEnabled, crmUrl, crmApiToken, crmLeadSourceId, crmLeadStatusId, crmAssignedStaffId };
    const touchesCrm = Object.values(crm).some((v) => v !== undefined);
    const client = await ctx.db.client.update({
      where: { id },
      data: {
        ...fields,
        ...(apiKey ? { evolutionApiKeyEnc: ctx.secrets.encrypt(apiKey) } : {}),
        ...(touchesAi ? aiData(ai, current) : {}),
        ...(touchesCrm ? crmData(crm, current) : {}),
      },
    });
    await audit(ctx.db, ctx.log, user.id, 'client.update', {
      clientId: id,
      fields: [
        ...Object.keys(fields),
        ...(touchesAi ? ['aiProvider', 'aiModel', 'aiBackupModel', 'aiBaseUrl'] : []),
        ...(touchesCrm ? ['crmEnabled', 'crmUrl', 'crmLeadSourceId', 'crmLeadStatusId', 'crmAssignedStaffId'] : []),
      ],
      apiKeyChanged: Boolean(apiKey),
      aiKeyChanged: Boolean(aiApiKey),
      crmTokenChanged: Boolean(crmApiToken),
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

  /**
   * One tiny request to the client's AI provider with the stored settings: the main model, and
   * the backup model on its own when one is set (each without falling back to the other).
   */
  app.post('/api/clients/:id/test-ai', { config: { rateLimit: { max: 10, timeWindow: '1 minute' } } }, async (req) => {
    const user = requireRole(req, 'superadmin');
    const { id } = parseBody(IdParams, req.params);
    const client = await loadClient(id);
    if (!client.aiApiKeyEnc) throw new HttpError(400, 'Add the AI API key first');
    const request = aiRequestFor(client, ctx.secrets, {
      systemPrompt: 'This is a connection test. Reply with the single word OK.',
      history: [{ role: 'user', text: 'Connection test' }],
    });
    const testModel = async (model: string) => {
      const started = Date.now();
      try {
        const reply = await ctx.ai.generate({ ...request, model, backupModel: null });
        return { ok: true as const, model, ms: Date.now() - started, reply: reply.slice(0, 200) };
      } catch (err) {
        const error = ((err as Error).message ?? String(err)).slice(0, 500);
        return { ok: false as const, model, ms: Date.now() - started, error };
      }
    };
    const [main, backup] = await Promise.all([
      testModel(client.aiModel),
      client.aiBackupModel ? testModel(client.aiBackupModel) : null,
    ]);
    const outcome = (r: typeof main) => ({ ok: r.ok, ms: r.ms, ...(r.ok ? {} : { error: r.error.slice(0, 200) }) });
    await audit(ctx.db, ctx.log, user.id, 'client.test_ai', {
      clientId: id,
      provider: client.aiProvider,
      model: client.aiModel,
      ...outcome(main),
      ...(backup ? { backupModel: backup.model, backup: outcome(backup) } : {}),
    });
    return { ...main, ...(backup ? { backup } : {}) };
  });

  /** A harmless lead search in the client's Perfex CRM with the stored URL and token. */
  app.post('/api/clients/:id/test-crm', { config: { rateLimit: { max: 10, timeWindow: '1 minute' } } }, async (req) => {
    const user = requireRole(req, 'superadmin');
    const { id } = parseBody(IdParams, req.params);
    const client = await loadClient(id);
    if (!client.crmUrl) throw new HttpError(400, 'Add the CRM address first');
    if (!client.crmApiTokenEnc) throw new HttpError(400, 'Add the CRM API token first');
    const started = Date.now();
    try {
      await ctx.crm.testConnection({ baseUrl: client.crmUrl, token: ctx.secrets.decrypt(client.crmApiTokenEnc) });
      const ms = Date.now() - started;
      await audit(ctx.db, ctx.log, user.id, 'client.test_crm', { clientId: id, ok: true, ms });
      return { ok: true, ms };
    } catch (err) {
      const status = err instanceof CrmError ? err.status : null;
      const error = (err as Error).message.slice(0, 500);
      await audit(ctx.db, ctx.log, user.id, 'client.test_crm', { clientId: id, ok: false, error: error.slice(0, 200) });
      return { ok: false, status, error };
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
          ...(s.callbackAskReply !== undefined ? { callbackAskReply: s.callbackAskReply } : {}),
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
      {
        ai: ctx.ai,
        secrets: ctx.secrets,
        log: ctx.log.child({ mod: 'test-chat', client: client.slug }),
        aiHistoryLimit: ctx.config.AI_HISTORY_LIMIT,
      },
      client,
      body,
    );
  });
}
