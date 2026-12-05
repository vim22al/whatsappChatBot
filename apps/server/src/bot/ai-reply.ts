import type { Logger } from 'pino';
import type { AiReplier, ChatTurn } from './ai.js';
import { DEFAULT_FALLBACK_REPLY } from './defaults.js';
import { buildSystemPrompt, type PromptClient } from './prompt.js';

export interface AiClient extends PromptClient {
  geminiModel: string;
  fallbackReply: string;
}

export interface AiReplyResult {
  text: string;
  source: 'ai' | 'system';
  kind: 'ai' | 'ai_fallback';
  error: string | null;
  ms: number;
}

/**
 * Gemini answer for the last customer turn. On any error the client's fallback text is returned
 * (source "system", kind "ai_fallback") together with the error. Shared by WhatsApp and the test chat.
 */
export async function generateAiReply(
  ai: AiReplier,
  client: AiClient,
  customerName: string | null,
  history: ChatTurn[],
  log: Logger,
): Promise<AiReplyResult> {
  const started = Date.now();
  try {
    const text = await ai.generate({
      model: client.geminiModel,
      systemPrompt: buildSystemPrompt(client, customerName),
      history,
    });
    const ms = Date.now() - started;
    log.info({ model: client.geminiModel, ms, chars: text.length }, 'AI reply generated');
    return { text, source: 'ai', kind: 'ai', error: null, ms };
  } catch (err) {
    const ms = Date.now() - started;
    const message = (err as Error).message ?? String(err);
    log.error({ model: client.geminiModel, ms, err: message }, 'AI error, sending fallback');
    return {
      text: client.fallbackReply || DEFAULT_FALLBACK_REPLY,
      source: 'system',
      kind: 'ai_fallback',
      error: `AI: ${message.slice(0, 500)}`,
      ms,
    };
  }
}
