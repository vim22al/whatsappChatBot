import type { Logger } from 'pino';
import type { SecretBox } from '../lib/crypto.js';
import type { AiReplier, ChatTurn } from './ai.js';
import { generateAiReply, type AiSettings } from './ai-reply.js';
import { detailLines, extractCallbackDetails, hasEnoughDetails, mayHoldDetails, type CallbackDetails } from './callback.js';
import { DEFAULT_HANDOFF_REPLY } from './defaults.js';
import { callRequestDecision, decideReply } from './engine.js';
import { hasCallbackMarker } from './prompt.js';

export interface TestChatInput {
  settings: {
    welcomeMenu: string;
    greetingKeywords: string[];
    handoffKeywords: string[];
    handoffReply: string;
    callbackAskReply?: string;
    nonTextReply: string;
    fallbackReply: string;
    systemPrompt: string;
    knowledgeBase: string;
    menuItems: { key: string; title: string; reply: string }[];
  };
  history: { role: 'customer' | 'bot'; text: string }[];
  text: string;
  customerName?: string;
}

export interface TestChatClient extends AiSettings {
  name: string;
  isHealthcare: boolean;
  adminPhone: string | null;
}

export interface TestChatResult {
  reply: string;
  kind: 'welcome' | 'menu_item' | 'handoff' | 'callback_ask' | 'ai' | 'ai_fallback';
  note?: string;
  error?: string;
  ms?: number;
}

/**
 * Runs the same reply logic as WhatsApp (reply order, menu, handoff, AI) on draft settings,
 * without sending anything and without touching the database.
 */
export async function runTestChat(
  deps: { ai: AiReplier; secrets: SecretBox; log: Logger; aiHistoryLimit: number },
  client: TestChatClient,
  input: TestChatInput,
): Promise<TestChatResult> {
  const settings = {
    ...input.settings,
    callbackAskReply: input.settings.callbackAskReply ?? '',
    botEnabled: true,
    menuItems: input.settings.menuItems.map((m, i) => ({ ...m, sortOrder: i + 1 })),
  };
  // No stored contact here: the bot is waiting for call-back details when its last message was the question
  const ask = settings.callbackAskReply.trim();
  const lastBot = input.history.findLast((h) => h.role === 'bot');
  const waiting = ask !== '' && lastBot?.text.trim() === ask;
  const decision = decideReply({
    text: input.text,
    settings,
    contact: { botPausedUntil: null, awaitingText: false, callbackAskedAt: waiting ? new Date() : null },
    now: new Date(),
  });
  const after = `On WhatsApp this also pauses the bot for this customer and marks the chat "Needs human"${
    client.adminPhone ? `, and alerts +${client.adminPhone}` : ''
  }`;

  const saved = (details: CallbackDetails | null, started: number, by = ''): TestChatResult => {
    const lines = detailLines(details);
    return {
      reply: settings.handoffReply || DEFAULT_HANDOFF_REPLY,
      kind: 'handoff',
      ms: Date.now() - started,
      note: `${by}${lines.length > 0 ? `Call-back request: ${lines.join(' · ')}.` : 'No details could be read: the message itself is saved.'} ${after}, and saves the request as a CRM lead (when CRM leads are on).`,
    };
  };

  // Same as WhatsApp: a call request that already holds the details is saved without asking for them
  const callRequest = async (d: { type: 'callback_ask' | 'handoff'; text: string }, by = ''): Promise<TestChatResult> => {
    if (d.type === 'handoff') return { reply: d.text, kind: 'handoff', note: `${by}${after}.` };
    if (mayHoldDetails(input.text)) {
      const started = Date.now();
      const details = await extractCallbackDetails(deps.ai, deps.secrets, client, [input.text], deps.log);
      if (hasEnoughDetails(details)) return saved(details, started, `${by}The message already had the details. `);
    }
    return {
      reply: d.text,
      kind: 'callback_ask',
      note: `${by}The bot now waits for one message with the details. If none comes in 30 minutes, the request is saved without them.`,
    };
  };

  switch (decision.type) {
    case 'reply':
      return { reply: decision.text, kind: decision.kind === 'non_text' ? 'ai_fallback' : decision.kind };
    case 'handoff':
    case 'callback_ask':
      return callRequest(decision);
    case 'callback_details': {
      const started = Date.now();
      return saved(await extractCallbackDetails(deps.ai, deps.secrets, client, [input.text], deps.log), started);
    }
    case 'ignore':
      return { reply: '', kind: 'ai_fallback', note: `No reply (${decision.reason})` };
    case 'ai': {
      const turns: ChatTurn[] = [
        ...input.history.map((h): ChatTurn => ({ role: h.role === 'customer' ? 'user' : 'model', text: h.text })),
        { role: 'user' as const, text: input.text },
      ].slice(-deps.aiHistoryLimit);
      const res = await generateAiReply(
        deps.ai,
        deps.secrets,
        {
          name: client.name,
          isHealthcare: client.isHealthcare,
          aiProvider: client.aiProvider,
          aiModel: client.aiModel,
          aiBackupModel: client.aiBackupModel,
          aiApiKeyEnc: client.aiApiKeyEnc,
          aiBaseUrl: client.aiBaseUrl,
          systemPrompt: settings.systemPrompt,
          knowledgeBase: settings.knowledgeBase,
          fallbackReply: settings.fallbackReply,
        },
        input.customerName ?? 'Test user',
        turns,
        deps.log,
      );
      if (res.kind === 'ai' && hasCallbackMarker(res.text)) {
        const out = await callRequest(callRequestDecision(settings), 'The AI recognised a call request. ');
        return { ...out, ms: res.ms + (out.ms ?? 0) };
      }
      return { reply: res.text, kind: res.kind, ms: res.ms, ...(res.error ? { error: res.error } : {}) };
    }
  }
}
