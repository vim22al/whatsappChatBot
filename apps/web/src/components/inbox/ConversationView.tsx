import { useInfiniteQuery, useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import {
  ArrowLeftIcon,
  CheckCheckIcon,
  InfoIcon,
  Loader2Icon,
  PauseIcon,
  PlayIcon,
  SendHorizontalIcon,
  UserRoundIcon,
} from 'lucide-react';
import { Fragment, useLayoutEffect, useRef, useState } from 'react';
import { Link, useLocation } from 'react-router';
import { toast } from 'sonner';
import { Avatar } from '@/components/inbox/Avatar';
import { ContactDetails } from '@/components/inbox/ContactDetails';
import { MessageBubble } from '@/components/inbox/MessageBubble';
import { Button } from '@/components/ui/button';
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuTrigger,
} from '@/components/ui/dropdown-menu';
import { Sheet, SheetContent, SheetDescription, SheetHeader, SheetTitle } from '@/components/ui/sheet';
import { Skeleton } from '@/components/ui/skeleton';
import { api, ApiError, errorMessage } from '@/lib/api';
import { displayName, formatDateTime, formatDayLabel, formatPhone, isSameDay } from '@/lib/format';
import type { ContactDetail, ContactDto, MessagesPage } from '@/lib/types';

const PAUSE_OPTIONS = [
  { minutes: 30, label: '30 minutes' },
  { minutes: 60, label: '1 hour' },
  { minutes: 24 * 60, label: '24 hours' },
  { minutes: 7 * 24 * 60, label: '7 days' },
];

const NEAR_BOTTOM_PX = 120;

