import type { Logger } from 'pino';
import type { SecretBox } from '../lib/crypto.js';
import type { AiReplier, ChatTurn } from './ai.js';
import { generateAiReply, type AiSettings } from './ai-reply.js';
import { decideReply } from './engine.js';

export interface TestChatInput {
  settings: {
    welcomeMenu: string;
    greetingKeywords: string[];
    handoffKeywords: string[];
    handoffReply: string;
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
  kind: 'welcome' | 'menu_item' | 'handoff' | 'ai' | 'ai_fallback';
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
    botEnabled: true,
    menuItems: input.settings.menuItems.map((m, i) => ({ ...m, sortOrder: i + 1 })),
  };
  const decision = decideReply({
    text: input.text,
    settings,
    contact: { botPausedUntil: null, awaitingText: false },
    now: new Date(),
  });

  switch (decision.type) {
    case 'reply':
      return { reply: decision.text, kind: decision.kind === 'non_text' ? 'ai_fallback' : decision.kind };
    case 'handoff':
      return {
        reply: decision.text,
        kind: 'handoff',
        note: `On WhatsApp this also pauses the bot for this customer and marks the chat "Needs human"${
          client.adminPhone ? `, and alerts +${client.adminPhone}` : ''
        }.`,
      };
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
      return { reply: res.text, kind: res.kind, ms: res.ms, ...(res.error ? { error: res.error } : {}) };
    }
  }
}
