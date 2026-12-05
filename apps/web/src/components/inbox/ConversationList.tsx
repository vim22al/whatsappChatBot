import { useInfiniteQuery } from '@tanstack/react-query';
import { InboxIcon, Loader2Icon, PauseIcon, SearchIcon } from 'lucide-react';
import { useEffect, useState } from 'react';
import { Link, useLocation, useSearchParams } from 'react-router';
import { Avatar } from '@/components/inbox/Avatar';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Skeleton } from '@/components/ui/skeleton';
import { api } from '@/lib/api';
import { displayName, formatListTime, mediaLabel } from '@/lib/format';
import type { ConversationDto, ConversationsPage, InboxFilter } from '@/lib/types';
import { cn } from '@/lib/utils';

const FILTERS: { value: InboxFilter; label: string; count: (c: ConversationsPage['counts']) => number }[] = [
  { value: 'all', label: 'All', count: (c) => c.all },
  { value: 'needs_human', label: 'Needs human', count: (c) => c.needsHuman },
  { value: 'paused', label: 'Paused', count: (c) => c.paused },
];

export function useInboxParams() {
  const [params, setParams] = useSearchParams();
  const raw = params.get('filter');
  const filter: InboxFilter = raw === 'needs_human' || raw === 'paused' ? raw : 'all';
  const q = params.get('q') ?? '';
  return { filter, q, params, setParams };
}

function preview(c: ConversationDto): { prefix: string; text: string; failed: boolean } {
  const m = c.lastMessage;
  if (!m) return { prefix: '', text: 'No messages', failed: false };
  // Same names as the chat bubbles: dashboard replies are "You", replies typed on the phone are "Staff"
  const prefix = m.direction === 'in' ? '' : m.source !== 'agent' ? 'Bot: ' : m.kind === 'phone' ? 'Staff: ' : 'You: ';
  const text = m.text ?? mediaLabel(m.messageType) ?? '';
  return { prefix, text, failed: m.status === 'failed' };
}

