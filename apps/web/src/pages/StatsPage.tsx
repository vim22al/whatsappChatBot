import { keepPreviousData, useQuery } from '@tanstack/react-query';
import { AlertTriangleIcon, ChevronRightIcon, PauseCircleIcon, UserRoundIcon } from 'lucide-react';
import { useState } from 'react';
import { Link, useParams, useSearchParams } from 'react-router';
import { PageHeader } from '@/components/PageHeader';
import { ChartLegend, DailyChart, type Series } from '@/components/stats/DailyChart';
import { Button } from '@/components/ui/button';
import { Skeleton } from '@/components/ui/skeleton';
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from '@/components/ui/table';
import { api } from '@/lib/api';
import { formatNumber } from '@/lib/format';
import { usePageTitle } from '@/lib/hooks';
import { ClientSwitcher, useClientName, useRememberClient } from '@/lib/scope';
import type { StatsDto } from '@/lib/types';
import { cn } from '@/lib/utils';

const RANGES = [7, 30, 90] as const;
type Range = (typeof RANGES)[number];
const DEFAULT_RANGE: Range = 30;

/** Categorical slots 1-3, fixed order (validated; see DailyChart). */
const SERIES = [
  { key: 'incoming', label: 'Customer messages', color: '#257de0', area: true },
  { key: 'bot', label: 'Bot replies', color: '#f47230' },
  { key: 'agent', label: 'Human replies', color: '#00b894' },
] as const;

const tableDay = new Intl.DateTimeFormat('en-IN', { weekday: 'short', day: 'numeric', month: 'short', timeZone: 'UTC' });

export function StatsPage() {
  const { id: clientId = '' } = useParams<{ id: string }>();
  const clientName = useClientName(clientId);
  useRememberClient(clientId);
  usePageTitle(clientName ? `Stats · ${clientName}` : 'Stats');

  const [params, setParams] = useSearchParams();
  const rawDays = Number(params.get('days'));
  const days: Range = (RANGES as readonly number[]).includes(rawDays) ? (rawDays as Range) : DEFAULT_RANGE;
  const setDays = (d: Range) =>
    setParams(
      (p) => {
        const n = new URLSearchParams(p);
        if (d === DEFAULT_RANGE) n.delete('days');
        else n.set('days', String(d));
        return n;
      },
      { replace: true },
    );

  const query = useQuery({
    queryKey: ['stats', clientId, days],
    queryFn: () => api<StatsDto>(`/api/clients/${clientId}/stats?days=${days}`),
    placeholderData: keepPreviousData,
  });
  const data = query.data;

  return (
    <>
      <PageHeader
        title="Stats"
        description="How many customers wrote in, and who answered them."
        actions={<ClientSwitcher clientId={clientId} section="stats" />}
      />

      {/* Filter row: date range first */}
      <div className="mb-6 flex flex-wrap items-center gap-3">
        <div role="group" aria-label="Date range" className="inline-flex rounded-md border bg-background p-0.5 shadow-xs">
          {RANGES.map((d) => (
            <button
              key={d}
              type="button"
              aria-pressed={days === d}
              onClick={() => setDays(d)}
              className={cn(
                'rounded-[5px] px-3 py-1 text-sm transition-colors outline-none focus-visible:ring-[3px] focus-visible:ring-ring/50',
                days === d ? 'bg-secondary font-medium text-foreground' : 'text-muted-foreground hover:text-foreground',
              )}
            >
              Last {d} days
            </button>
          ))}
        </div>
        {data && <span className="text-xs text-muted-foreground">Days are counted in {data.timeZone} time.</span>}
      </div>

      {query.isPending && <StatsSkeleton />}
      {query.isError && (
        <div className="rounded-lg border p-6 text-center text-sm">
          <p className="text-destructive">{query.error.message}</p>
          <Button variant="outline" size="sm" className="mt-3" onClick={() => void query.refetch()}>
            Try again
          </Button>
        </div>
      )}

      {data && (
        // On a range change, keep the last render visible (dimmed) until the new numbers arrive
        <div
          aria-busy={query.isPlaceholderData}
          className={cn('space-y-8 transition-opacity', query.isPlaceholderData && 'opacity-60')}
        >
          <RightNow clientId={clientId} now={data.now} />
          <PeriodTiles data={data} />
          <DailyCard data={data} />
        </div>
      )}
    </>
  );
}

