import { BarChart3Icon, BotIcon, Building2Icon, ContactIcon, InboxIcon, LogOutIcon, MenuIcon } from 'lucide-react';
import { useState } from 'react';
import { Link, Outlet, useLocation, useNavigate } from 'react-router';
import { toast } from 'sonner';
import { Logo } from '@/components/Logo';
import { Alert, AlertDescription } from '@/components/ui/alert';
import { Button } from '@/components/ui/button';
import { Sheet, SheetContent, SheetDescription, SheetHeader, SheetTitle } from '@/components/ui/sheet';
import { errorMessage } from '@/lib/api';
import { useLogout, useSession } from '@/lib/auth';
import type { Me } from '@/lib/types';
import { cn } from '@/lib/utils';

const ROLE_LABEL: Record<Me['user']['role'], string> = {
  superadmin: 'Super admin',
  client_admin: 'Client admin',
  agent: 'Agent',
};

interface NavItem {
  to: string;
  label: string;
  icon: React.ComponentType<{ className?: string }>;
  /** Is the current path inside this section? */
  match: (path: string) => boolean;
}

const inSection = (name: string) => (path: string) => new RegExp(`^(/clients/[^/]+)?/${name}(/|$)`).test(path);

function navItems(me: Me): NavItem[] {
  const { role, clientId } = me.user;
  const items: NavItem[] = [];
  if (role === 'superadmin') {
    items.push({
      to: '/clients',
      label: 'Clients',
      icon: Building2Icon,
      match: (p) => p.startsWith('/clients') && !/\/(inbox|contacts|stats)(\/|$)/.test(p),
    });
  }
  items.push({ to: '/inbox', label: 'Inbox', icon: InboxIcon, match: inSection('inbox') });
  if (role !== 'agent') {
    items.push({ to: '/contacts', label: 'Contacts', icon: ContactIcon, match: inSection('contacts') });
    items.push({ to: '/stats', label: 'Stats', icon: BarChart3Icon, match: inSection('stats') });
  }
  if (role === 'client_admin' && clientId) {
    items.push({ to: `/clients/${clientId}/bot`, label: 'Bot settings', icon: BotIcon, match: inSection('bot') });
  }
  return items;
}

function SidebarContent({ me, onNavigate }: { me: Me; onNavigate?: () => void }) {
  const logout = useLogout();
  const navigate = useNavigate();
  const { pathname } = useLocation();

  async function handleLogout() {
    try {
      await logout();
    } catch (err) {
      toast.error(errorMessage(err));
    }
    navigate('/login', { replace: true });
  }

  return (
    <div className="flex h-full flex-col">
      <div className="flex h-14 items-center gap-2.5 px-4">
        <Logo className="size-7" />
        <div className="leading-tight">
          <div className="text-sm font-semibold">AVP WhatsApp Bot</div>
          {me.client && <div className="text-xs text-sidebar-muted">{me.client.name}</div>}
        </div>
      </div>

      <nav className="flex-1 space-y-1 px-2 py-3" aria-label="Main">
        {navItems(me).map((item) => {
          const active = item.match(pathname);
          return (
            <Link
              key={item.to}
              to={item.to}
              onClick={onNavigate}
              aria-current={active ? 'page' : undefined}
              className={cn(
                'flex items-center gap-2.5 rounded-md px-3 py-2 text-sm font-medium text-sidebar-muted transition-colors hover:bg-sidebar-accent hover:text-sidebar-foreground',
                active && 'bg-sidebar-accent text-sidebar-foreground',
              )}
            >
              <item.icon className="size-4" />
              {item.label}
            </Link>
          );
        })}
      </nav>

      <div className="border-t border-white/10 p-3">
        <div className="mb-2 px-1">
          <div className="truncate text-sm" title={me.user.email}>
            {me.user.email}
          </div>
          <div className="text-xs text-sidebar-muted">{ROLE_LABEL[me.user.role]}</div>
        </div>
        <Button
          variant="ghost"
          size="sm"
          className="w-full justify-start text-sidebar-muted hover:bg-sidebar-accent hover:text-sidebar-foreground"
          onClick={() => void handleLogout()}
        >
          <LogOutIcon />
          Log out
        </Button>
      </div>
    </div>
  );
}

