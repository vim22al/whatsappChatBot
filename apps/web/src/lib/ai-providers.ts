// AI providers a client can use. Keep labels and default models in step with
// apps/server/src/bot/ai.ts (AI_PROVIDER_INFO).

export type AiProvider = 'gemini' | 'openai' | 'anthropic' | 'xai' | 'custom';

export interface AiProviderInfo {
  label: string;
  /** Filled in when the provider is picked; empty = the admin types it. */
  defaultModel: string;
  /** Suggestions in the model field. Any model the provider offers works. */
  models: string[];
  keyHint: string;
}

export const AI_PROVIDERS: Record<AiProvider, AiProviderInfo> = {
  gemini: {
    label: 'Google Gemini',
    defaultModel: 'gemini-3.5-flash-lite',
    models: ['gemini-3.5-flash-lite', 'gemini-3.8-flash'],
    keyHint: 'Create a key in Google AI Studio.',
  },
  openai: {
    label: 'OpenAI',
    defaultModel: 'gpt-6-luna',
    models: ['gpt-6-luna', 'gpt-6.1-terra'],
    keyHint: 'Create a key in the OpenAI platform (API keys).',
  },
  anthropic: {
    label: 'Anthropic (Claude)',
    defaultModel: 'claude-haiku-5-5',
    models: ['claude-haiku-5-5', 'claude-sonnet-5-5'],
    keyHint: 'Create a key in the Claude Console (API keys).',
  },
  xai: {
    label: 'xAI (Grok)',
    defaultModel: 'grok-4.20-0309-non-reasoning',
    models: ['grok-4.20-0309-non-reasoning', 'grok-4.3'],
    keyHint: 'Create a key in the xAI console.',
  },
  custom: {
    label: 'Other (OpenAI-compatible)',
    defaultModel: '',
    models: [],
    keyHint: 'The key of that service (OpenRouter, DeepSeek, Groq, Mistral, Together...).',
  },
};

export const AI_PROVIDER_ORDER: AiProvider[] = ['gemini', 'openai', 'anthropic', 'xai', 'custom'];

export function aiProviderLabel(p: AiProvider): string {
  return AI_PROVIDERS[p]?.label ?? p;
}