function StatsSkeleton() {
  return (
    <div className="space-y-8">
      <div className="grid gap-3 sm:grid-cols-2">
        <Skeleton className="h-20" />
        <Skeleton className="h-20" />
      </div>
      <div className="grid grid-cols-2 gap-3 lg:grid-cols-3">
        {Array.from({ length: 6 }, (_, i) => (
          <Skeleton key={i} className="h-24" />
        ))}
      </div>
      <Skeleton className="h-80" />
    </div>
  );
}

function SectionTitle({ children }: { children: React.ReactNode }) {
  return <h2 className="mb-3 text-sm font-medium text-muted-foreground">{children}</h2>;
}

/** Open work, linked to the matching inbox filter. */
function RightNow({ clientId, now }: { clientId: string; now: StatsDto['now'] }) {
  const items = [
    {
      label: 'Waiting for a human',
      value: now.needsHuman,
      hint: now.needsHuman === 1 ? 'chat asked for a person' : 'chats asked for a person',
      to: `/clients/${clientId}/inbox?filter=needs_human`,
      Icon: UserRoundIcon,
    },
    {
      label: 'Bot paused',
      value: now.paused,
      hint: now.paused === 1 ? 'chat is handled by your team' : 'chats are handled by your team',
      to: `/clients/${clientId}/inbox?filter=paused`,
      Icon: PauseCircleIcon,
    },
  ];
  return (
    <section>
      <SectionTitle>Right now</SectionTitle>
      <div className="grid gap-3 sm:grid-cols-2">
        {items.map(({ label, value, hint, to, Icon }) => (
          <Link
            key={label}
            to={to}
            className="group flex items-center gap-3 rounded-lg border bg-card p-4 outline-none hover:bg-accent/50 focus-visible:ring-[3px] focus-visible:ring-ring/50"
          >
            <Icon className="size-5 shrink-0 text-muted-foreground" aria-hidden="true" />
            <div className="min-w-0 flex-1">
              <div className="text-sm text-muted-foreground">{label}</div>
              <div className="flex items-baseline gap-2">
                <span className="text-2xl font-semibold">{formatNumber(value)}</span>
                <span className="truncate text-xs text-muted-foreground">{hint}</span>
              </div>
            </div>
            <span className="flex items-center gap-0.5 text-xs text-muted-foreground group-hover:text-foreground">
              <span className="hidden sm:inline">Open inbox</span>
              <ChevronRightIcon className="size-4" aria-hidden="true" />
            </span>
          </Link>
        ))}
      </div>
    </section>
  );
}

function Tile({ label, value, detail, warn }: { label: string; value: number; detail?: string; warn?: boolean }) {
  return (
    <div className="rounded-lg border bg-card p-4">
      <div className="flex items-center gap-1.5 text-sm text-muted-foreground">
        {warn && <AlertTriangleIcon className="size-4 text-destructive" aria-hidden="true" />}
        {label}
      </div>
      <div className="mt-1 text-2xl font-semibold">{formatNumber(value)}</div>
      {detail && <div className="mt-1 text-xs text-muted-foreground">{detail}</div>}
    </div>
  );
}

