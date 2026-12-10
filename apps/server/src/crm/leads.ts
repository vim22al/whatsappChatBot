import type { Logger } from 'pino';
import { detailLines, type CallbackDetails } from '../bot/callback.js';
import type { BotStore } from '../bot/store.js';
import type { Client, Contact, Message } from '../db.js';
import type { EventBus } from '../events.js';
import type { SecretBox } from '../lib/crypto.js';
import { CrmError, normalizeCrmUrl, type CrmApi, type CrmConn, type NewLead } from './perfex.js';

/** The client fields the CRM push needs. A Prisma `Client` satisfies this. */
export type CrmClient = Pick<
  Client,
  'id' | 'slug' | 'name' | 'crmEnabled' | 'crmUrl' | 'crmApiTokenEnc' | 'crmLeadSourceId' | 'crmLeadStatusId' | 'crmAssignedStaffId'
>;

/** call_request: the customer asked for a call (handoff keyword). manual: "Save in CRM" in the inbox. */
export type CrmTrigger = 'call_request' | 'manual';

/** A call-back request: the details read from the customer's answer, and the answer itself. */
export interface CallbackInfo {
  details: CallbackDetails | null;
  /** The customer's messages after the call-back question (empty when they did not answer) */
  texts: string[];
}

export type PushResult =
  | { ok: true; action: 'created' | 'existing'; leadId: number | null }
  | { ok: false; error: string };

/** Tag on every lead the bot creates, so the sales team can filter them in Perfex. */
export const CRM_LEAD_TAG = 'WhatsApp Bot';
const HISTORY_MESSAGES = 12;
const LINE_CHARS = 300;
const DESCRIPTION_CHARS = 4000;
const NAME_CHARS = 150;
const COMPANY_CHARS = 150;

/** What is missing before leads can be sent, or null when the settings are complete (crmEnabled aside). */
export function crmMissing(c: CrmClient): string | null {
  if (!c.crmUrl) return 'Add the CRM URL first';
  if (!c.crmApiTokenEnc) return 'Add the CRM API token first';
  if (!c.crmLeadSourceId || !c.crmLeadStatusId || !c.crmAssignedStaffId) {
    return 'Add the lead source, lead status and assigned staff ids first';
  }
  return null;
}

export const crmReady = (c: CrmClient): boolean => c.crmEnabled && crmMissing(c) === null;

/** Opens the lead in the Perfex admin. */
export function crmLeadUrl(crmUrl: string, leadId: number): string {
  return `${normalizeCrmUrl(crmUrl)}/admin/leads/index/${leadId}`;
}

/**
 * Characters outside the Basic Multilingual Plane (most emoji) are dropped: Perfex installs whose
 * tables are utf8 rather than utf8mb4 refuse them, and the whole lead would fail.
 */
export function crmSafe(text: string): string {
  return text.replace(/[\u{10000}-\u{10FFFF}]/gu, '');
}

/** Emoji-free, on one line, cut to `max` characters. */
const oneLine = (text: string, max: number) => {
  const s = crmSafe(text).replace(/\s+/g, ' ').trim();
  return s.length > max ? `${s.slice(0, max - 1)}…` : s;
};

function chatLine(m: Message): string | null {
  const who = m.direction === 'in' ? 'Customer' : m.source === 'agent' ? 'Team' : 'Bot';
  if (m.direction === 'out' && m.status === 'failed') return null;
  const text = m.text ? oneLine(m.text, LINE_CHARS) : m.direction === 'in' ? `[${m.messageType ?? 'media'}]` : null;
  return text ? `${who}: ${text}` : null;
}

export function leadName(contact: Pick<Contact, 'name' | 'phone' | 'jid'>): string {
  const name = contact.name ? crmSafe(contact.name).trim() : '';
  const fallback = contact.phone ? `WhatsApp +${contact.phone}` : `WhatsApp ${contact.jid.split('@')[0]}`;
  return (name || fallback).slice(0, NAME_CHARS);
}

/** Lead description: why it was created, who, what they asked, and the recent chat (oldest first). */
export function leadDescription(opts: {
  clientName: string;
  trigger: CrmTrigger;
  byUser?: string;
  contact: Pick<Contact, 'name' | 'phone' | 'jid'>;
  history: Message[];
  callback?: CallbackInfo;
}): string {
  const { clientName, trigger, byUser, contact, history, callback } = opts;
  const head = callback
    ? `Call back request on WhatsApp (${clientName} bot).`
    : trigger === 'call_request'
      ? `Call request on WhatsApp (${clientName} bot).`
      : `Saved from the WhatsApp inbox (${clientName})${byUser ? ` by ${byUser}` : ''}.`;
  const who = [contact.name ? oneLine(contact.name, 100) : '', contact.phone ? `+${contact.phone}` : contact.jid]
    .filter(Boolean)
    .join(', ');
  const lines = [head];
  if (callback) {
    lines.push(...detailLines(callback.details).map((l) => oneLine(l, LINE_CHARS)));
    lines.push(
      callback.texts.length > 0
        ? `Customer's answer: "${oneLine(callback.texts.join(' / '), LINE_CHARS)}"`
        : 'The customer did not send their details.',
    );
    lines.push(`WhatsApp: ${who}`);
  } else {
    lines.push(`Customer: ${who}`);
    const lastAsk = [...history].reverse().find((m) => m.direction === 'in' && m.text);
    if (lastAsk?.text) lines.push(`Asked: "${oneLine(lastAsk.text, LINE_CHARS)}"`);
  }
  const chat = history.map(chatLine).filter((l): l is string => l !== null);
  if (chat.length > 0) lines.push('', 'Recent chat (oldest first):', ...chat);
  let text = crmSafe(lines.join('\n'));
  if (text.length > DESCRIPTION_CHARS) text = `${text.slice(0, DESCRIPTION_CHARS - 1)}…`;
  return text;
}

