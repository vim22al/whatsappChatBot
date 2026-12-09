import { useMutation } from '@tanstack/react-query';
import { RotateCcwIcon, SendHorizontalIcon } from 'lucide-react';
import { useEffect, useRef, useState } from 'react';
import { WhatsAppText } from '@/components/WhatsAppText';
import { Button } from '@/components/ui/button';
import { api, errorMessage } from '@/lib/api';
import type { BotSettings, TestChatKind, TestChatResult } from '@/lib/types';
import { cn } from '@/lib/utils';

interface ChatLine {
  id: number;
  role: 'customer' | 'bot';
  text: string;
  meta?: { kind: TestChatKind; note?: string; error?: string; ms?: number };
  failed?: string;
}

const KIND_LABEL: Record<TestChatKind, string> = {
  welcome: 'Welcome menu',
  menu_item: 'Menu reply',
  handoff: 'Handoff to human',
  callback_ask: 'Call-back question',
  ai: 'AI',
  ai_fallback: 'Fallback reply',
};

let nextId = 1;

/**
 * Chat with the bot using the settings on screen (saved or not). The server runs the same
 * reply logic as WhatsApp; nothing is sent and nothing is stored.
 */
export function TestChat({ clientId, settings, className }: { clientId: string; settings: BotSettings; className?: string }) {
  const [lines, setLines] = useState<ChatLine[]>([]);
  const [text, setText] = useState('');
  const scrollRef = useRef<HTMLDivElement>(null);
  const inputRef = useRef<HTMLTextAreaElement>(null);

  const send = useMutation({
    mutationFn: (input: { text: string; history: ChatLine[] }) =>
      api<TestChatResult>(`/api/clients/${clientId}/test-chat`, {
        method: 'POST',
        body: {
          settings,
          // Only real turns count as history; the server caps it at 40
          history: input.history
            .filter((l) => !l.failed && l.text)
            .slice(-40)
            .map((l) => ({ role: l.role, text: l.text })),
          text: input.text,
        },
      }),
    onSuccess: (res) => {
      setLines((ls) => [
        ...ls,
        { id: nextId++, role: 'bot', text: res.reply, meta: { kind: res.kind, note: res.note, error: res.error, ms: res.ms } },
      ]);
    },
    onError: (err) => {
      setLines((ls) => [...ls, { id: nextId++, role: 'bot', text: '', failed: errorMessage(err) }]);
    },
  });

  useEffect(() => {
    const el = scrollRef.current;
    if (el) el.scrollTop = el.scrollHeight;
  }, [lines, send.isPending]);

  function submit(value: string) {
    const msg = value.trim();
    if (!msg || send.isPending) return;
    const history = lines;
    setLines((ls) => [...ls, { id: nextId++, role: 'customer', text: msg }]);
    setText('');
    send.mutate({ text: msg, history });
    inputRef.current?.focus();
  }

  const firstMenuKey = settings.menuItems[0]?.key;
  const suggestions = ['hi', ...(firstMenuKey ? [firstMenuKey] : []), ...(settings.handoffKeywords[0] ? [settings.handoffKeywords[0]] : [])];

  return (
    <section className={cn('flex flex-col overflow-hidden rounded-xl border bg-card', className)} aria-label="Test chat">
      <div className="flex items-start justify-between gap-2 border-b px-4 py-3">
        <div>
          <h2 className="font-semibold">Test chat</h2>
          <p className="text-xs text-muted-foreground">Uses the settings on screen, even unsaved. Nothing goes to WhatsApp.</p>
        </div>
        <Button
          variant="ghost"
          size="sm"
          onClick={() => setLines([])}
          disabled={lines.length === 0 || send.isPending}
          aria-label="Clear the test chat"
        >
          <RotateCcwIcon />
          Reset
        </Button>
      </div>

      <div
        ref={scrollRef}
        className="min-h-0 flex-1 space-y-2 overflow-y-auto bg-[oklch(0.95_0.012_85)] px-3 py-4"
        aria-live="polite"
      >
        {lines.length === 0 && !send.isPending && (
          <div className="flex h-full flex-col items-center justify-center gap-3 py-8 text-center">
            <p className="max-w-60 text-sm text-muted-foreground">Send a message the way a customer would.</p>
            <div className="flex flex-wrap justify-center gap-2">
              {suggestions.map((s) => (
                <Button key={s} variant="outline" size="sm" className="bg-card" onClick={() => submit(s)}>
                  {s}
                </Button>
              ))}
            </div>
          </div>
        )}

        {lines.map((line) =>
          line.role === 'customer' ? (
            <div key={line.id} className="flex justify-end">
              <div className="max-w-[85%] rounded-lg rounded-tr-sm bg-[#d9fdd3] px-3 py-2 text-sm whitespace-pre-wrap break-words shadow-xs">
                {line.text}
              </div>
            </div>
          ) : (
            <div key={line.id} className="flex flex-col items-start gap-1">
              {line.failed ? (
                <div className="max-w-[85%] rounded-lg border border-destructive/30 bg-card px-3 py-2 text-sm text-destructive">
                  {line.failed}
                </div>
              ) : (
                <>
                  {line.text ? (
                    <div className="max-w-[85%] rounded-lg rounded-tl-sm bg-card px-3 py-2 text-sm whitespace-pre-wrap break-words shadow-xs">
                      <WhatsAppText text={line.text} />
                    </div>
                  ) : (
                    <div className="text-xs text-muted-foreground italic">No reply</div>
                  )}
                  {line.meta && (
                    <div className="max-w-[85%] px-1 text-[11px] leading-snug text-muted-foreground">
                      {KIND_LABEL[line.meta.kind]}
                      {line.meta.ms !== undefined && ` · ${(line.meta.ms / 1000).toFixed(1)} s`}
                      {line.meta.note && <div>{line.meta.note}</div>}
                      {line.meta.error && <div className="text-destructive">Error: {line.meta.error}</div>}
                    </div>
                  )}
                </>
              )}
            </div>
          ),
        )}

        {send.isPending && (
          <div className="flex">
            <div className="flex gap-1 rounded-lg rounded-tl-sm bg-card px-3 py-3 shadow-xs" aria-label="Bot is typing">
              <span className="size-1.5 animate-bounce rounded-full bg-muted-foreground [animation-delay:-0.3s]" />
              <span className="size-1.5 animate-bounce rounded-full bg-muted-foreground [animation-delay:-0.15s]" />
              <span className="size-1.5 animate-bounce rounded-full bg-muted-foreground" />
            </div>
          </div>
        )}
      </div>

      <form
        className="flex items-end gap-2 border-t p-2"
        onSubmit={(e) => {
          e.preventDefault();
          submit(text);
        }}
      >
        <label htmlFor="test-chat-input" className="sr-only">
          Message
        </label>
        <textarea
          id="test-chat-input"
          ref={inputRef}
          rows={1}
          maxLength={2000}
          value={text}
          placeholder="Type a message"
          className="max-h-32 min-h-9 flex-1 resize-none rounded-md border border-input bg-transparent px-3 py-2 text-sm outline-none focus-visible:border-ring focus-visible:ring-[3px] focus-visible:ring-ring/50"
          onChange={(e) => setText(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === 'Enter' && !e.shiftKey && !e.nativeEvent.isComposing) {
              e.preventDefault();
              submit(text);
            }
          }}
        />
        <Button type="submit" size="icon" aria-label="Send" disabled={!text.trim() || send.isPending}>
          <SendHorizontalIcon />
        </Button>
      </form>
    </section>
  );
}
