import { useMutation, useQueryClient } from '@tanstack/react-query';
import { Loader2Icon, Trash2Icon } from 'lucide-react';
import { useState } from 'react';
import { toast } from 'sonner';
import { TagInput } from '@/components/TagInput';
import { Button } from '@/components/ui/button';
import { Label } from '@/components/ui/label';
import { Textarea } from '@/components/ui/textarea';
import { api, errorMessage } from '@/lib/api';
import { formatDateTime, formatPhone } from '@/lib/format';
import type { ContactDetail, ContactDto, NoteDto } from '@/lib/types';

/** Contact facts, tags and internal notes (never sent to the customer). */
export function ContactDetails({ detail }: { detail: ContactDetail }) {
  const qc = useQueryClient();
  const { contact, notes } = detail;
  const key = ['contact', contact.id];
  const [note, setNote] = useState('');

  const updateContact = (c: ContactDto) => {
    qc.setQueryData<ContactDetail>(key, (d) => (d ? { ...d, contact: c } : d));
    void qc.invalidateQueries({ queryKey: ['conversations', contact.clientId] });
  };

  const saveTags = useMutation({
    mutationFn: (tags: string[]) => api<{ contact: ContactDto }>(`/api/contacts/${contact.id}`, { method: 'PATCH', body: { tags } }),
    onSuccess: (res) => updateContact(res.contact),
    onError: (err) => toast.error(errorMessage(err)),
  });

  const addNote = useMutation({
    mutationFn: (text: string) => api<{ note: NoteDto }>(`/api/contacts/${contact.id}/notes`, { method: 'POST', body: { text } }),
    onSuccess: (res) => {
      setNote('');
      qc.setQueryData<ContactDetail>(key, (d) => (d ? { ...d, notes: [res.note, ...d.notes] } : d));
    },
    onError: (err) => toast.error(errorMessage(err)),
  });

  const deleteNote = useMutation({
    mutationFn: (id: string) => api(`/api/contacts/${contact.id}/notes/${id}`, { method: 'DELETE' }),
    onSuccess: (_res, id) => qc.setQueryData<ContactDetail>(key, (d) => (d ? { ...d, notes: d.notes.filter((n) => n.id !== id) } : d)),
    onError: (err) => toast.error(errorMessage(err)),
  });

  return (
    <div className="space-y-6 p-4">
      <dl className="grid grid-cols-[auto_1fr] gap-x-3 gap-y-1.5 text-sm">
        <dt className="text-muted-foreground">Phone</dt>
        <dd className="break-all">{formatPhone(contact.phone) || '—'}</dd>
        <dt className="text-muted-foreground">WhatsApp ID</dt>
        <dd className="font-mono text-xs break-all">{contact.jid}</dd>
        <dt className="text-muted-foreground">First message</dt>
        <dd>{formatDateTime(contact.firstSeenAt)}</dd>
        <dt className="text-muted-foreground">Last seen</dt>
        <dd>{formatDateTime(contact.lastSeenAt)}</dd>
        {contact.paused && (
          <>
            <dt className="text-muted-foreground">Bot paused until</dt>
            <dd>{formatDateTime(contact.botPausedUntil)}</dd>
          </>
        )}
      </dl>

      <div className="space-y-1.5">
        <Label htmlFor="contact-tags">Tags</Label>
        <TagInput
          id="contact-tags"
          value={contact.tags}
          onChange={(tags) => saveTags.mutate(tags)}
          placeholder="vip, follow up…"
          maxTags={20}
        />
        <p className="text-xs text-muted-foreground">Saved right away. Search finds chats by tag.</p>
      </div>

      <div className="space-y-2">
        <Label htmlFor="new-note">Notes</Label>
        <p className="-mt-1 text-xs text-muted-foreground">Only your team sees notes. They are never sent to the customer.</p>
        <form
          className="space-y-2"
          onSubmit={(e) => {
            e.preventDefault();
            if (note.trim()) addNote.mutate(note.trim());
          }}
        >
          <Textarea id="new-note" rows={3} maxLength={2000} value={note} onChange={(e) => setNote(e.target.value)} placeholder="Add a note" />
          <Button type="submit" size="sm" variant="outline" disabled={!note.trim() || addNote.isPending}>
            {addNote.isPending && <Loader2Icon className="animate-spin" />}
            Add note
          </Button>
        </form>
        {notes.length === 0 ? (
          <p className="text-xs text-muted-foreground">No notes yet.</p>
        ) : (
          <ul className="space-y-2">
            {notes.map((n) => (
              <li key={n.id} className="rounded-md border bg-card p-2.5 text-sm">
                <p className="whitespace-pre-wrap break-words">{n.text}</p>
                <div className="mt-1.5 flex items-center justify-between gap-2 text-[11px] text-muted-foreground">
                  <span className="truncate">
                    {n.author ?? 'Deleted user'} · {formatDateTime(n.createdAt)}
                  </span>
                  {n.canDelete && (
                    <Button
                      variant="ghost"
                      size="icon-xs"
                      aria-label="Delete note"
                      className="hover:text-destructive"
                      disabled={deleteNote.isPending}
                      onClick={() => {
                        if (window.confirm('Delete this note?')) deleteNote.mutate(n.id);
                      }}
                    >
                      <Trash2Icon />
                    </Button>
                  )}
                </div>
              </li>
            ))}
          </ul>
        )}
      </div>
    </div>
  );
}