function readToken(secrets: SecretBox, enc: string): string {
  try {
    return secrets.decrypt(enc);
  } catch {
    throw new CrmError('The saved CRM token cannot be read (APP_ENCRYPTION_KEY changed?). Enter the token again.', null);
  }
}

export interface CrmLeadsDeps {
  crm: CrmApi;
  secrets: SecretBox;
  store: Pick<BotStore, 'recentMessages' | 'updateContact'>;
  log: Logger;
  events?: EventBus;
  now?: () => Date;
}

/**
 * Saves a customer as a lead in the client's Perfex CRM. One lead per phone number: when the CRM
 * already has a lead with the same number, it is linked instead of creating a duplicate. A call-back
 * request with details is the exception: each one becomes its own lead, so its details are never lost.
 */
export class CrmLeads {
  constructor(private readonly deps: CrmLeadsDeps) {}

  /** Never throws. The outcome (lead id or error) is stored on the contact. */
  async push(
    client: CrmClient,
    contact: Contact,
    opts: { trigger: CrmTrigger; byUser?: string; callback?: CallbackInfo },
  ): Promise<PushResult> {
    const missing = crmMissing(client);
    if (missing) return { ok: false, error: missing };
    const { crm, store, secrets } = this.deps;
    const log = this.deps.log.child({ client: client.slug, contactId: contact.id });
    const now = this.deps.now?.() ?? new Date();
    const digits = (contact.phone ?? '').replace(/\D/g, '');

    let result: PushResult;
    try {
      const conn: CrmConn = { baseUrl: client.crmUrl!, token: readToken(secrets, client.crmApiTokenEnc!) };
      const existing = digits && !opts.callback ? await crm.findLeadsByPhone(conn, digits) : [];
      if (existing.length > 0) {
        result = { ok: true, action: 'existing', leadId: Math.max(...existing.map((l) => l.id)) };
      } else if (!digits && !opts.callback && contact.crmLeadId) {
        // No phone number to search by (WhatsApp hid it), but this chat already has a lead
        result = { ok: true, action: 'existing', leadId: contact.crmLeadId };
      } else {
        const history = await store.recentMessages(contact.id, HISTORY_MESSAGES);
        const given = opts.callback?.details;
        const lead: NewLead = {
          name: given?.name ? oneLine(given.name, NAME_CHARS) || leadName(contact) : leadName(contact),
          company: given?.organization ? oneLine(given.organization, COMPANY_CHARS) : '',
          // A number the customer wrote is the one to call; the WhatsApp number stays in the description
          phonenumber: given?.phone ?? (digits ? `+${digits}` : ''),
          source: client.crmLeadSourceId!,
          status: client.crmLeadStatusId!,
          assigned: client.crmAssignedStaffId!,
          description: leadDescription({
            clientName: client.name,
            trigger: opts.trigger,
            byUser: opts.byUser,
            contact,
            history,
            callback: opts.callback,
          }),
          tags: CRM_LEAD_TAG,
        };
        let { id } = await crm.createLead(conn, lead);
        if (id === null && digits) {
          // Older module versions do not return the new id: look it up by phone
          const found = await crm.findLeadsByPhone(conn, digits).catch(() => []);
          id = found.length > 0 ? Math.max(...found.map((l) => l.id)) : null;
        }
        result = { ok: true, action: 'created', leadId: id };
      }
      await store.updateContact(contact.id, { crmLeadId: result.leadId ?? contact.crmLeadId, crmLeadAt: now, crmError: null });
      log.info({ trigger: opts.trigger, action: result.action, leadId: result.leadId }, 'customer saved in CRM');
    } catch (err) {
      const error = (err instanceof CrmError ? err.message : `CRM: ${(err as Error).message}`).slice(0, 300);
      result = { ok: false, error };
      log.error({ trigger: opts.trigger, err: error }, 'CRM lead push failed');
      await store.updateContact(contact.id, { crmLeadAt: now, crmError: error }).catch((e: Error) => {
        log.error({ err: e.message }, 'could not store the CRM error');
      });
    }
    this.deps.events?.emit({ type: 'contact', clientId: client.id, contactId: contact.id });
    return result;
  }
}
