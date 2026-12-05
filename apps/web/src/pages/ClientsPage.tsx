import { useQuery } from '@tanstack/react-query';
import { BotIcon, Building2Icon, PlusIcon } from 'lucide-react';
import { Link } from 'react-router';
import { PageHeader } from '@/components/PageHeader';
import { StatusBadge } from '@/components/StatusBadge';
import { Button } from '@/components/ui/button';
import { Skeleton } from '@/components/ui/skeleton';
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from '@/components/ui/table';
import { api } from '@/lib/api';
import { usePageTitle } from '@/lib/hooks';
import type { ClientDto } from '@/lib/types';

export const CLIENTS_KEY = ['clients'] as const;

/** All clients. Only a superadmin may list them: pass enabled=false for other roles. */
export function useClients(enabled = true) {
  return useQuery({
    queryKey: CLIENTS_KEY,
    queryFn: async () => (await api<{ clients: ClientDto[] }>('/api/clients')).clients,
    enabled,
  });
}

function ClientBadges({ c }: { c: ClientDto }) {
  return (
    <div className="flex flex-wrap gap-1.5">
      {!c.isActive && <StatusBadge tone="muted">Disabled</StatusBadge>}
      {c.isActive && (c.botEnabled ? <StatusBadge tone="success">Bot on</StatusBadge> : <StatusBadge tone="warning">Bot off</StatusBadge>)}
      {!c.hasApiKey && <StatusBadge tone="danger">No API key</StatusBadge>}
    </div>
  );
}

export function ClientsPage() {
  usePageTitle('Clients');
  const { data: clients, isPending, isError, error, refetch } = useClients();

  const newButton = (
    <Button asChild>
      <Link to="/clients/new">
        <PlusIcon />
        New client
      </Link>
    </Button>
  );

  return (
    <>
      <PageHeader
        title="Clients"
        description="Each client is one WhatsApp number (Evolution instance) with its own bot."
        actions={clients && clients.length > 0 ? newButton : undefined}
      />

      {isPending && (
        <div className="space-y-2">
          <Skeleton className="h-14 w-full" />
          <Skeleton className="h-14 w-full" />
        </div>
      )}

      {isError && (
        <div className="rounded-lg border p-6 text-center text-sm">
          <p className="text-destructive">{(error as Error).message}</p>
          <Button variant="outline" size="sm" className="mt-3" onClick={() => void refetch()}>
            Try again
          </Button>
        </div>
      )}

      {clients && clients.length === 0 && (
        <div className="flex flex-col items-center rounded-lg border border-dashed px-6 py-16 text-center">
          <Building2Icon className="mb-3 size-8 text-muted-foreground" />
          <p className="font-medium">No clients yet</p>
          <p className="mb-4 mt-1 max-w-sm text-sm text-muted-foreground">
            Add a client with its Evolution instance to start answering WhatsApp messages.
          </p>
          {newButton}
        </div>
      )}

      {clients && clients.length > 0 && (
        <>
          {/* Desktop table */}
          <div className="hidden rounded-lg border bg-card md:block">
            <Table>
              <TableHeader>
                <TableRow>
                  <TableHead className="pl-4">Client</TableHead>
                  <TableHead>Instance</TableHead>
                  <TableHead>Status</TableHead>
                  <TableHead className="pr-4 text-right">
                    <span className="sr-only">Actions</span>
                  </TableHead>
                </TableRow>
              </TableHeader>
              <TableBody>
                {clients.map((c) => (
                  <TableRow key={c.id}>
                    <TableCell className="pl-4">
                      <Link to={`/clients/${c.id}`} className="font-medium hover:underline">
                        {c.name}
                      </Link>
                      <div className="font-mono text-xs text-muted-foreground">{c.slug}</div>
                    </TableCell>
                    <TableCell>
                      <div>{c.instanceName}</div>
                      <div className="text-xs text-muted-foreground">{c.evolutionUrl.replace(/^https?:\/\//, '')}</div>
                    </TableCell>
                    <TableCell>
                      <ClientBadges c={c} />
                    </TableCell>
                    <TableCell className="pr-4 text-right">
                      <div className="flex justify-end gap-2">
                        <Button asChild variant="outline" size="sm">
                          <Link to={`/clients/${c.id}/bot`}>
                            <BotIcon />
                            Bot settings
                          </Link>
                        </Button>
                        <Button asChild variant="ghost" size="sm">
                          <Link to={`/clients/${c.id}`}>Edit</Link>
                        </Button>
                      </div>
                    </TableCell>
                  </TableRow>
                ))}
              </TableBody>
            </Table>
          </div>

          {/* Mobile cards */}
          <ul className="space-y-3 md:hidden">
            {clients.map((c) => (
              <li key={c.id} className="rounded-lg border bg-card p-4">
                <div className="flex items-start justify-between gap-3">
                  <div className="min-w-0">
                    <div className="font-medium">{c.name}</div>
                    <div className="text-xs text-muted-foreground">Instance: {c.instanceName}</div>
                  </div>
                  <ClientBadges c={c} />
                </div>
                <div className="mt-3 flex gap-2">
                  <Button asChild variant="outline" size="sm" className="flex-1">
                    <Link to={`/clients/${c.id}/bot`}>
                      <BotIcon />
                      Bot settings
                    </Link>
                  </Button>
                  <Button asChild variant="outline" size="sm" className="flex-1">
                    <Link to={`/clients/${c.id}`}>Edit</Link>
                  </Button>
                </div>
              </li>
            ))}
          </ul>
        </>
      )}
    </>
  );
}
