/**
 * Perfex CRM through its REST API module (Themesic, "Perfex CRM REST API"): the module answers at
 * <crm>/api/..., authenticates with an `authtoken` header, and the token is created in the CRM under
 * Setup > API > API Management with per-feature permissions.
 *
 * Only the two lead calls the bot needs: search by phone and create. Requests are form-encoded,
 * which every version of the module reads (older ones read only $_POST, newer ones also JSON).
 */

/** Connection settings of one client (from the DB, token decrypted). */
export interface CrmConn {
  baseUrl: string;
  token: string;
}

export interface NewLead {
  name: string;
  /** "+919876543210", or empty when WhatsApp did not give a number */
  phonenumber: string;
  source: number;
  status: number;
  assigned: number;
  /** Perfex "Company" field: the customer's hospital / clinic / company; empty when unknown */
  company: string;
  description: string;
  /** Comma-separated Perfex tags */
  tags: string;
}

export interface FoundLead {
  id: number;
  name: string;
  phonenumber: string;
}

export interface CrmApi {
  /** Leads whose phone number has the same last 10 digits. An empty list when there is none. */
  findLeadsByPhone(conn: CrmConn, phoneDigits: string): Promise<FoundLead[]>;
  /** Creates the lead. `id` is null when the module's answer does not include it (older versions). */
  createLead(conn: CrmConn, lead: NewLead): Promise<{ id: number | null }>;
  /** A harmless search, to check the URL, the token and its Leads permission. */
  testConnection(conn: CrmConn): Promise<void>;
}

export class CrmError extends Error {
  constructor(
    message: string,
    readonly status: number | null,
  ) {
    super(message);
    this.name = 'CrmError';
  }
}

const REQUEST_TIMEOUT_MS = 15_000;
/** Phone numbers are matched on their last 10 digits: the CRM may hold "+91 98765 43210", "09876543210"... */
const PHONE_MATCH_DIGITS = 10;

/**
 * "https://ai.lyicrm.com/admin/" -> "https://ai.lyicrm.com". Admins often paste the admin URL or the
 * API URL; the module lives at /api under the CRM's base URL.
 */
export function normalizeCrmUrl(url: string): string {
  return url
    .trim()
    .replace(/\/+$/, '')
    .replace(/\/(admin|api)(\/.*)?$/i, '')
    .replace(/\/+$/, '');
}

export function phoneTail(digits: string): string {
  return digits.replace(/\D/g, '').slice(-PHONE_MATCH_DIGITS);
}

function parseJson(raw: string): unknown {
  try {
    return raw ? JSON.parse(raw) : null;
  } catch {
    return undefined;
  }
}

type Body = Record<string, unknown> | unknown[] | null;

/** The module answers errors as { status: false, message } or, for validation, { status: false, error: {...} }. */
function errorText(body: Body): string | null {
  if (!body || Array.isArray(body)) return null;
  const { message, error } = body as { message?: unknown; error?: unknown };
  if (typeof message === 'string' && message) return message;
  if (typeof error === 'string' && error) return error;
  if (error && typeof error === 'object') {
    const parts = Object.values(error as Record<string, unknown>).filter((v): v is string => typeof v === 'string');
    if (parts.length > 0) return parts.join(' ');
  }
  return null;
}

function hintFor(status: number, text: string | null): string {
  const t = (text ?? '').toLowerCase();
  if (t.includes('token')) return `${text}: check the API token (Perfex: Setup > API > API Management)`;
  if (status === 401 || status === 403) {
    return `Not allowed (HTTP ${status}): give the API token the Leads permissions "get" and "create"${text ? ` (${text})` : ''}`;
  }
  if (text) return `${text} (HTTP ${status})`;
  return `HTTP ${status}`;
}

/** A search with no match answers 404 { status: false, message: "No data were found" }. */
const isNoDataAnswer = (body: Body) =>
  body !== null && !Array.isArray(body) && (body as { status?: unknown }).status === false && /no data/i.test(errorText(body) ?? '');

