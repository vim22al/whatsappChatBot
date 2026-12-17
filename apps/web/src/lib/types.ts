// Shapes returned by the server API (apps/server/src/routes/*).

import type { AiProvider } from './ai-providers';

export type Role = 'superadmin' | 'client_admin' | 'agent';

export interface Me {
  user: { id: string; email: string; role: Role; clientId: string | null };
  client: { id: string; name: string; slug: string } | null;
  /** aiMissing: names of active clients (in this user's scope) without an AI key */
  app: { dryRun: boolean; aiMissing: string[] };
}

export interface ClientDto {
  id: string;
  name: string;
  slug: string;
  isActive: boolean;
  evolutionUrl: string;
  instanceName: string;
  hasApiKey: boolean;
  adminPhone: string | null;
  aiProvider: AiProvider;
  aiModel: string;
  aiBackupModel: string | null;
  aiBaseUrl: string | null;
  hasAiKey: boolean;
  isHealthcare: boolean;
  botEnabled: boolean;
  crmEnabled: boolean;
  crmUrl: string | null;
  hasCrmToken: boolean;
  crmLeadSourceId: number | null;
  crmLeadStatusId: number | null;
  crmAssignedStaffId: number | null;
  webhookUrl: string;
  createdAt: string;
  updatedAt: string;
}

/** What a client_admin / agent sees in GET /api/clients. */
export type ClientSummary = Pick<ClientDto, 'id' | 'name' | 'slug' | 'botEnabled' | 'isActive'> & Partial<ClientDto>;

export interface ClientInput {
  name: string;
  slug?: string;
  evolutionUrl: string;
  instanceName: string;
  apiKey?: string;
  adminPhone: string;
  aiProvider: AiProvider;
  aiModel: string;
  /** Empty = no backup model */
  aiBackupModel: string;
  /** Write-only: empty = keep the saved key */
  aiApiKey?: string;
  aiBaseUrl: string;
  isHealthcare: boolean;
  botEnabled: boolean;
  isActive: boolean;
  crmEnabled: boolean;
  crmUrl: string;
  /** Write-only: empty = keep the saved token */
  crmApiToken?: string;
  /** Perfex ids as typed; the server checks them */
  crmLeadSourceId: string;
  crmLeadStatusId: string;
  crmAssignedStaffId: string;
}

export interface MenuItem {
  key: string;
  title: string;
  reply: string;
}

export interface BotSettings {
  botEnabled: boolean;
  welcomeMenu: string;
  greetingKeywords: string[];
  handoffKeywords: string[];
  handoffReply: string;
  /** Empty: a call request is handed off at once, without asking for details */
  callbackAskReply: string;
  nonTextReply: string;
  fallbackReply: string;
  systemPrompt: string;
  knowledgeBase: string;
  menuItems: MenuItem[];
}

export interface BotDto {
  clientId: string;
  name: string;
  aiProvider: AiProvider;
  aiModel: string;
  hasAiKey: boolean;
  isHealthcare: boolean;
  settings: BotSettings;
}

export type TestChatKind = 'welcome' | 'menu_item' | 'handoff' | 'callback_ask' | 'ai' | 'ai_fallback';

export interface TestChatResult {
  reply: string;
  kind: TestChatKind;
  note?: string;
  error?: string;
  ms?: number;
}

export type ConnectionResult = { ok: true; state: string } | { ok: false; status: number | null; error: string };
export type AiModelTestResult =
  | { ok: true; model?: string; ms: number; reply: string }
  | { ok: false; model?: string; ms: number; error: string };
/** The main model's result, plus the backup model's when one is saved */
export type AiTestResult = AiModelTestResult & { backup?: AiModelTestResult };
export type SetWebhookResult = { ok: true } | { ok: false; status: number | null; error: string };
export type CrmTestResult = { ok: true; ms: number } | { ok: false; status: number | null; error: string };

// ---------- Inbox, contacts, stats (milestone 3) ----------

export type Direction = 'in' | 'out';
export type MessageSource = 'customer' | 'menu' | 'ai' | 'agent' | 'system';
export type MessageStatus = 'received' | 'pending' | 'sent' | 'failed';

export interface ContactDto {
  id: string;
  clientId: string;
  name: string | null;
  phone: string | null;
  jid: string;
  tags: string[];
  needsHuman: boolean;
  paused: boolean;
  botPausedUntil: string | null;
  firstSeenAt: string;
  lastSeenAt: string;
  lastMessageAt: string;
  /** Perfex lead of this customer, once saved in (or found in) the CRM */
  crmLeadId: number | null;
  /** Last time the app tried to save this customer in the CRM */
  crmLeadAt: string | null;
  /** Why that try failed; null after a success */
  crmError: string | null;
}

export interface MessageDto {
  id: string;
  direction: Direction;
  source: MessageSource;
  kind: string | null;
  messageType: string | null;
  text: string | null;
  status: MessageStatus;
  error: string | null;
  createdAt: string;
}

export type InboxFilter = 'all' | 'needs_human' | 'paused';

export interface ConversationDto extends ContactDto {
  lastMessage: Pick<MessageDto, 'direction' | 'source' | 'kind' | 'messageType' | 'text' | 'status' | 'createdAt'> | null;
}

export interface ConversationsPage {
  conversations: ConversationDto[];
  nextCursor: string | null;
  counts: { all: number; needsHuman: number; paused: number };
}

export interface MessagesPage {
  messages: MessageDto[];
  olderCursor: string | null;
}

export interface NoteDto {
  id: string;
  text: string;
  createdAt: string;
  author: string | null;
  canDelete: boolean;
}

export interface ContactDetail {
  contact: ContactDto;
  client: { id: string; name: string; isActive: boolean };
  /** null when the client does not use CRM leads */
  crm: CrmInfo | null;
  canReply: boolean;
  takeoverMinutes: number;
  notes: NoteDto[];
}

export interface CrmInfo {
  /** Settings complete, so "Save in CRM" works */
  ready: boolean;
  leadUrl: string | null;
}

export type CrmPushResult =
  | { ok: true; action: 'created' | 'existing'; leadId: number | null }
  | { ok: false; error: string };

export interface ContactsPage {
  contacts: (ContactDto & { messageCount: number })[];
  total: number;
  page: number;
  pageSize: number;
}

export interface StatsDto {
  days: number;
  timeZone: string;
  since: string;
  totals: {
    incoming: number;
    incomingNonText: number;
    menuReplies: number;
    aiReplies: number;
    aiFallbacks: number;
    handoffs: number;
    nonTextNotices: number;
    agentDashboard: number;
    agentPhone: number;
    failedSends: number;
    activeContacts: number;
    newContacts: number;
  };
  now: { needsHuman: number; paused: number };
  series: { day: string; incoming: number; bot: number; agent: number }[];
}
