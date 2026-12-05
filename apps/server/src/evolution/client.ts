import { randomUUID } from 'node:crypto';
import type { Logger } from 'pino';
import { preview } from '../logger.js';

/** Connection settings of one client (always from the DB, never from the webhook payload). */
export interface EvolutionConn {
  baseUrl: string;
  instance: string;
  apiKey: string;
}

export interface EvolutionApi {
  sendPresence(conn: EvolutionConn, jid: string, delayMs: number): Promise<void>;
  sendText(conn: EvolutionConn, jid: string, text: string): Promise<{ messageId: string | null }>;
  connectionState(conn: EvolutionConn): Promise<{ state: string; raw: unknown }>;
  setWebhook(conn: EvolutionConn, webhookUrl: string): Promise<unknown>;
}

export class EvolutionError extends Error {
  constructor(
    message: string,
    readonly status: number | null,
    readonly retryable: boolean,
  ) {
    super(message);
    this.name = 'EvolutionError';
  }
}

const REQUEST_TIMEOUT_MS = 15_000;
const RETRY_DELAYS_MS = [1000, 2000, 4000];

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

/** Never throws: a 2xx with an odd body must not be retried (it would send the message twice). */
function parseJson(raw: string): unknown {
  try {
    return raw ? JSON.parse(raw) : {};
  } catch {
    return {};
  }
}

export function normalizeBaseUrl(url: string): string {
  return url.trim().replace(/\/+$/, '');
}

function hintFor(status: number, body: string): string {
  if (status === 401) return 'Unauthorized: wrong Evolution API key for this instance';
  if (status === 404 && body.includes('/manager')) return 'Not found: the Evolution URL must not end with /manager';
  if (status === 404) return 'Not found: check the instance name and Evolution URL';
  return `HTTP ${status}`;
}

export class EvolutionClient implements EvolutionApi {
  constructor(
    private readonly log: Logger,
    private readonly retryDelays: readonly number[] = RETRY_DELAYS_MS,
  ) {}

  /**
   * Retries 3x with backoff on 5xx and network errors. 4xx errors are not retried.
   */
  private async request<T>(
    conn: EvolutionConn,
    method: 'GET' | 'POST',
    path: string,
    body?: unknown,
    opts: { retry?: boolean; timeoutMs?: number } = {},
  ): Promise<T> {
    const url = `${normalizeBaseUrl(conn.baseUrl)}${path}`;
    const attempts = opts.retry === false ? 1 : this.retryDelays.length + 1;
    let lastError: EvolutionError | undefined;

    for (let attempt = 0; attempt < attempts; attempt++) {
      try {
        const res = await fetch(url, {
          method,
          headers: { apikey: conn.apiKey, 'content-type': 'application/json', accept: 'application/json' },
          body: body === undefined ? undefined : JSON.stringify(body),
          signal: AbortSignal.timeout(opts.timeoutMs ?? REQUEST_TIMEOUT_MS),
        });
        const raw = await res.text();
        if (res.ok) return parseJson(raw) as T;
        const err = new EvolutionError(`${hintFor(res.status, raw)} (${raw.slice(0, 200)})`, res.status, res.status >= 500);
        if (!err.retryable) throw err;
        lastError = err;
      } catch (e) {
        if (e instanceof EvolutionError && !e.retryable) throw e;
        lastError =
          e instanceof EvolutionError
            ? e
            : new EvolutionError(`Network error: ${(e as Error).message}`, null, true);
      }
      const delay = this.retryDelays[attempt];
      if (attempt < attempts - 1 && delay !== undefined) {
        this.log.warn({ path: path.split('/').slice(0, 3).join('/'), attempt: attempt + 1, err: lastError.message }, 'Evolution request failed, retrying');
        await sleep(delay);
      }
    }
    throw lastError ?? new EvolutionError('Unknown Evolution error', null, false);
  }

  private inst(conn: EvolutionConn): string {
    return encodeURIComponent(conn.instance);
  }

  async sendPresence(conn: EvolutionConn, jid: string, delayMs: number): Promise<void> {
    // Evolution holds the request open for `delay` ms while "typing..." is shown.
    await this.request(conn, 'POST', `/chat/sendPresence/${this.inst(conn)}`, { number: jid, presence: 'composing', delay: delayMs }, {
      retry: false,
      timeoutMs: delayMs + 10_000,
    });
  }

  async sendText(conn: EvolutionConn, jid: string, text: string): Promise<{ messageId: string | null }> {
    const res = await this.request<{ key?: { id?: string } }>(conn, 'POST', `/message/sendText/${this.inst(conn)}`, { number: jid, text });
    return { messageId: res?.key?.id ?? null };
  }

  async connectionState(conn: EvolutionConn): Promise<{ state: string; raw: unknown }> {
    const res = await this.request<{ instance?: { state?: string }; state?: string }>(
      conn,
      'GET',
      `/instance/connectionState/${this.inst(conn)}`,
      undefined,
      { retry: false },
    );
    return { state: res?.instance?.state ?? res?.state ?? 'unknown', raw: res };
  }

  async setWebhook(conn: EvolutionConn, webhookUrl: string): Promise<unknown> {
    return this.request(conn, 'POST', `/webhook/set/${this.inst(conn)}`, {
      webhook: { enabled: true, url: webhookUrl, byEvents: false, base64: false, events: ['MESSAGES_UPSERT'] },
    }, { retry: false });
  }
}

/**
 * EVOLUTION_DRY_RUN=true: log instead of sending (local testing, never touches WhatsApp).
 * The read-only connection test still goes to the real Evolution when `real` is given;
 * changing a webhook is refused.
 */
export class DryRunEvolutionClient implements EvolutionApi {
  constructor(
    private readonly log: Logger,
    private readonly real?: EvolutionApi,
  ) {}

  async sendPresence(conn: EvolutionConn, jid: string, delayMs: number): Promise<void> {
    this.log.debug({ instance: conn.instance, jid, delayMs }, '[dry-run] typing');
    await sleep(delayMs); // same timing as the real endpoint
  }

  async sendText(conn: EvolutionConn, jid: string, text: string): Promise<{ messageId: string | null }> {
    this.log.info({ instance: conn.instance, jid, chars: text.length }, '[dry-run] sendText (not sent)');
    this.log.debug({ text: preview(text, 200) }, '[dry-run] text');
    return { messageId: `DRYRUN-${randomUUID()}` };
  }

  async connectionState(conn: EvolutionConn): Promise<{ state: string; raw: unknown }> {
    if (this.real) return this.real.connectionState(conn);
    return { state: 'dry-run', raw: {} };
  }

  async setWebhook(): Promise<unknown> {
    throw new EvolutionError('EVOLUTION_DRY_RUN is on: webhook not changed', null, false);
  }
}
