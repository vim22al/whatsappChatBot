import type { Logger } from 'pino';
import type { SecretBox } from '../lib/crypto.js';
import { AI_PROVIDER_INFO, type AiProvider, type AiReplier, type AiRequest, type ChatTurn } from './ai.js';
import { DEFAULT_FALLBACK_REPLY } from './defaults.js';
import { buildSystemPrompt, type PromptClient } from './prompt.js';

/** The client's stored AI settings (the key still encrypted). */
export interface AiSettings {
  aiProvider: AiProvider;
  aiModel: string;
  aiBackupModel: string | null;
  aiApiKeyEnc: string | null;
  aiBaseUrl: string | null;
}

export interface AiClient extends PromptClient, AiSettings {
  fallbackReply: string;
}

export interface AiReplyResult {
  text: string;
  source: 'ai' | 'system';
  kind: 'ai' | 'ai_fallback';
  error: string | null;
  ms: number;
}

/** Request for the client's provider; throws when no key is saved. */
export function aiRequestFor(
  client: AiSettings,
  secrets: SecretBox,
  prompt: Pick<AiRequest, 'systemPrompt' | 'history'>,
): AiRequest {
  if (!client.aiApiKeyEnc) {
    throw new Error(`No API key saved for ${AI_PROVIDER_INFO[client.aiProvider].label}. Add it in Clients, AI section.`);
  }
  return {
    provider: client.aiProvider,
    model: client.aiModel,
    backupModel: client.aiBackupModel,
    apiKey: secrets.decrypt(client.aiApiKeyEnc),
    baseUrl: client.aiBaseUrl,
    ...prompt,
  };
}

/**
 * AI answer for the last customer turn, from the client's own provider and key. On any error
 * the client's fallback text is returned (source "system", kind "ai_fallback") together with
 * the error. Shared by WhatsApp and the test chat.
 */
export async function generateAiReply(
  ai: AiReplier,
  secrets: SecretBox,
  client: AiClient,
  customerName: string | null,
  history: ChatTurn[],
  log: Logger,
): Promise<AiReplyResult> {
  const started = Date.now();
  const meta = {
    provider: client.aiProvider,
    model: client.aiModel,
    ...(client.aiBackupModel ? { backupModel: client.aiBackupModel } : {}),
  };
  try {
    const req = aiRequestFor(client, secrets, { systemPrompt: buildSystemPrompt(client, customerName), history });
    const text = await ai.generate(req);
    const ms = Date.now() - started;
    log.info({ ...meta, ms, chars: text.length }, 'AI reply generated');
    return { text, source: 'ai', kind: 'ai', error: null, ms };
  } catch (err) {
    const ms = Date.now() - started;
    const message = (err as Error).message ?? String(err);
    log.error({ ...meta, ms, err: message }, 'AI error, sending fallback');
    return {
      text: client.fallbackReply || DEFAULT_FALLBACK_REPLY,
      source: 'system',
      kind: 'ai_fallback',
      error: `AI: ${message.slice(0, 500)}`,
      ms,
    };
  }
}