const isFailure = (ok: boolean, body: Body) =>
  !ok || (body !== null && !Array.isArray(body) && (body as { status?: unknown }).status === false);

function leadsOf(body: Body): Record<string, unknown>[] {
  if (Array.isArray(body)) return body as Record<string, unknown>[];
  if (body && Array.isArray((body as { data?: unknown }).data)) return (body as { data: Record<string, unknown>[] }).data;
  // A single lead object (some versions answer one match without the array)
  if (body && (body as { id?: unknown }).id !== undefined) return [body as Record<string, unknown>];
  return [];
}

const toId = (v: unknown): number | null => {
  const n = typeof v === 'number' ? v : typeof v === 'string' ? Number.parseInt(v, 10) : Number.NaN;
  return Number.isInteger(n) && n > 0 ? n : null;
};

export class PerfexClient implements CrmApi {
  /** Never retried: a retried create could make the same lead twice. */
  private async request(
    conn: CrmConn,
    method: 'GET' | 'POST',
    path: string,
    form?: Record<string, string>,
  ): Promise<{ status: number; ok: boolean; body: Body }> {
    const url = `${normalizeCrmUrl(conn.baseUrl)}/api${path}`;
    let res: Response;
    try {
      res = await fetch(url, {
        method,
        headers: { authtoken: conn.token, accept: 'application/json' },
        body: form ? new URLSearchParams(form) : undefined,
        signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
      });
    } catch (err) {
      throw new CrmError(`Cannot reach the CRM: ${(err as Error).message}`, null);
    }
    const raw = await res.text();
    const body = parseJson(raw);
    if (body === undefined) {
      // HTML: a wrong URL, a login page, or the API module is not installed / not active
      throw new CrmError(
        `The CRM did not answer like the Perfex REST API (HTTP ${res.status}). Check the CRM URL and that the API module is active.`,
        res.status,
      );
    }
    return { status: res.status, ok: res.ok, body: body as Body };
  }

  private fail(status: number, body: Body): never {
    throw new CrmError(hintFor(status, errorText(body)), status);
  }

  async findLeadsByPhone(conn: CrmConn, phoneDigits: string): Promise<FoundLead[]> {
    const tail = phoneTail(phoneDigits);
    if (tail.length < PHONE_MATCH_DIGITS) return [];
    const res = await this.request(conn, 'GET', `/leads/search/${encodeURIComponent(tail)}`);
    if (isNoDataAnswer(res.body)) return [];
    if (isFailure(res.ok, res.body)) this.fail(res.status, res.body);
    return leadsOf(res.body)
      .map((l) => ({ id: toId(l.id), name: String(l.name ?? ''), phonenumber: String(l.phonenumber ?? '') }))
      .filter((l): l is FoundLead => l.id !== null && phoneTail(l.phonenumber) === tail);
  }

  async createLead(conn: CrmConn, lead: NewLead): Promise<{ id: number | null }> {
    const res = await this.request(conn, 'POST', '/leads', {
      name: lead.name,
      phonenumber: lead.phonenumber,
      source: String(lead.source),
      status: String(lead.status),
      assigned: String(lead.assigned),
      description: lead.description,
      tags: lead.tags,
      ...(lead.company ? { company: lead.company } : {}),
    });
    const body = (res.body ?? {}) as Record<string, unknown>;
    if (isFailure(res.ok, res.body)) this.fail(res.status, res.body);
    const data = body.data as Record<string, unknown> | undefined;
    return { id: toId(body.record_id) ?? toId(body.id) ?? toId(body.lead_id) ?? toId(data?.id) };
  }

  async testConnection(conn: CrmConn): Promise<void> {
    const res = await this.request(conn, 'GET', `/leads/search/${encodeURIComponent('avp-connection-test')}`);
    if (isNoDataAnswer(res.body)) return;
    if (isFailure(res.ok, res.body)) this.fail(res.status, res.body);
  }
}
