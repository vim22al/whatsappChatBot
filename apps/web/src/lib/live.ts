import { useQueryClient } from '@tanstack/react-query';
import { useEffect, useState } from 'react';
import { ME_KEY } from './auth';

export type LiveStatus = 'connecting' | 'live' | 'offline';

const FLUSH_MS = 250;
const RETRY_MS = 5000;

/**
 * Live inbox: listens to the server's event stream for one client and refreshes the conversation
 * list and the open chat when something changes. Bursts of events are folded into one refresh.
 */
export function useLiveEvents(clientId: string | undefined): LiveStatus {
  const qc = useQueryClient();
  const [status, setStatus] = useState<LiveStatus>('connecting');
  const [attempt, setAttempt] = useState(0);

  useEffect(() => {
    if (!clientId) return;
    const contacts = new Set<string>();
    let listChanged = false;
    let timer: ReturnType<typeof setTimeout> | null = null;
    let retry: ReturnType<typeof setTimeout> | null = null;

    const flush = () => {
      timer = null;
      if (listChanged) void qc.invalidateQueries({ queryKey: ['conversations', clientId] });
      for (const id of contacts) {
        void qc.invalidateQueries({ queryKey: ['messages', id] });
        void qc.invalidateQueries({ queryKey: ['contact', id] });
      }
      contacts.clear();
      listChanged = false;
    };
    const schedule = (contactId?: string) => {
      listChanged = true;
      if (contactId) contacts.add(contactId);
      timer ??= setTimeout(flush, FLUSH_MS);
    };
    const contactIdOf = (e: Event) => {
      try {
        return (JSON.parse((e as MessageEvent<string>).data) as { contactId?: string }).contactId;
      } catch {
        return undefined;
      }
    };

    setStatus('connecting');
    const es = new EventSource(`/api/clients/${clientId}/events`);
    es.addEventListener('ready', () => {
      setStatus('live');
      // Catch up on anything missed while disconnected
      void qc.invalidateQueries({ queryKey: ['conversations', clientId] });
      void qc.invalidateQueries({ queryKey: ['messages'] });
    });
    es.addEventListener('message', (e) => schedule(contactIdOf(e)));
    es.addEventListener('contact', (e) => schedule(contactIdOf(e)));
    es.addEventListener('logout', () => {
      es.close();
      qc.setQueryData(ME_KEY, null);
    });
    es.onerror = () => {
      if (es.readyState === EventSource.CLOSED) {
        // Refused (e.g. 401 after the session ended): check the session, then try again later.
        setStatus('offline');
        void qc.invalidateQueries({ queryKey: ME_KEY });
        retry = setTimeout(() => setAttempt((a) => a + 1), RETRY_MS);
      } else {
        setStatus('connecting');
      }
    };

    return () => {
      es.close();
      if (timer) clearTimeout(timer);
      if (retry) clearTimeout(retry);
    };
  }, [clientId, qc, attempt]);

  return status;
}
