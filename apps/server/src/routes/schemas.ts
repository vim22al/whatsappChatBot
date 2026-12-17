import { z } from 'zod';
import { AI_PROVIDERS } from '../bot/ai.js';
import { normalizeCrmUrl } from '../crm/perfex.js';

const trimmed = (max: number) => z.string().trim().max(max);

export const SlugSchema = z
  .string()
  .trim()
  .toLowerCase()
  .min(2)
  .max(50)
  .regex(/^[a-z0-9]+(?:-[a-z0-9]+)*$/, 'Use lowercase letters, digits and dashes (e.g. humara-doctor)');

export const EvolutionUrlSchema = z
  .string()
  .trim()
  .url('Enter a full URL, e.g. https://evo.avptechsolution.com')
  .transform((u) => u.replace(/\/+$/, ''))
  .refine((u) => /^https?:\/\//i.test(u), 'Must start with https:// or http://')
  .refine((u) => !/\/manager$/i.test(u), 'Use the base URL without /manager (that is the manager UI)');

/** Digits only with country code, or empty -> null */
export const PhoneSchema = z
  .string()
  .trim()
  .transform((s) => s.replace(/\D/g, ''))
  .refine((s) => s === '' || (s.length >= 8 && s.length <= 15), 'Enter the number with country code, e.g. 919876543210')
  .transform((s) => (s === '' ? null : s));

/** Model id as the provider names it, e.g. gemini-3.5-flash-lite, claude-haiku-5-5, meta-llama/llama-4:free */
export const AiModelSchema = z
  .string()
  .trim()
  .min(2, 'Enter the model name')
  .max(100)
  .regex(/^[a-zA-Z0-9.\-_/:@]+$/, 'Invalid model name');

export const AiProviderSchema = z.enum(AI_PROVIDERS);

/** Base URL of an OpenAI-compatible API (the part before /chat/completions). Empty -> null. */
export const AiBaseUrlSchema = z
  .string()
  .trim()
  .transform((u) => u.replace(/\/+$/, '').replace(/\/chat\/completions$/i, ''))
  .refine((u) => u === '' || /^https?:\/\/[^\s/]+/i.test(u), 'Enter a full URL, e.g. https://openrouter.ai/api/v1')
  .transform((u) => (u === '' ? null : u));

/** Perfex CRM address; a pasted /admin or /api part is removed. Empty -> null. */
export const CrmUrlSchema = z
  .string()
  .trim()
  .transform((u) => (u === '' ? '' : normalizeCrmUrl(u)))
  .refine((u) => u === '' || /^https?:\/\/[^\s/]+/i.test(u), 'Enter the CRM address, e.g. https://ai.lyicrm.com')
  .transform((u) => (u === '' ? null : u));

/** A Perfex record id (lead source, lead status, staff member), as a number or the text of one. Empty -> null. */
export const CrmIdSchema = z
  .union([z.number(), z.string().trim()])
  .nullable()
  .transform((v, ctx) => {
    if (v === null || v === '') return null;
    const n = typeof v === 'number' ? v : Number(v);
    if (!Number.isInteger(n) || n <= 0 || n > 2_147_483_647) {
      ctx.addIssue({ code: 'custom', message: 'Enter the id number from Perfex, e.g. 2' });
      return z.NEVER;
    }
    return n;
  });

const clientFields = {
  name: trimmed(100).min(1, 'Name is required'),
  evolutionUrl: EvolutionUrlSchema,
  instanceName: trimmed(100).min(1, 'Instance name is required'),
  /** Write-only. Omitted or empty = keep the stored key. */
  apiKey: z.string().trim().max(500).optional(),
  adminPhone: PhoneSchema.optional(),
  aiProvider: AiProviderSchema.default('gemini'),
  /** Empty or omitted = the provider's default model. */
  aiModel: z.union([z.literal(''), AiModelSchema]).optional(),
  /** Same provider and key, tried when the main model is busy. Empty or null = none. */
  aiBackupModel: z.union([z.literal(''), AiModelSchema]).nullable().optional(),
  /** Write-only. Omitted or empty = keep the stored key. */
  aiApiKey: z.string().trim().max(500).optional(),
  aiBaseUrl: AiBaseUrlSchema.nullable().optional(),
  isHealthcare: z.boolean().default(false),
  botEnabled: z.boolean().default(true),
  isActive: z.boolean().default(true),
  crmEnabled: z.boolean().default(false),
  crmUrl: CrmUrlSchema.nullable().optional(),
  /** Write-only. Omitted or empty = keep the stored token. */
  crmApiToken: z.string().trim().max(500).optional(),
  crmLeadSourceId: CrmIdSchema.optional(),
  crmLeadStatusId: CrmIdSchema.optional(),
  crmAssignedStaffId: CrmIdSchema.optional(),
};

export const ClientCreateSchema = z.object({ ...clientFields, slug: SlugSchema });

export const ClientUpdateSchema = z
  .object({
    name: clientFields.name,
    evolutionUrl: clientFields.evolutionUrl,
    instanceName: clientFields.instanceName,
    apiKey: clientFields.apiKey,
    adminPhone: clientFields.adminPhone,
    aiProvider: AiProviderSchema,
    aiModel: clientFields.aiModel.unwrap(),
    aiBackupModel: clientFields.aiBackupModel.unwrap(),
    aiApiKey: clientFields.aiApiKey,
    aiBaseUrl: AiBaseUrlSchema.nullable(),
    isHealthcare: z.boolean(),
    botEnabled: z.boolean(),
    isActive: z.boolean(),
    crmEnabled: z.boolean(),
    crmUrl: CrmUrlSchema.nullable(),
    crmApiToken: clientFields.crmApiToken,
    crmLeadSourceId: CrmIdSchema,
    crmLeadStatusId: CrmIdSchema,
    crmAssignedStaffId: CrmIdSchema,
  })
  .partial();

const Keyword = z.string().trim().min(1).max(60);

export const MenuItemSchema = z.object({
  key: z.string().trim().regex(/^[1-9]$/, 'Menu number must be 1-9'),
  title: trimmed(100).min(1, 'Menu title is required'),
  reply: z.string().trim().min(1, 'Menu reply is required').max(4000),
});

export const BotSettingsSchema = z.object({
  botEnabled: z.boolean(),
  welcomeMenu: z.string().max(4000),
  greetingKeywords: z.array(Keyword).max(50),
  handoffKeywords: z.array(Keyword).max(50),
  handoffReply: z.string().max(2000),
  // Optional: a dashboard tab opened before this field existed must not clear it on save
  callbackAskReply: z.string().max(2000).optional(),
  nonTextReply: z.string().max(2000),
  fallbackReply: z.string().max(2000),
  systemPrompt: z.string().max(10_000),
  knowledgeBase: z.string().max(100_000),
  menuItems: z
    .array(MenuItemSchema)
    .max(9)
    .refine((items) => new Set(items.map((i) => i.key)).size === items.length, 'Each menu number can be used only once'),
});

export type BotSettingsInput = z.infer<typeof BotSettingsSchema>;

export const TestChatSchema = z.object({
  /** Draft settings from the editor (unsaved changes can be tested). */
  settings: BotSettingsSchema,
  /** Conversation so far, oldest first. */
  history: z
    .array(z.object({ role: z.enum(['customer', 'bot']), text: z.string().max(5000) }))
    .max(40)
    .default([]),
  text: z.string().trim().min(1).max(2000),
  customerName: z.string().trim().max(60).optional(),
});