export function ConversationView({ clientId, contactId }: { clientId: string; contactId: string }) {
  const qc = useQueryClient();
  const location = useLocation();
  const [infoOpen, setInfoOpen] = useState(false);

  const detail = useQuery({
    queryKey: ['contact', contactId],
    queryFn: () => api<ContactDetail>(`/api/contacts/${contactId}`),
  });

  const messages = useInfiniteQuery({
    queryKey: ['messages', contactId],
    queryFn: ({ pageParam }) =>
      api<MessagesPage>(`/api/contacts/${contactId}/messages${pageParam ? `?before=${encodeURIComponent(pageParam)}` : ''}`),
    initialPageParam: '',
    getNextPageParam: (last) => last.olderCursor ?? undefined,
  });

  // Pages come newest-first; render oldest-first
  const all = messages.data ? [...messages.data.pages].reverse().flatMap((p) => p.messages) : [];

  // ---------- Scrolling: stay at the bottom for new messages, keep position when loading older ones
  const scrollRef = useRef<HTMLDivElement>(null);
  const nearBottom = useRef(true);
  const heightBeforeOlder = useRef<number | null>(null);
  const firstId = all[0]?.id;
  const lastId = all.at(-1)?.id;

  useLayoutEffect(() => {
    const el = scrollRef.current;
    if (!el || heightBeforeOlder.current === null) return;
    el.scrollTop += el.scrollHeight - heightBeforeOlder.current;
    heightBeforeOlder.current = null;
  }, [firstId]);

  useLayoutEffect(() => {
    const el = scrollRef.current;
    if (el && nearBottom.current) el.scrollTop = el.scrollHeight;
    // The list mounts only after the contact has loaded
  }, [lastId, detail.isSuccess]);

  function loadOlder() {
    if (scrollRef.current) heightBeforeOlder.current = scrollRef.current.scrollHeight;
    void messages.fetchNextPage();
  }

  // ---------- Actions
  const setContact = (c: ContactDto) => {
    qc.setQueryData<ContactDetail>(['contact', contactId], (d) => (d ? { ...d, contact: c } : d));
    void qc.invalidateQueries({ queryKey: ['conversations', clientId] });
  };
  const contactAction = useMutation({
    mutationFn: (a: { kind: 'pause'; minutes: number } | { kind: 'resume' } | { kind: 'handled' }) =>
      a.kind === 'pause'
        ? api<{ contact: ContactDto }>(`/api/contacts/${contactId}/pause`, { method: 'POST', body: { minutes: a.minutes } })
        : a.kind === 'resume'
          ? api<{ contact: ContactDto }>(`/api/contacts/${contactId}/resume`, { method: 'POST' })
          : api<{ contact: ContactDto }>(`/api/contacts/${contactId}`, { method: 'PATCH', body: { needsHuman: false } }),
    onSuccess: (res, a) => {
      setContact(res.contact);
      toast.success(a.kind === 'pause' ? 'Bot paused for this chat' : a.kind === 'resume' ? 'Bot is answering this chat again' : 'Marked as handled');
    },
    onError: (err) => toast.error(errorMessage(err)),
  });

  if (detail.isPending) {
    return (
      <div className="flex flex-1 flex-col gap-3 p-4">
        <Skeleton className="h-10 w-56" />
        <Skeleton className="h-full w-full" />
      </div>
    );
  }
  if (detail.isError) {
    const notFound = detail.error instanceof ApiError && (detail.error.status === 404 || detail.error.status === 403);
    return (
      <div className="flex flex-1 flex-col items-center justify-center gap-3 p-6 text-center">
        <p className="font-medium">{notFound ? 'Chat not found' : 'Could not load this chat'}</p>
        {!notFound && <p className="text-sm text-muted-foreground">{detail.error.message}</p>}
        <Button asChild variant="outline" size="sm">
          <Link to={`/clients/${clientId}/inbox${location.search}`}>Back to chats</Link>
        </Button>
      </div>
    );
  }

  const { contact } = detail.data;
  const name = displayName(contact);

  return (
    <div className="flex min-h-0 min-w-0 flex-1">
      <section className="flex min-h-0 min-w-0 flex-1 flex-col" aria-label={`Chat with ${name}`}>
        {/* Header */}
        <header className="flex items-center gap-2 border-b bg-background px-2 py-2 sm:px-4">
          <Button asChild variant="ghost" size="icon" className="md:hidden" aria-label="Back to chats">
            <Link to={`/clients/${clientId}/inbox${location.search}`}>
              <ArrowLeftIcon />
            </Link>
          </Button>
          <Avatar contact={contact} className="size-9" />
          <div className="min-w-0 flex-1">
            <div className="truncate font-medium">{name}</div>
            <div className="truncate text-xs text-muted-foreground">
              {contact.name ? formatPhone(contact.phone) : contact.paused ? 'Bot paused' : 'Bot answering'}
              {contact.name && (contact.paused ? ' · Bot paused' : ' · Bot answering')}
            </div>
          </div>
          <div className="flex items-center gap-1">
            {contact.paused ? (
              <Button size="sm" variant="outline" onClick={() => contactAction.mutate({ kind: 'resume' })} disabled={contactAction.isPending}>
                <PlayIcon />
                <span className="hidden sm:inline">Resume bot</span>
              </Button>
            ) : (
              <DropdownMenu>
                <DropdownMenuTrigger asChild>
                  <Button size="sm" variant="outline" disabled={contactAction.isPending}>
                    <PauseIcon />
                    <span className="hidden sm:inline">Pause bot</span>
                  </Button>
                </DropdownMenuTrigger>
                <DropdownMenuContent align="end">
                  <DropdownMenuLabel>Pause the bot for</DropdownMenuLabel>
                  {PAUSE_OPTIONS.map((o) => (
                    <DropdownMenuItem key={o.minutes} onSelect={() => contactAction.mutate({ kind: 'pause', minutes: o.minutes })}>
                      {o.label}
                    </DropdownMenuItem>
                  ))}
                </DropdownMenuContent>
              </DropdownMenu>
            )}
            <Button variant="ghost" size="icon" className="2xl:hidden" aria-label="Contact details and notes" onClick={() => setInfoOpen(true)}>
              <InfoIcon />
            </Button>
          </div>
        </header>

        {/* Status banners */}
        {contact.needsHuman && (
          <div className="flex flex-wrap items-center justify-between gap-2 border-b border-destructive/20 bg-destructive/5 px-4 py-2 text-sm">
            <span className="flex items-center gap-2">
              <UserRoundIcon className="size-4 text-destructive" />
              The customer asked for a person.
            </span>
            <Button size="xs" variant="outline" onClick={() => contactAction.mutate({ kind: 'handled' })} disabled={contactAction.isPending}>
              <CheckCheckIcon />
              Mark as handled
            </Button>
          </div>
        )}
        {contact.paused && (
          <div className="border-b bg-muted/60 px-4 py-1.5 text-xs text-muted-foreground">
            The bot stays quiet in this chat until {formatDateTime(contact.botPausedUntil)}. Resume it to let the bot reply again.
          </div>
        )}

        {/* Messages */}
        <div
          ref={scrollRef}
          className="min-h-0 flex-1 space-y-3 overflow-y-auto bg-[oklch(0.96_0.01_85)] px-3 py-4 sm:px-6"
          onScroll={(e) => {
            const el = e.currentTarget;
            nearBottom.current = el.scrollHeight - el.scrollTop - el.clientHeight < NEAR_BOTTOM_PX;
          }}
        >
          {messages.hasNextPage && (
            <div className="text-center">
              <Button variant="outline" size="xs" className="bg-card" onClick={loadOlder} disabled={messages.isFetchingNextPage}>
                {messages.isFetchingNextPage && <Loader2Icon className="animate-spin" />}
                Load older messages
              </Button>
            </div>
          )}
          {messages.isPending && <Skeleton className="h-24 w-2/3" />}
          {messages.isError && <p className="text-center text-sm text-destructive">{messages.error.message}</p>}
          {all.map((m, i) => (
            <Fragment key={m.id}>
              {(i === 0 || !isSameDay(all[i - 1]!.createdAt, m.createdAt)) && (
                <div className="flex justify-center">
                  <span className="rounded-full bg-card px-3 py-0.5 text-[11px] text-muted-foreground shadow-xs">
                    {formatDayLabel(m.createdAt)}
                  </span>
                </div>
              )}
              <MessageBubble message={m} />
            </Fragment>
          ))}
        </div>

        <Composer
          contactId={contactId}
          clientId={clientId}
          detail={detail.data}
          onSent={() => {
            nearBottom.current = true;
          }}
        />
      </section>

      {/* Details: side column on wide screens, a sheet otherwise */}
      <aside className="hidden w-80 shrink-0 overflow-y-auto border-l bg-background 2xl:block" aria-label="Contact details">
        <ContactDetails detail={detail.data} />
      </aside>
      <Sheet open={infoOpen} onOpenChange={setInfoOpen}>
        <SheetContent side="right" className="w-full overflow-y-auto sm:max-w-sm">
          <SheetHeader>
            <SheetTitle>{name}</SheetTitle>
            <SheetDescription>Contact details, tags and notes</SheetDescription>
          </SheetHeader>
          <ContactDetails detail={detail.data} />
        </SheetContent>
      </Sheet>
    </div>
  );
}

