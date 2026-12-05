import { MessagesSquareIcon } from 'lucide-react';
import { useParams } from 'react-router';
import { ConversationList } from '@/components/inbox/ConversationList';
import { ConversationView } from '@/components/inbox/ConversationView';
import { usePageTitle } from '@/lib/hooks';
import { useLiveEvents, type LiveStatus } from '@/lib/live';
import { ClientSwitcher, useClientName, useRememberClient } from '@/lib/scope';
import { cn } from '@/lib/utils';

const LIVE_LABEL: Record<LiveStatus, string> = { live: 'Live', connecting: 'Connecting…', offline: 'Offline, retrying' };

function LiveBadge({ status }: { status: LiveStatus }) {
  return (
    <span className="inline-flex items-center gap-1.5 text-xs text-muted-foreground" role="status">
      <span
        className={cn(
          'size-2 rounded-full',
          status === 'live' && 'bg-success',
          status === 'connecting' && 'animate-pulse bg-warning',
          status === 'offline' && 'bg-destructive',
        )}
        aria-hidden="true"
      />
      {LIVE_LABEL[status]}
    </span>
  );
}

/** Chats list + open chat. On phones one of the two is shown at a time. */
export function InboxPage() {
  const { id: clientId = '', contactId } = useParams<{ id: string; contactId?: string }>();
  const live = useLiveEvents(clientId);
  const clientName = useClientName(clientId);
  useRememberClient(clientId);
  usePageTitle(clientName ? `Inbox · ${clientName}` : 'Inbox');

  return (
    <div className="flex min-h-0 flex-1">
      <div
        className={cn(
          'min-h-0 w-full flex-col border-r bg-background md:flex md:w-80 lg:w-96',
          contactId ? 'hidden' : 'flex',
        )}
      >
        <div className="flex items-center justify-between gap-2 px-3 pt-3">
          <div className="min-w-0">
            <h1 className="text-lg font-semibold">Inbox</h1>
          </div>
          <div className="flex items-center gap-2">
            <ClientSwitcher clientId={clientId} section="inbox" />
            <LiveBadge status={live} />
          </div>
        </div>
        <ConversationList clientId={clientId} selectedId={contactId} />
      </div>

      <div className={cn('min-h-0 min-w-0 flex-1 md:flex', contactId ? 'flex' : 'hidden')}>
        {contactId ? (
          <ConversationView key={contactId} clientId={clientId} contactId={contactId} />
        ) : (
          <div className="flex flex-1 flex-col items-center justify-center gap-2 p-6 text-center text-muted-foreground">
            <MessagesSquareIcon className="size-8" />
            <p className="text-sm">Pick a chat to read it and reply.</p>
          </div>
        )}
      </div>
    </div>
  );
}
