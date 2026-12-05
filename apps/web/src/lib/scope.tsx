import { Building2Icon } from 'lucide-react';
import { useEffect } from 'react';
import { Link, Navigate, useLocation, useNavigate } from 'react-router';
import { Button } from '@/components/ui/button';
import { Skeleton } from '@/components/ui/skeleton';
import { useSession } from '@/lib/auth';
import { useClients } from '@/pages/ClientsPage';

export type Section = 'inbox' | 'contacts' | 'stats';

const LAST_CLIENT_KEY = 'avp.lastClientId';

function lastClientId(): string | null {
  try {
    return localStorage.getItem(LAST_CLIENT_KEY);
  } catch {
    return null;
  }
}

/** The superadmin's last opened client, so /inbox etc. return to it. */
export function useRememberClient(clientId: string | undefined): void {
  useEffect(() => {
    if (!clientId) return;
    try {
      localStorage.setItem(LAST_CLIENT_KEY, clientId);
    } catch {
      // private mode: nothing to remember
    }
  }, [clientId]);
}

/** /inbox, /contacts, /stats -> the same page of the user's client (or the superadmin's last client). */
export function ScopeRedirect({ section }: { section: Section }) {
  const me = useSession();
  const { data: clients, isPending, isError, error } = useClients(me.user.role === 'superadmin');
  const { search } = useLocation(); // keep ?q=, ?filter=, ?days=

  if (me.user.clientId) return <Navigate to={`/clients/${me.user.clientId}/${section}${search}`} replace />;
  if (isPending) return <Skeleton className="h-40 w-full" />;
  if (isError) return <p className="text-sm text-destructive">{(error as Error).message}</p>;
  if (clients.length === 0) {
    return (
      <div className="flex flex-col items-center rounded-lg border border-dashed px-6 py-16 text-center">
        <Building2Icon className="mb-3 size-8 text-muted-foreground" />
        <p className="font-medium">No clients yet</p>
        <p className="mb-4 mt-1 text-sm text-muted-foreground">Add a client first; its chats show up here.</p>
        <Button asChild>
          <Link to="/clients/new">New client</Link>
        </Button>
      </div>
    );
  }
  const last = lastClientId();
  const target = clients.find((c) => c.id === last) ?? clients[0]!;
  return <Navigate to={`/clients/${target.id}/${section}${search}`} replace />;
}

/** Superadmin only: jump to the same page of another client. */
export function ClientSwitcher({ clientId, section, className }: { clientId: string; section: Section; className?: string }) {
  const me = useSession();
  const navigate = useNavigate();
  const { data: clients } = useClients(me.user.role === 'superadmin');
  if (me.user.role !== 'superadmin' || !clients || clients.length < 2) return null;
  return (
    <select
      aria-label="Client"
      value={clientId}
      onChange={(e) => navigate(`/clients/${e.target.value}/${section}`)}
      className={
        'h-8 max-w-48 truncate rounded-md border border-input bg-background px-2 text-sm shadow-xs outline-none focus-visible:border-ring focus-visible:ring-[3px] focus-visible:ring-ring/50 ' +
        (className ?? '')
      }
    >
      {clients.map((c) => (
        <option key={c.id} value={c.id}>
          {c.name}
        </option>
      ))}
    </select>
  );
}

/** Name of a client for headers (from the cached clients list). */
export function useClientName(clientId: string | undefined): string | undefined {
  const me = useSession();
  const { data: clients } = useClients(me.user.role === 'superadmin');
  if (me.client && me.client.id === clientId) return me.client.name;
  return clients?.find((c) => c.id === clientId)?.name;
}
