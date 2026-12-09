import { AI_PROVIDER_INFO, normalizeTurns, toWhatsAppFormat, type AiReplier, type AiRequest, type ProviderCall } from '../ai.js';
import { anthropicGenerate } from './anthropic.js';
import { geminiGenerate } from './gemini.js';
import { openAiCompatibleGenerate } from './openai-compatible.js';

/** Statuses that usually pass within seconds: rate limit, overloaded, server busy, gateway errors. */
const TRANSIENT_STATUS = new Set([408, 429, 500, 502, 503, 504, 529]);

/**
 * A provider error worth one more try: the SDK's HTTP status (Gemini), our "<Provider> 503: …"
 * messages (OpenAI-compatible, Anthropic), Google's JSON error body, or a dropped connection.
 * Bad keys, unknown models, refusals and empty answers are not retried.
 */
export function isTransientAiError(err: unknown): boolean {
  const e = err as { status?: unknown; message?: unknown } | null;
  if (typeof e?.status === 'number') return TRANSIENT_STATUS.has(e.status);
  const msg = typeof e?.message === 'string' ? e.message : '';
  const code = /^[\w ().-]+? (\d{3}):/.exec(msg)?.[1] ?? /"code"\s*:\s*(\d{3})/.exec(msg)?.[1];
  if (code) return TRANSIENT_STATUS.has(Number(code));
  return /UNAVAILABLE|RESOURCE_EXHAUSTED|overloaded|high demand|fetch failed|Connection error|ECONNRESET|ETIMEDOUT|socket hang up/i.test(msg);
}

export interface RetryOptions {
  /** Pause before the second try */
  retryDelayMs?: number;
  /** No second try when less than this would be left of the overall timeout after the pause */
  minAttemptMs?: number;
}

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

/**
 * Sends the request to the client's chosen provider, with one overall timeout. A busy or rate-limited
 * provider (e.g. Gemini 503 "high demand") is tried once more after a short pause, inside the same
 * timeout, so the customer gets an answer instead of the fallback reply.
 */
export class ProviderReplier implements AiReplier {
  private readonly retryDelayMs: number;
  private readonly minAttemptMs: number;

  constructor(
    private readonly timeoutMs: number,
    retry: RetryOptions = {},
  ) {
    this.retryDelayMs = retry.retryDelayMs ?? 1_500;
    this.minAttemptMs = retry.minAttemptMs ?? 5_000;
  }

  async generate(req: AiRequest): Promise<string> {
    const label = AI_PROVIDER_INFO[req.provider].label;
    if (!req.apiKey) throw new Error(`No API key saved for ${label}`);
    if (!req.model) throw new Error('No AI model set');
    const turns = normalizeTurns(req.history);
    if (turns.length === 0 || turns.at(-1)?.role !== 'user') throw new Error('No customer message to answer');

    const controller = new AbortController();
    const deadline = Date.now() + this.timeoutMs;
    let timer: NodeJS.Timeout | undefined;
    const timeout = new Promise<never>((_, reject) => {
      timer = setTimeout(() => {
        controller.abort();
        reject(new Error(`AI timeout after ${this.timeoutMs} ms`));
      }, this.timeoutMs);
    });
    const call: ProviderCall = { req, turns, signal: controller.signal, timeoutMs: this.timeoutMs };

    const attempt = async (): Promise<string> => {
      try {
        return await this.dispatch(call);
      } catch (err) {
        const left = deadline - Date.now() - this.retryDelayMs;
        if (controller.signal.aborted || !isTransientAiError(err) || left < this.minAttemptMs) throw err;
        await sleep(this.retryDelayMs);
        if (controller.signal.aborted) throw err;
        try {
          return await this.dispatch({ ...call, timeoutMs: Math.max(1, deadline - Date.now()) });
        } catch (again) {
          throw new Error(`${(again as Error).message} (tried twice)`);
        }
      }
    };

    try {
      const text = await Promise.race([attempt(), timeout]);
      if (!text.trim()) throw new Error('Empty AI response');
      return toWhatsAppFormat(text);
    } finally {
      clearTimeout(timer);
    }
  }

  private dispatch(call: ProviderCall): Promise<string> {
    switch (call.req.provider) {
      case 'gemini':
        return geminiGenerate(call);
      case 'anthropic':
        return anthropicGenerate(call);
      case 'openai':
      case 'xai':
      case 'custom':
        return openAiCompatibleGenerate(call);
    }
  }
}
