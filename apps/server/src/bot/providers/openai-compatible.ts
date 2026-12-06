import {
  AI_MAX_OUTPUT_TOKENS,
  AI_MAX_OUTPUT_TOKENS_THINKING,
  AI_PROVIDER_INFO,
  AI_TEMPERATURE,
  type AiRequest,
  type ProviderCall,
} from '../ai.js';

/** OpenAI reasoning models (o-series, GPT-5 and later) reject temperature and think before answering. */
function isOpenAiReasoningModel(model: string): boolean {
  return /^(o\d|gpt-([5-9]|\d{2,}))/i.test(model);
}

/** Request body parts that differ by provider. */
export function samplingFor(req: Pick<AiRequest, 'provider' | 'model'>): Record<string, unknown> {
  if (req.provider === 'openai') {
    return isOpenAiReasoningModel(req.model)
      ? { max_completion_tokens: AI_MAX_OUTPUT_TOKENS_THINKING, reasoning_effort: 'low' }
      : { max_completion_tokens: AI_MAX_OUTPUT_TOKENS, temperature: AI_TEMPERATURE };
  }
  // xAI and other OpenAI-compatible servers: max_tokens is the widely supported name
  return { max_tokens: AI_MAX_OUTPUT_TOKENS_THINKING, temperature: AI_TEMPERATURE };
}

export function chatCompletionsUrl(req: Pick<AiRequest, 'provider' | 'baseUrl'>): string {
  const base = req.provider === 'custom' ? req.baseUrl : AI_PROVIDER_INFO[req.provider].baseUrl;
  if (!base) throw new Error('No base URL set for the OpenAI-compatible provider');
  return `${base.replace(/\/+$/, '')}/chat/completions`;
}

interface ChatCompletion {
  choices?: { message?: { content?: string | null; refusal?: string | null }; finish_reason?: string }[];
  error?: { message?: string };
}

/** OpenAI, xAI (Grok) and any OpenAI-compatible API through POST {base}/chat/completions. */
export async function openAiCompatibleGenerate({ req, turns, signal }: ProviderCall): Promise<string> {
  const label = AI_PROVIDER_INFO[req.provider].label;
  const res = await fetch(chatCompletionsUrl(req), {
    method: 'POST',
    signal,
    headers: { 'content-type': 'application/json', authorization: `Bearer ${req.apiKey}` },
    body: JSON.stringify({
      model: req.model,
      messages: [
        { role: 'system', content: req.systemPrompt },
        ...turns.map((t) => ({ role: t.role === 'model' ? 'assistant' : 'user', content: t.text })),
      ],
      ...samplingFor(req),
    }),
  });

  const raw = await res.text();
  let data: ChatCompletion | null = null;
  try {
    data = JSON.parse(raw) as ChatCompletion;
  } catch {
    /* not JSON: reported below */
  }
  if (!res.ok) {
    const detail = data?.error?.message ?? (raw.slice(0, 200) || res.statusText);
    throw new Error(`${label} ${res.status}: ${detail}`);
  }
  const choice = data?.choices?.[0];
  if (!choice) throw new Error(`${label}: unexpected response (no choices)`);
  if (choice.message?.refusal) throw new Error(`${label} declined to answer`);
  const text = choice.message?.content?.trim();
  if (!text) throw new Error(`Empty AI response (finish_reason: ${choice.finish_reason ?? 'unknown'})`);
  return text;
}
