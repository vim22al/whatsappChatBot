import { keepPreviousData, useQuery } from '@tanstack/react-query';
import { ChevronLeftIcon, ChevronRightIcon, ContactIcon, DownloadIcon, SearchIcon } from 'lucide-react';
import { useEffect, useState } from 'react';
import { Link, useParams, useSearchParams } from 'react-router';
import { PageHeader } from '@/components/PageHeader';
import { StatusBadge } from '@/components/StatusBadge';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Skeleton } from '@/components/ui/skeleton';
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from '@/components/ui/table';
import { api } from '@/lib/api';
import { displayName, formatListTime, formatNumber, formatPhone } from '@/lib/format';
import { usePageTitle } from '@/lib/hooks';
import { ClientSwitcher, useClientName, useRememberClient } from '@/lib/scope';
import type { ContactsPage as ContactsPageDto, InboxFilter } from '@/lib/types';

const PAGE_SIZE = 50;

export function ContactsPage() {
  const { id: clientId = '' } = useParams<{ id: string }>();
  const clientName = useClientName(clientId);
  useRememberClient(clientId);
  usePageTitle(clientName ? `Contacts · ${clientName}` : 'Contacts');

  const [params, setParams] = useSearchParams();
  const q = params.get('q') ?? '';
  const rawFilter = params.get('filter');
  const filter: InboxFilter = rawFilter === 'needs_human' || rawFilter === 'paused' ? rawFilter : 'all';
  const page = Math.max(1, Number(params.get('page')) || 1);
  const [search, setSearch] = useState(q);

  const update = (patch: Record<string, string | null>) =>
    setParams(
      (p) => {
        const n = new URLSearchParams(p);
        for (const [k, v] of Object.entries(patch)) {
          if (v) n.set(k, v);
          else n.delete(k);
        }
        return n;
      },
      { replace: true },
    );

  useEffect(() => {
    const next = search.trim();
    if (next === q) return;
    const t = setTimeout(() => update({ q: next || null, page: null }), 300);
    return () => clearTimeout(t);
  }, [search, q]);

  const query = useQuery({
    queryKey: ['contacts', clientId, q, filter, page],
    queryFn: () => {
      const qs = new URLSearchParams({ page: String(page), pageSize: String(PAGE_SIZE), filter });
      if (q) qs.set('q', q);
      return api<ContactsPageDto>(`/api/clients/${clientId}/contacts?${qs}`);
    },
    placeholderData: keepPreviousData,
  });

  const data = query.data;
  const from = data && data.total > 0 ? (data.page - 1) * data.pageSize + 1 : 0;
  const to = data ? Math.min(data.page * data.pageSize, data.total) : 0;
  const lastPage = data ? Math.max(1, Math.ceil(data.total / data.pageSize)) : 1;

  return (
    <>
      <PageHeader
        title="Contacts"
        description="Everyone who has messaged this WhatsApp number."
        actions={
          <>
            <ClientSwitcher clientId={clientId} section="contacts" />
            <Button asChild variant="outline">
              {/* Same-origin download; the session cookie goes with it */}
              <a href={`/api/clients/${clientId}/contacts.csv`} download>
                <DownloadIcon />
                Export CSV
              </a>
            </Button>
          </>
        }
      />

      <div className="mb-4 flex flex-wrap items-center gap-2">
        <div className="relative min-w-56 flex-1 sm:max-w-sm">
          <SearchIcon className="pointer-events-none absolute top-1/2 left-2.5 size-4 -translate-y-1/2 text-muted-foreground" />
          <Input
            type="search"
            aria-label="Search contacts"
            placeholder="Search name, number, tag"
            className="pl-8"
            value={search}
            onChange={(e) => setSearch(e.target.value)}
          />
        </div>
        <select
          aria-label="Show"
          value={filter}
          onChange={(e) => update({ filter: e.target.value === 'all' ? null : e.target.value, page: null })}
          className="h-9 rounded-md border border-input bg-background px-2 text-sm shadow-xs outline-none focus-visible:border-ring focus-visible:ring-[3px] focus-visible:ring-ring/50"
        >
          <option value="all">All contacts</option>
          <option value="needs_human">Needs human</option>
          <option value="paused">Bot paused</option>
        </select>
      </div>

      {query.isPending && (
        <div className="space-y-2">
          {Array.from({ length: 5 }, (_, i) => (
            <Skeleton key={i} className="h-12 w-full" />
          ))}
        </div>
      )}
      {query.isError && (
        <div className="rounded-lg border p-6 text-center text-sm">
          <p className="text-destructive">{query.error.message}</p>
          <Button variant="outline" size="sm" className="mt-3" onClick={() => void query.refetch()}>
            Try again
          </Button>
        </div>
      )}
      {data && data.total === 0 && (
        <div className="flex flex-col items-center rounded-lg border border-dashed px-6 py-16 text-center">
          <ContactIcon className="mb-3 size-8 text-muted-foreground" />
          <p className="font-medium">{q || filter !== 'all' ? 'No contacts match' : 'No contacts yet'}</p>
          <p className="mt-1 text-sm text-muted-foreground">
            {q || filter !== 'all' ? 'Try another search or filter.' : 'Contacts are added when customers message this number.'}
          </p>
        </div>
      )}

      {data && data.total > 0 && (
        <>
          <div className="hidden rounded-lg border bg-card md:block">
            <Table>
              <TableHeader>
                <TableRow>
                  <TableHead className="pl-4">Contact</TableHead>
                  <TableHead>Tags</TableHead>
                  <TableHead className="text-right">Messages</TableHead>
                  <TableHead>First message</TableHead>
                  <TableHead>Last message</TableHead>
                  <TableHead className="pr-4">Status</TableHead>
                </TableRow>
              </TableHeader>
              <TableBody>
                {data.contacts.map((c) => (
                  <TableRow key={c.id}>
                    <TableCell className="pl-4">
                      <Link to={`/clients/${clientId}/inbox/${c.id}`} className="font-medium hover:underline">
                        {displayName(c)}
                      </Link>
                      {c.name && <div className="text-xs text-muted-foreground">{formatPhone(c.phone)}</div>}
                    </TableCell>
                    <TableCell>
                      <div className="flex max-w-56 flex-wrap gap-1">
                        {c.tags.map((t) => (
                          <span key={t} className="rounded bg-secondary px-1.5 py-0.5 text-xs">
                            {t}
                          </span>
                        ))}
                      </div>
                    </TableCell>
                    <TableCell className="text-right tabular-nums">{formatNumber(c.messageCount)}</TableCell>
                    <TableCell className="text-muted-foreground">{formatListTime(c.firstSeenAt)}</TableCell>
                    <TableCell className="text-muted-foreground">{formatListTime(c.lastMessageAt)}</TableCell>
                    <TableCell className="pr-4">
                      <div className="flex flex-wrap gap-1">
                        {c.needsHuman && <StatusBadge tone="danger">Needs human</StatusBadge>}
                        {c.paused && <StatusBadge tone="warning">Bot paused</StatusBadge>}
                      </div>
                    </TableCell>
                  </TableRow>
                ))}
              </TableBody>
            </Table>
          </div>

          <ul className="space-y-2 md:hidden">
            {data.contacts.map((c) => (
              <li key={c.id}>
                <Link to={`/clients/${clientId}/inbox/${c.id}`} className="block rounded-lg border bg-card p-3">
                  <div className="flex items-start justify-between gap-2">
                    <div className="min-w-0">
                      <div className="truncate font-medium">{displayName(c)}</div>
                      {c.name && <div className="text-xs text-muted-foreground">{formatPhone(c.phone)}</div>}
                    </div>
                    <span className="shrink-0 text-xs text-muted-foreground">{formatListTime(c.lastMessageAt)}</span>
                  </div>
                  <div className="mt-2 flex flex-wrap items-center gap-1">
                    {c.needsHuman && <StatusBadge tone="danger">Needs human</StatusBadge>}
                    {c.paused && <StatusBadge tone="warning">Bot paused</StatusBadge>}
                    {c.tags.map((t) => (
                      <span key={t} className="rounded bg-secondary px-1.5 py-0.5 text-xs">
                        {t}
                      </span>
                    ))}
                    <span className="ml-auto text-xs text-muted-foreground">{formatNumber(c.messageCount)} messages</span>
                  </div>
                </Link>
              </li>
            ))}
          </ul>

          <div className="mt-4 flex items-center justify-between gap-2 text-sm">
            <span className="text-muted-foreground">
              {formatNumber(from)}–{formatNumber(to)} of {formatNumber(data.total)}
            </span>
            <div className="flex gap-1">
              <Button
                variant="outline"
                size="sm"
                disabled={page <= 1}
                onClick={() => update({ page: page - 1 > 1 ? String(page - 1) : null })}
              >
                <ChevronLeftIcon />
                Previous
              </Button>
              <Button variant="outline" size="sm" disabled={page >= lastPage} onClick={() => update({ page: String(page + 1) })}>
                Next
                <ChevronRightIcon />
              </Button>
            </div>
          </div>
        </>
      )}
    </>
  );
}
