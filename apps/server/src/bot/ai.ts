import type { Content } from '@google/genai';

export interface ChatTurn {
  role: 'user' | 'model';
  text: string;
}

export const AI_PROVIDERS = ['gemini', 'openai', 'anthropic', 'xai', 'custom'] as const;
export type AiProvider = (typeof AI_PROVIDERS)[number];

/** Keep the labels and default models in step with apps/web/src/lib/ai-providers.ts. */
export const AI_PROVIDER_INFO: Record<AiProvider, { label: string; defaultModel: string; baseUrl: string | null }> = {
  gemini: { label: 'Google Gemini', defaultModel: 'gemini-3.5-flash-lite', baseUrl: null },
  openai: { label: 'OpenAI', defaultModel: 'gpt-6-luna', baseUrl: 'https://api.openai.com/v1' },
  anthropic: { label: 'Anthropic (Claude)', defaultModel: 'claude-haiku-5-5', baseUrl: null },
  xai: { label: 'xAI (Grok)', defaultModel: 'grok-4.20-0309-non-reasoning', baseUrl: 'https://api.x.ai/v1' },
  // The admin enters the base URL
  custom: { label: 'Other (OpenAI-compatible)', defaultModel: '', baseUrl: null },
};

export interface AiRequest {
  provider: AiProvider;
  model: string;
  /** Same provider and key: tried once instead of the main model when that one is busy. */
  backupModel?: string | null;
  /** Decrypted provider key. Never logged. */
  apiKey: string;
  /** Only used by the "custom" provider. */
  baseUrl: string | null;
  systemPrompt: string;
  /** Oldest first; the last turn is the customer's current message. */
  history: ChatTurn[];
}

export interface AiReplier {
  generate(req: AiRequest): Promise<string>;
}

export const AI_TEMPERATURE = 0.4;
/** Cap for models that answer directly. Replies are short; the prompt asks for that. */
export const AI_MAX_OUTPUT_TOKENS = 800;
/** Cap for models that may think first: thinking tokens count against the limit. */
export const AI_MAX_OUTPUT_TOKENS_THINKING = 4096;

/**
 * Merge neighbours with the same role and drop leading model turns, so the history alternates
 * and starts with the customer (Gemini requires it; OpenAI and Anthropic are happy with it too).
 */
export function normalizeTurns(history: readonly ChatTurn[]): ChatTurn[] {
  const merged: ChatTurn[] = [];
  for (const turn of history) {
    const text = turn.text.trim();
    if (!text) continue;
    const last = merged.at(-1);
    if (last && last.role === turn.role) last.text = `${last.text}\n${text}`;
    else merged.push({ role: turn.role, text });
  }
  while (merged[0]?.role === 'model') merged.shift();
  return merged;
}

export function toGeminiContents(history: readonly ChatTurn[]): Content[] {
  return normalizeTurns(history).map((t) => ({ role: t.role, parts: [{ text: t.text }] }));
}

/** Safety net for markdown that slips through: **bold** -> *bold*, "# Title" -> *Title*, "- item" -> "• item". */
export function toWhatsAppFormat(text: string): string {
  return text
    .replace(/\*\*(.+?)\*\*/g, '*$1*')
    .replace(/__(.+?)__/g, '_$1_')
    .replace(/^#{1,6}\s+(.+)$/gm, '*$1*')
    .replace(/^\s*[-*]\s+/gm, '• ')
    .replace(/\n{3,}/g, '\n\n')
    .trim();
}

/** What every provider adapter gets: a normalized history and an abort signal for the timeout. */
export interface ProviderCall {
  req: AiRequest;
  turns: ChatTurn[];
  signal: AbortSignal;
  timeoutMs: number;
}