export function ConversationList({ clientId, selectedId }: { clientId: string; selectedId?: string }) {
  const { filter, q, setParams } = useInboxParams();
  const location = useLocation();
  const [search, setSearch] = useState(q);

  // Search box -> URL (?q=), debounced, so the list survives opening a chat and reloads
  useEffect(() => {
    const next = search.trim();
    if (next === q) return;
    const t = setTimeout(() => {
      setParams(
        (p) => {
          const n = new URLSearchParams(p);
          if (next) n.set('q', next);
          else n.delete('q');
          return n;
        },
        { replace: true },
      );
    }, 300);
    return () => clearTimeout(t);
  }, [search, q, setParams]);

  const query = useInfiniteQuery({
    queryKey: ['conversations', clientId, filter, q],
    queryFn: ({ pageParam }) => {
      const qs = new URLSearchParams({ filter });
      if (q) qs.set('q', q);
      if (pageParam) qs.set('cursor', pageParam);
      return api<ConversationsPage>(`/api/clients/${clientId}/conversations?${qs}`);
    },
    initialPageParam: '',
    getNextPageParam: (last) => last.nextCursor ?? undefined,
  });

  const counts = query.data?.pages[0]?.counts;
  const items = query.data?.pages.flatMap((p) => p.conversations) ?? [];

  function setFilter(value: InboxFilter) {
    setParams(
      (p) => {
        const n = new URLSearchParams(p);
        if (value === 'all') n.delete('filter');
        else n.set('filter', value);
        return n;
      },
      { replace: true },
    );
  }

  return (
    <div className="flex min-h-0 flex-1 flex-col">
      <div className="space-y-2 border-b p-3">
        <div className="relative">
          <SearchIcon className="pointer-events-none absolute top-1/2 left-2.5 size-4 -translate-y-1/2 text-muted-foreground" />
          <Input
            type="search"
            aria-label="Search chats"
            placeholder="Search name, number, message"
            className="pl-8"
            value={search}
            onChange={(e) => setSearch(e.target.value)}
          />
        </div>
        <div className="flex gap-1" role="group" aria-label="Filter chats">
          {FILTERS.map((f) => (
            <button
              key={f.value}
              type="button"
              aria-pressed={filter === f.value}
              onClick={() => setFilter(f.value)}
              className={cn(
                'inline-flex items-center gap-1.5 rounded-full px-3 py-1 text-xs font-medium transition-colors',
                filter === f.value ? 'bg-primary text-primary-foreground' : 'bg-muted text-muted-foreground hover:text-foreground',
              )}
            >
              {f.label}
              {counts && <span className="tabular-nums opacity-80">{f.count(counts)}</span>}
            </button>
          ))}
        </div>
      </div>

      <div className="min-h-0 flex-1 overflow-y-auto">
        {query.isPending && (
          <div className="space-y-1 p-3">
            {Array.from({ length: 6 }, (_, i) => (
              <Skeleton key={i} className="h-14 w-full" />
            ))}
          </div>
        )}
        {query.isError && (
          <div className="p-4 text-center text-sm">
            <p className="text-destructive">{query.error.message}</p>
            <Button variant="outline" size="sm" className="mt-2" onClick={() => void query.refetch()}>
              Try again
            </Button>
          </div>
        )}
        {query.isSuccess && items.length === 0 && (
          <div className="flex flex-col items-center px-6 py-12 text-center">
            <InboxIcon className="mb-2 size-7 text-muted-foreground" />
            <p className="text-sm font-medium">
              {q ? 'No chats match your search' : filter === 'needs_human' ? 'Nobody is waiting for a human' : filter === 'paused' ? 'No paused chats' : 'No chats yet'}
            </p>
            {!q && filter === 'all' && (
              <p className="mt-1 text-xs text-muted-foreground">Chats appear here as soon as customers message this number.</p>
            )}
          </div>
        )}

        <ul>
          {items.map((c) => {
            const p = preview(c);
            const selected = c.id === selectedId;
            return (
              <li key={c.id}>
                <Link
                  to={{ pathname: `/clients/${clientId}/inbox/${c.id}`, search: location.search }}
                  aria-current={selected ? 'page' : undefined}
                  className={cn(
                    'flex gap-3 border-b px-3 py-3 transition-colors hover:bg-muted/60',
                    selected && 'bg-accent hover:bg-accent',
                  )}
                >
                  <Avatar contact={c} />
                  <div className="min-w-0 flex-1">
                    <div className="flex items-baseline justify-between gap-2">
                      <span className="truncate text-sm font-medium">{displayName(c)}</span>
                      <time className="shrink-0 text-[11px] text-muted-foreground" dateTime={c.lastMessageAt}>
                        {formatListTime(c.lastMessageAt)}
                      </time>
                    </div>
                    <div className="flex items-center justify-between gap-2">
                      <span className={cn('truncate text-xs text-muted-foreground', p.failed && 'text-destructive')}>
                        {p.failed && 'Not sent · '}
                        {p.prefix}
                        {p.text}
                      </span>
                      <span className="flex shrink-0 items-center gap-1">
                        {c.paused && <PauseIcon className="size-3.5 text-muted-foreground" aria-label="Bot paused" />}
                        {c.needsHuman && (
                          <span className="rounded-full bg-destructive px-1.5 py-px text-[10px] font-semibold text-white">Human</span>
                        )}
                      </span>
                    </div>
                  </div>
                </Link>
              </li>
            );
          })}
        </ul>

        {query.hasNextPage && (
          <div className="p-3 text-center">
            <Button variant="ghost" size="sm" onClick={() => void query.fetchNextPage()} disabled={query.isFetchingNextPage}>
              {query.isFetchingNextPage && <Loader2Icon className="animate-spin" />}
              Load more chats
            </Button>
          </div>
        )}
      </div>
    </div>
  );
}
