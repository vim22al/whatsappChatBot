import { Navigate, Route, Routes, useParams } from 'react-router';
import { AppLayout } from '@/components/AppLayout';
import { FullPageLoader } from '@/components/FullPageLoader';
import { homePath, RequireAuth, useMe, useSession } from '@/lib/auth';
import { ScopeRedirect } from '@/lib/scope';
import type { Role } from '@/lib/types';
import { BotSettingsPage } from '@/pages/BotSettingsPage';
import { ClientFormPage } from '@/pages/ClientFormPage';
import { ClientsPage } from '@/pages/ClientsPage';
import { ContactsPage } from '@/pages/ContactsPage';
import { InboxPage } from '@/pages/InboxPage';
import { LoginPage } from '@/pages/LoginPage';
import { NotFoundPage } from '@/pages/NotFoundPage';
import { StatsPage } from '@/pages/StatsPage';

function Home() {
  const { data, isPending } = useMe();
  if (isPending) return <FullPageLoader />;
  return <Navigate to={data ? homePath(data) : '/login'} replace />;
}

/** A page of one client: superadmin sees every client; others only their own, with an allowed role. */
function ClientRoute({ roles, children }: { roles: Role[]; children: React.ReactNode }) {
  const me = useSession();
  const { id } = useParams<{ id: string }>();
  const { role, clientId } = me.user;
  if (role !== 'superadmin' && (!roles.includes(role) || clientId !== id)) return <Navigate to={homePath(me)} replace />;
  return <>{children}</>;
}

export function App() {
  return (
    <Routes>
      <Route path="/login" element={<LoginPage />} />
      <Route path="/" element={<Home />} />
      <Route
        element={
          <RequireAuth>
            <AppLayout />
          </RequireAuth>
        }
      >
        <Route
          path="/clients"
          element={
            <RequireAuth roles={['superadmin']}>
              <ClientsPage />
            </RequireAuth>
          }
        />
        <Route
          path="/clients/new"
          element={
            <RequireAuth roles={['superadmin']}>
              <ClientFormPage />
            </RequireAuth>
          }
        />
        <Route
          path="/clients/:id"
          element={
            <RequireAuth roles={['superadmin']}>
              <ClientFormPage />
            </RequireAuth>
          }
        />
        <Route
          path="/clients/:id/bot"
          element={
            <ClientRoute roles={['client_admin']}>
              <BotSettingsPage />
            </ClientRoute>
          }
        />
        <Route
          path="/clients/:id/inbox/:contactId?"
          element={
            <ClientRoute roles={['client_admin', 'agent']}>
              <InboxPage />
            </ClientRoute>
          }
        />
        <Route
          path="/clients/:id/contacts"
          element={
            <ClientRoute roles={['client_admin']}>
              <ContactsPage />
            </ClientRoute>
          }
        />
        <Route
          path="/clients/:id/stats"
          element={
            <ClientRoute roles={['client_admin']}>
              <StatsPage />
            </ClientRoute>
          }
        />
        <Route path="/inbox" element={<ScopeRedirect section="inbox" />} />
        <Route
          path="/contacts"
          element={
            <RequireAuth roles={['superadmin', 'client_admin']}>
              <ScopeRedirect section="contacts" />
            </RequireAuth>
          }
        />
        <Route
          path="/stats"
          element={
            <RequireAuth roles={['superadmin', 'client_admin']}>
              <ScopeRedirect section="stats" />
            </RequireAuth>
          }
        />
        <Route path="*" element={<NotFoundPage />} />
      </Route>
    </Routes>
  );
}
