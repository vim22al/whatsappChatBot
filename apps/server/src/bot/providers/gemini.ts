import { GoogleGenAI, ThinkingLevel, type ThinkingConfig } from '@google/genai';
import { AI_MAX_OUTPUT_TOKENS, AI_MAX_OUTPUT_TOKENS_THINKING, AI_TEMPERATURE, type ProviderCall } from '../ai.js';

/**
 * Short WhatsApp answers do not need deep thinking: 2.5 Flash can switch it off,
 * Gemini 3 and later take a thinking level instead.
 */
function thinkingFor(model: string): { config?: ThinkingConfig; maxTokens: number } {
  if (/gemini-2\.5-flash/.test(model)) return { config: { thinkingBudget: 0 }, maxTokens: AI_MAX_OUTPUT_TOKENS };
  if (/gemini-([3-9]|\d{2,})/.test(model)) return { config: { thinkingLevel: ThinkingLevel.LOW }, maxTokens: AI_MAX_OUTPUT_TOKENS_THINKING };
  return { maxTokens: AI_MAX_OUTPUT_TOKENS_THINKING };
}

export async function geminiGenerate({ req, turns, signal, timeoutMs }: ProviderCall): Promise<string> {
  const client = new GoogleGenAI({ apiKey: req.apiKey });
  const thinking = thinkingFor(req.model);
  const res = await client.models.generateContent({
    model: req.model,
    contents: turns.map((t) => ({ role: t.role, parts: [{ text: t.text }] })),
    config: {
      systemInstruction: req.systemPrompt,
      temperature: AI_TEMPERATURE,
      maxOutputTokens: thinking.maxTokens,
      abortSignal: signal,
      httpOptions: { timeout: timeoutMs },
      ...(thinking.config ? { thinkingConfig: thinking.config } : {}),
    },
  });
  const text = res.text?.trim();
  if (!text) {
    const reason = res.candidates?.[0]?.finishReason ?? res.promptFeedback?.blockReason ?? 'unknown';
    throw new Error(`Empty AI response (reason: ${reason})`);
  }
  return text;
}
