import { AlertCircleIcon, CheckIcon, ClockIcon, PaperclipIcon } from 'lucide-react';
import { WhatsAppText } from '@/components/WhatsAppText';
import { formatTime, mediaLabel } from '@/lib/format';
import type { MessageDto } from '@/lib/types';
import { cn } from '@/lib/utils';

/** Who sent an outgoing message, for the small label under the bubble. */
export function senderLabel(m: Pick<MessageDto, 'direction' | 'source' | 'kind'>): string {
  if (m.direction === 'in') return 'Customer';
  if (m.source === 'agent') return m.kind === 'phone' ? 'Staff (phone)' : 'You (dashboard)';
  switch (m.kind) {
    case 'welcome':
      return 'Bot · welcome menu';
    case 'menu_item':
      return 'Bot · menu reply';
    case 'ai':
      return 'Bot · AI';
    case 'ai_fallback':
      return 'Bot · fallback';
    case 'handoff':
      return 'Bot · handoff';
    case 'callback_ask':
      return 'Bot · call-back question';
    case 'non_text':
      return 'Bot · please type';
    default:
      return 'Bot';
  }
}

export function MessageBubble({ message: m }: { message: MessageDto }) {
  const incoming = m.direction === 'in';
  const fromBot = !incoming && m.source !== 'agent';
  const media = mediaLabel(m.messageType);

  return (
    <div className={cn('flex flex-col gap-0.5', incoming ? 'items-start' : 'items-end')}>
      <div
        className={cn(
          'max-w-[85%] rounded-lg px-3 py-2 text-sm whitespace-pre-wrap break-words shadow-xs sm:max-w-[75%]',
          incoming && 'rounded-tl-sm bg-card',
          fromBot && 'rounded-tr-sm bg-[oklch(0.95_0.03_185)]',
          !incoming && !fromBot && 'rounded-tr-sm bg-[#d9fdd3]',
          m.status === 'failed' && 'ring-1 ring-destructive/50',
        )}
      >
        {media && (
          <div className={cn('flex items-center gap-1.5 text-muted-foreground italic', m.text && 'mb-1')}>
            <PaperclipIcon className="size-3.5" />
            {media}
          </div>
        )}
        {m.text ? <WhatsAppText text={m.text} /> : !media && <span className="text-muted-foreground italic">(empty)</span>}
      </div>
      <div className="flex items-center gap-1 px-1 text-[11px] text-muted-foreground">
        <span>{senderLabel(m)}</span>
        <span aria-hidden="true">·</span>
        <time dateTime={m.createdAt}>{formatTime(m.createdAt)}</time>
        {!incoming && <StatusIcon status={m.status} />}
      </div>
      {m.status === 'failed' && m.error && (
        <div className="max-w-[85%] px-1 text-[11px] text-destructive sm:max-w-[75%]">Not delivered: {m.error}</div>
      )}
    </div>
  );
}

function StatusIcon({ status }: { status: MessageDto['status'] }) {
  if (status === 'pending') return <ClockIcon className="size-3" aria-label="Sending" />;
  if (status === 'failed') return <AlertCircleIcon className="size-3 text-destructive" aria-label="Failed" />;
  return <CheckIcon className="size-3" aria-label="Sent" />;
}