function AppBanners({ me, compact }: { me: Me; compact?: boolean }) {
  if (me.user.role === 'agent') return null;
  if (compact) {
    const notes = [
      me.app.dryRun && 'Dry-run mode: nothing is sent to WhatsApp',
      me.app.aiMissing.length > 0 && `AI not set up for ${me.app.aiMissing.join(', ')}: questions get the fallback reply`,
    ].filter(Boolean);
    if (notes.length === 0) return null;
    return (
      <div className="border-b border-warning/40 bg-warning/10 px-4 py-1.5 text-xs text-foreground">{notes.join(' · ')}</div>
    );
  }
  return (
    <>
      {me.app.dryRun && (
        <Alert className="mb-4 border-warning/50 bg-warning/10">
          <AlertDescription className="text-foreground">
            <span>
              <strong>Dry-run mode.</strong> Replies are logged and saved, but nothing is sent to WhatsApp
              (EVOLUTION_DRY_RUN=true).
            </span>
          </AlertDescription>
        </Alert>
      )}
      {me.app.aiMissing.length > 0 && (
        <Alert className="mb-4 border-warning/50 bg-warning/10">
          <AlertDescription className="text-foreground">
            <span>
              <strong>AI is not set up for {me.app.aiMissing.join(', ')}.</strong> Questions get the fallback reply until
              {me.user.role === 'superadmin'
                ? ' a provider and API key are added (Clients, then the client, AI section).'
                : ' your administrator adds an AI provider and key.'}
            </span>
          </AlertDescription>
        </Alert>
      )}
    </>
  );
}

export function AppLayout() {
  const me = useSession();
  const [open, setOpen] = useState(false);
  // The inbox uses the whole screen height (list + chat side by side)
  const fullHeight = /\/inbox(\/|$)/.test(useLocation().pathname);

  return (
    <div className="min-h-dvh lg:pl-60">
      {/* Desktop sidebar */}
      <aside className="fixed inset-y-0 left-0 hidden w-60 bg-sidebar text-sidebar-foreground lg:block">
        <SidebarContent me={me} />
      </aside>

      {/* Mobile top bar + drawer */}
      <header className="sticky top-0 z-30 flex h-14 items-center gap-3 border-b bg-background/95 px-4 backdrop-blur lg:hidden">
        <Button variant="ghost" size="icon" aria-label="Open menu" onClick={() => setOpen(true)}>
          <MenuIcon />
        </Button>
        <Logo className="size-6" />
        <span className="text-sm font-semibold">AVP WhatsApp Bot</span>
      </header>
      <Sheet open={open} onOpenChange={setOpen}>
        <SheetContent side="left" className="w-64 border-none bg-sidebar p-0 text-sidebar-foreground [&>button]:text-sidebar-foreground">
          <SheetHeader className="sr-only">
            <SheetTitle>Menu</SheetTitle>
            <SheetDescription>Main navigation</SheetDescription>
          </SheetHeader>
          <SidebarContent me={me} onNavigate={() => setOpen(false)} />
        </SheetContent>
      </Sheet>

      {fullHeight ? (
        <main className="flex h-[calc(100dvh-3.5rem)] min-h-0 flex-col lg:h-dvh">
          <AppBanners me={me} compact />
          <Outlet />
        </main>
      ) : (
        <main className="mx-auto w-full max-w-6xl px-4 py-6 sm:px-6 lg:px-8 lg:py-8">
          <AppBanners me={me} />
          <Outlet />
        </main>
      )}
    </div>
  );
}