function PeriodTiles({ data }: { data: StatsDto }) {
  const t = data.totals;
  const bot = t.menuReplies + t.aiReplies + t.aiFallbacks + t.handoffs + t.nonTextNotices;
  const human = t.agentDashboard + t.agentPhone;
  return (
    <section>
      <SectionTitle>Last {data.days} days</SectionTitle>
      <div className="grid grid-cols-2 gap-3 lg:grid-cols-3">
        <Tile
          label="Customer messages"
          value={t.incoming}
          detail={t.incomingNonText > 0 ? `${formatNumber(t.incomingNonText)} photos, voice notes or files` : undefined}
        />
        <Tile label="Customers who wrote" value={t.activeContacts} detail={`${formatNumber(t.newContacts)} new`} />
        <Tile
          label="Bot replies"
          value={bot}
          detail={`${formatNumber(t.menuReplies)} menu · ${formatNumber(t.aiReplies)} AI`}
        />
        <Tile
          label="Human replies"
          value={human}
          detail={`${formatNumber(t.agentDashboard)} from dashboard · ${formatNumber(t.agentPhone)} from phone`}
        />
        <Tile
          label="Handed to a human"
          value={t.handoffs}
          detail={
            t.aiFallbacks > 0
              ? `AI could not answer ${formatNumber(t.aiFallbacks)} ${t.aiFallbacks === 1 ? 'time' : 'times'}`
              : 'AI answered every question'
          }
        />
        <Tile
          label="Failed sends"
          value={t.failedSends}
          warn={t.failedSends > 0}
          detail={t.failedSends > 0 ? 'Shown in red in the inbox' : 'Every reply was delivered to WhatsApp'}
        />
      </div>
    </section>
  );
}

function DailyCard({ data }: { data: StatsDto }) {
  const [view, setView] = useState<'chart' | 'table'>('chart');
  const series: Series[] = SERIES.map((s) => ({ ...s, values: data.series.map((d) => d[s.key]) }));
  const empty = series.every((s) => s.values.every((v) => v === 0));

  return (
    <section className="rounded-lg border bg-card p-4">
      <div className="mb-3 flex flex-wrap items-start justify-between gap-3">
        <div>
          <h2 className="font-medium">Messages per day</h2>
          <p className="text-xs text-muted-foreground">Bot replies include menus, AI answers, handoff and fallback messages.</p>
        </div>
        <div role="group" aria-label="View" className="inline-flex rounded-md border p-0.5">
          {(['chart', 'table'] as const).map((v) => (
            <button
              key={v}
              type="button"
              aria-pressed={view === v}
              onClick={() => setView(v)}
              className={cn(
                'rounded-[5px] px-2.5 py-0.5 text-xs outline-none focus-visible:ring-[3px] focus-visible:ring-ring/50',
                view === v ? 'bg-secondary font-medium text-foreground' : 'text-muted-foreground hover:text-foreground',
              )}
            >
              {v === 'chart' ? 'Chart' : 'Table'}
            </button>
          ))}
        </div>
      </div>

      {empty ? (
        <p className="py-16 text-center text-sm text-muted-foreground">No messages in the last {data.days} days.</p>
      ) : view === 'chart' ? (
        <>
          <div className="mb-2">
            <ChartLegend series={series} />
          </div>
          <DailyChart days={data.series.map((d) => d.day)} series={series} />
        </>
      ) : (
        <div className="max-h-96 overflow-auto rounded-md border">
          <Table>
            <TableHeader className="sticky top-0 bg-card">
              <TableRow>
                <TableHead className="pl-3">Day</TableHead>
                {SERIES.map((s) => (
                  <TableHead key={s.key} className="text-right">
                    {s.label}
                  </TableHead>
                ))}
              </TableRow>
            </TableHeader>
            <TableBody>
              {[...data.series].reverse().map((d) => (
                <TableRow key={d.day}>
                  <TableCell className="pl-3">{tableDay.format(new Date(`${d.day}T00:00:00Z`))}</TableCell>
                  {SERIES.map((s) => (
                    <TableCell key={s.key} className="text-right tabular-nums">
                      {formatNumber(d[s.key])}
                    </TableCell>
                  ))}
                </TableRow>
              ))}
            </TableBody>
          </Table>
        </div>
      )}
    </section>
  );
}
