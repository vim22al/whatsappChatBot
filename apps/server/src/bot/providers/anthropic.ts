import Anthropic from '@anthropic-ai/sdk';
import { AI_MAX_OUTPUT_TOKENS_THINKING, type ProviderCall } from '../ai.js';

/** Models that take output_config.effort (Opus 4.5 and the 4.6+ / 5.x families). */
function supportsEffort(model: string): boolean {
  return /^claude-(fable|mythos|opus|sonnet|haiku)-(5|4-[6-9])/.test(model) || /^claude-opus-4-5/.test(model);
}

/**
 * Claude via the official SDK. No temperature: current models reject sampling parameters.
 * Low effort keeps WhatsApp replies quick; thinking tokens count against max_tokens.
 */
export async function anthropicGenerate({ req, turns, signal, timeoutMs }: ProviderCall): Promise<string> {
  // No SDK retries: ProviderReplier retries busy / rate-limited providers once, the same way for all of them
  const client = new Anthropic({ apiKey: req.apiKey, timeout: timeoutMs, maxRetries: 0 });
  try {
    const res = await client.messages.create(
      {
        model: req.model,
        max_tokens: AI_MAX_OUTPUT_TOKENS_THINKING,
        system: req.systemPrompt,
        messages: turns.map((t) => ({ role: t.role === 'model' ? ('assistant' as const) : ('user' as const), content: t.text })),
        ...(supportsEffort(req.model) ? { output_config: { effort: 'low' as const } } : {}),
      },
      { signal },
    );
    if (res.stop_reason === 'refusal') {
      throw new Error(`Claude declined to answer${res.stop_details?.category ? ` (${res.stop_details.category})` : ''}`);
    }
    const text = res.content
      .map((block) => (block.type === 'text' ? block.text : ''))
      .join('')
      .trim();
    if (!text) throw new Error(`Empty AI response (stop_reason: ${res.stop_reason ?? 'unknown'})`);
    return text;
  } catch (err) {
    if (err instanceof Anthropic.AuthenticationError) throw new Error('Anthropic 401: the API key is not valid');
    if (err instanceof Anthropic.NotFoundError) throw new Error(`Anthropic 404: model "${req.model}" not found`);
    if (err instanceof Anthropic.RateLimitError) throw new Error('Anthropic 429: rate limit or credit limit reached');
    if (err instanceof Anthropic.APIError && err.status) {
      const detail = (err.error as { error?: { message?: string } } | undefined)?.error?.message ?? err.message;
      throw new Error(`Anthropic ${err.status}: ${detail}`);
    }
    throw err;
  }
}
