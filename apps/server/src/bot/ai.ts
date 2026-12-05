import { GoogleGenAI, type Content } from '@google/genai';

export interface ChatTurn {
  role: 'user' | 'model';
  text: string;
}

export interface AiRequest {
  model: string;
  systemPrompt: string;
  /** Oldest first; the last turn is the customer's current message. */
  history: ChatTurn[];
}

export interface AiReplier {
  generate(req: AiRequest): Promise<string>;
}

export const AI_TEMPERATURE = 0.4;
export const AI_MAX_OUTPUT_TOKENS = 800;

/**
 * Gemini wants alternating user/model turns starting with a user turn:
 * merge neighbours with the same role and drop leading model turns.
 */
export function toGeminiContents(history: readonly ChatTurn[]): Content[] {
  const merged: ChatTurn[] = [];
  for (const turn of history) {
    const text = turn.text.trim();
    if (!text) continue;
    const last = merged.at(-1);
    if (last && last.role === turn.role) last.text = `${last.text}\n${text}`;
    else merged.push({ role: turn.role, text });
  }
  while (merged[0]?.role === 'model') merged.shift();
  return merged.map((t) => ({ role: t.role, parts: [{ text: t.text }] }));
}

/** Safety net for markdown that slips through: **bold** -> *bold*, "# Title" -> *Title*, "- item" -> "• item". */
export function toWhatsAppFormat(text: string): string {
  return text
    .replace(/\*\*(.+?)\*\*/g, '*$1*')
    .replace(/__(.+?)__/g, '_$1_')
    .replace(/^#{1,6}\s+(.+)$/gm, '*$1*')
    .replace(/^\s*[-*]\s+/gm, '• ')
    .replace(/\n{3,}/g, '\n\n')
    .trim();
}

export class GeminiReplier implements AiReplier {
  private readonly client: GoogleGenAI | null;

  constructor(
    apiKey: string,
    private readonly timeoutMs: number,
  ) {
    this.client = apiKey ? new GoogleGenAI({ apiKey }) : null;
  }

  async generate(req: AiRequest): Promise<string> {
    if (!this.client) throw new Error('GEMINI_API_KEY is not set');
    const contents = toGeminiContents(req.history);
    if (contents.length === 0 || contents.at(-1)?.role !== 'user') throw new Error('No customer message to answer');

    const controller = new AbortController();
    let timer: NodeJS.Timeout | undefined;
    const timeout = new Promise<never>((_, reject) => {
      timer = setTimeout(() => {
        controller.abort();
        reject(new Error(`AI timeout after ${this.timeoutMs} ms`));
      }, this.timeoutMs);
    });

    try {
      const res = await Promise.race([
        this.client.models.generateContent({
          model: req.model,
          contents,
          config: {
            systemInstruction: req.systemPrompt,
            temperature: AI_TEMPERATURE,
            maxOutputTokens: AI_MAX_OUTPUT_TOKENS,
            abortSignal: controller.signal,
            httpOptions: { timeout: this.timeoutMs },
            // 2.5 Flash "thinks" by default and thinking tokens count against maxOutputTokens.
            // Short WhatsApp answers do not need it.
            ...(/gemini-2\.5-flash/.test(req.model) ? { thinkingConfig: { thinkingBudget: 0 } } : {}),
          },
        }),
        timeout,
      ]);
      const text = res.text?.trim();
      if (!text) {
        const reason = res.candidates?.[0]?.finishReason ?? res.promptFeedback?.blockReason ?? 'unknown';
        throw new Error(`Empty AI response (reason: ${reason})`);
      }
      return toWhatsAppFormat(text);
    } finally {
      clearTimeout(timer);
    }
  }
}
