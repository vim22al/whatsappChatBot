import { AI_PROVIDER_INFO, normalizeTurns, toWhatsAppFormat, type AiReplier, type AiRequest, type ProviderCall } from '../ai.js';
import { anthropicGenerate } from './anthropic.js';
import { geminiGenerate } from './gemini.js';
import { openAiCompatibleGenerate } from './openai-compatible.js';

/** Sends the request to the client's chosen provider, with one overall timeout. */
export class ProviderReplier implements AiReplier {
  constructor(private readonly timeoutMs: number) {}

  async generate(req: AiRequest): Promise<string> {
    const label = AI_PROVIDER_INFO[req.provider].label;
    if (!req.apiKey) throw new Error(`No API key saved for ${label}`);
    if (!req.model) throw new Error('No AI model set');
    const turns = normalizeTurns(req.history);
    if (turns.length === 0 || turns.at(-1)?.role !== 'user') throw new Error('No customer message to answer');

    const controller = new AbortController();
    let timer: NodeJS.Timeout | undefined;
    const timeout = new Promise<never>((_, reject) => {
      timer = setTimeout(() => {
        controller.abort();
        reject(new Error(`AI timeout after ${this.timeoutMs} ms`));
      }, this.timeoutMs);
    });
    const call: ProviderCall = { req, turns, signal: controller.signal, timeoutMs: this.timeoutMs };

    try {
      const text = await Promise.race([this.dispatch(call), timeout]);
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
