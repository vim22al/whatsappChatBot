import type { Logger } from 'pino';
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
  /** Pause before trying the same model again (no pause before a backup model) */
  retryDelayMs?: number;
  /** No second try when less than this would be left of the overall timeout after the pause */
  minAttemptMs?: number;
  /** Notes each switch to the backup model */
  log?: Pick<Logger, 'warn'>;
}

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

/**
 * Sends the request to the client's chosen provider, with one overall timeout. When the model is
 * busy or rate-limited (e.g. Gemini 503 "high demand"), the second try goes to the client's backup
 * model at once, or to the same model after a short pause when there is no backup. Both tries fit
 * inside the same timeout, so the customer gets an answer instead of the fallback reply.
 */
export class ProviderReplier implements AiReplier {
  private readonly retryDelayMs: number;
  private readonly minAttemptMs: number;
  private readonly log: Pick<Logger, 'warn'> | undefined;

  constructor(
    private readonly timeoutMs: number,
    retry: RetryOptions = {},
  ) {
    this.retryDelayMs = retry.retryDelayMs ?? 1_500;
    this.minAttemptMs = retry.minAttemptMs ?? 5_000;
    this.log = retry.log;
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
    const backupName = req.backupModel?.trim() ?? '';
    const backup = backupName && backupName !== req.model ? backupName : null;

    const attempt = async (): Promise<string> => {
      try {
        return await this.dispatch(call);
      } catch (err) {
        // Another model has its own capacity, so it needs no pause
        const pause = backup ? 0 : this.retryDelayMs;
        const left = deadline - Date.now() - pause;
        if (controller.signal.aborted || !isTransientAiError(err) || left < this.minAttemptMs) throw err;
        if (pause) await sleep(pause);
        if (controller.signal.aborted) throw err;
        const first = (err as Error).message;
        if (backup) {
          this.log?.warn(
            { provider: req.provider, model: req.model, backupModel: backup, err: first.slice(0, 300) },
            'AI model busy, trying the backup model',
          );
        }
        try {
          return await this.dispatch({
            ...call,
            req: backup ? { ...req, model: backup } : req,
            timeoutMs: Math.max(1, deadline - Date.now()),
          });
        } catch (again) {
          const second = (again as Error).message;
          throw new Error(backup ? `Main model ${req.model}: ${first} Backup model ${backup}: ${second}` : `${second} (tried twice)`);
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
