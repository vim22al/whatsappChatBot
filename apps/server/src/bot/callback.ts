import type { Logger } from 'pino';
import type { SecretBox } from '../lib/crypto.js';
import type { AiReplier } from './ai.js';
import { aiRequestFor, type AiSettings } from './ai-reply.js';

/**
 * Call-back requests. When the client set a call-back question, a call request makes the bot ask
 * for the customer's details first; their next message is read here into fields the CRM lead uses.
 * A call request that already holds the details (name, hospital, problem…) is saved at once.
 */

/** What the customer told us; null for each detail they did not give. */
export interface CallbackDetails {
  name: string | null;
  /** Hospital, clinic or company */
  organization: string | null;
  /** A number they wrote for the call: digits, with "+" when they gave one */
  phone: string | null;
  problem: string | null;
}

/** How long the bot waits for the details before it saves the request without them. */
export const CALLBACK_WAIT_MS = 30 * 60_000;

const NAME_CHARS = 100;
const ORGANIZATION_CHARS = 150;
const PROBLEM_CHARS = 500;
const INPUT_CHARS = 2000;

export const CALLBACK_EXTRACT_PROMPT = [
  'A customer on WhatsApp wants the team to call them. Read their message(s) for their name, their hospital / clinic / company, a phone number and their problem.',
  'Answer with one JSON object only, no other text:',
  '{"name": string | null, "organization": string | null, "phone": string | null, "problem": string | null}',
  '- name: the person\'s name.',
  '- organization: the hospital, clinic or company name.',
  '- phone: a phone number they wrote, digits only (keep the + and country code if they wrote them).',
  '- problem: what they need help with, in their own words and language, at most 300 characters. A request for a call alone is not a problem: use null.',
  '- Use null for anything they did not say. Never guess or invent.',
].join('\n');

function clean(value: unknown, max: number): string | null {
  if (typeof value !== 'string') return null;
  const s = value.replace(/\s+/g, ' ').trim();
  if (!s || /^(null|none|n\/a|-)$/i.test(s)) return null;
  return s.length > max ? `${s.slice(0, max - 1)}…` : s;
}

/** 7 to 15 digits, "+" kept when it leads; anything else is not a phone number. */
function cleanPhone(value: unknown): string | null {
  if (typeof value !== 'string' && typeof value !== 'number') return null;
  const s = String(value).trim();
  const digits = s.replace(/\D/g, '');
  if (digits.length < 7 || digits.length > 15) return null;
  return s.startsWith('+') ? `+${digits}` : digits;
}

/** The model's answer, with or without code fences or text around the JSON. Null when there is no usable object. */
export function parseCallbackDetails(raw: string): CallbackDetails | null {
  const start = raw.indexOf('{');
  const end = raw.lastIndexOf('}');
  if (start === -1 || end <= start) return null;
  let obj: unknown;
  try {
    obj = JSON.parse(raw.slice(start, end + 1));
  } catch {
    return null;
  }
  if (!obj || typeof obj !== 'object' || Array.isArray(obj)) return null;
  const o = obj as Record<string, unknown>;
  return {
    name: clean(o.name, NAME_CHARS),
    organization: clean(o.organization ?? o.hospital ?? o.company, ORGANIZATION_CHARS),
    phone: cleanPhone(o.phone ?? o.number ?? o.mobile),
    problem: clean(o.problem, PROBLEM_CHARS),
  };
}

/** Too short to hold details ("call me", "call back please"): no need to ask the AI. */
export function mayHoldDetails(text: string | null): text is string {
  return (text ?? '').trim().split(/\s+/).filter(Boolean).length >= 4;
}

/**
 * Enough to save the request without asking: two of name, hospital / company and problem
 * ("Vimal, Demo Hospital, registration karna hai"). A phone number alone does not count.
 */
export function hasEnoughDetails(details: CallbackDetails | null): details is CallbackDetails {
  if (!details) return false;
  return [details.name, details.organization, details.problem].filter(Boolean).length >= 2;
}

/**
 * Reads the details from the customer's message(s) with the client's own AI. Null when there is
 * nothing to read or the AI fails: the raw messages still go into the lead, so nothing is lost.
 */
export async function extractCallbackDetails(
  ai: AiReplier,
  secrets: SecretBox,
  client: AiSettings,
  texts: readonly string[],
  log: Logger,
): Promise<CallbackDetails | null> {
  const input = texts.join('\n').trim().slice(0, INPUT_CHARS);
  if (!input) return null;
  try {
    const req = aiRequestFor(client, secrets, { systemPrompt: CALLBACK_EXTRACT_PROMPT, history: [{ role: 'user', text: input }] });
    const details = parseCallbackDetails(await ai.generate(req));
    if (!details) log.warn('call-back details: the AI answer had no JSON object');
    return details;
  } catch (err) {
    log.error({ err: (err as Error).message }, 'call-back details: AI error');
    return null;
  }
}

/** "Name: …" lines for the admin alert and the CRM lead (only the details that were given). */
export function detailLines(details: CallbackDetails | null): string[] {
  if (!details) return [];
  return [
    details.name ? `Name: ${details.name}` : null,
    details.organization ? `Hospital / company: ${details.organization}` : null,
    details.phone ? `Phone: ${details.phone}` : null,
    details.problem ? `Problem: ${details.problem}` : null,
  ].filter((l): l is string => l !== null);
}
