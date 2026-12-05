import { useQuery, useQueryClient } from '@tanstack/react-query';
import { useCallback } from 'react';
import { Navigate, useLocation } from 'react-router';
import { api, ApiError } from './api';
import type { Me, Role } from './types';
import { FullPageLoader } from '@/components/FullPageLoader';

export const ME_KEY = ['me'] as const;

/** Current session, or null when logged out. */
export function useMe() {
  return useQuery({
    queryKey: ME_KEY,
    queryFn: async (): Promise<Me | null> => {
      try {
        return await api<Me>('/api/auth/me');
      } catch (err) {
        if (err instanceof ApiError && err.status === 401) return null;
        throw err;
      }
    },
    staleTime: 5 * 60_000,
  });
}

/** For pages inside <RequireAuth>, where the session is known to exist. */
export function useSession(): Me {
  const { data } = useMe();
  if (!data) throw new Error('useSession() used outside <RequireAuth>');
  return data;
}

export function useLogout() {
  const qc = useQueryClient();
  return useCallback(async () => {
    try {
      await api('/api/auth/logout', { method: 'POST' });
    } finally {
      qc.clear();
      qc.setQueryData(ME_KEY, null);
    }
  }, [qc]);
}

/** Where each role lands after login. */
export function homePath(me: Me): string {
  if (me.user.role === 'superadmin') return '/clients';
  return '/inbox';
}

export function RequireAuth({ children, roles }: { children: React.ReactNode; roles?: Role[] }) {
  const { data, isPending, isError, error, refetch } = useMe();
  const location = useLocation();

  if (isPending) return <FullPageLoader />;
  if (isError) return <FullPageLoader error={(error as Error).message} onRetry={() => void refetch()} />;
  if (!data) return <Navigate to="/login" replace state={{ from: location.pathname + location.search }} />;
  if (roles && !roles.includes(data.user.role)) return <Navigate to={homePath(data)} replace />;
  return <>{children}</>;
}