function Composer({
  clientId,
  contactId,
  detail,
  onSent,
}: {
  clientId: string;
  contactId: string;
  detail: ContactDetail;
  onSent: () => void;
}) {
  const qc = useQueryClient();
  const [text, setText] = useState('');

  const send = useMutation({
    mutationFn: (value: string) => api(`/api/contacts/${contactId}/messages`, { method: 'POST', body: { text: value } }),
    onSuccess: () => {
      void qc.invalidateQueries({ queryKey: ['messages', contactId] });
      void qc.invalidateQueries({ queryKey: ['contact', contactId] });
      void qc.invalidateQueries({ queryKey: ['conversations', clientId] });
    },
    onError: (err, value) => {
      setText((t) => t || value);
      toast.error(errorMessage(err));
    },
  });

  function submit() {
    const value = text.trim();
    if (!value || send.isPending) return;
    onSent();
    setText('');
    send.mutate(value);
  }

  if (!detail.canReply) {
    return (
      <div className="border-t bg-muted/50 px-4 py-3 text-center text-sm text-muted-foreground">
        {detail.client.isActive
          ? 'This person has not messaged this number, so you cannot write to them from here.'
          : 'This client is disabled. Enable it on the Clients page to reply.'}
      </div>
    );
  }

  return (
    <form
      className="border-t bg-background p-2 sm:p-3"
      onSubmit={(e) => {
        e.preventDefault();
        submit();
      }}
    >
      <div className="flex items-end gap-2">
        <label htmlFor="reply-input" className="sr-only">
          Reply
        </label>
        <textarea
          id="reply-input"
          rows={1}
          maxLength={4000}
          value={text}
          placeholder="Type a reply"
          className="field-sizing-content max-h-40 min-h-10 flex-1 resize-none rounded-md border border-input bg-transparent px-3 py-2 text-sm outline-none focus-visible:border-ring focus-visible:ring-[3px] focus-visible:ring-ring/50"
          onChange={(e) => setText(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === 'Enter' && !e.shiftKey && !e.nativeEvent.isComposing) {
              e.preventDefault();
              submit();
            }
          }}
        />
        <Button type="submit" size="icon" className="size-10" aria-label="Send reply" disabled={!text.trim() || send.isPending}>
          {send.isPending ? <Loader2Icon className="animate-spin" /> : <SendHorizontalIcon />}
        </Button>
      </div>
      <p className="mt-1 px-1 text-[11px] text-muted-foreground">
        Goes out on WhatsApp from the client's number. The bot pauses in this chat for {detail.takeoverMinutes} minutes after you reply.
      </p>
    </form>
  );
}
