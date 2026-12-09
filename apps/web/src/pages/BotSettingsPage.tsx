import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Loader2Icon } from 'lucide-react';
import { lazy, Suspense, useMemo, useState } from 'react';
import { useParams } from 'react-router';
import { toast } from 'sonner';
import { Field, SwitchField } from '@/components/Field';
import { MenuItemsEditor } from '@/components/MenuItemsEditor';
import { PageHeader } from '@/components/PageHeader';
import { TagInput } from '@/components/TagInput';
import { TestChat } from '@/components/TestChat';
import { Alert, AlertDescription } from '@/components/ui/alert';
import { Button } from '@/components/ui/button';
import { Skeleton } from '@/components/ui/skeleton';
import { Tabs, TabsContent, TabsList, TabsTrigger } from '@/components/ui/tabs';
import { Textarea } from '@/components/ui/textarea';
import { api, ApiError } from '@/lib/api';
import { aiProviderLabel } from '@/lib/ai-providers';
import { useSession } from '@/lib/auth';
import { usePageTitle, useUnsavedChangesWarning } from '@/lib/hooks';
import type { BotDto, BotSettings } from '@/lib/types';
import { cn } from '@/lib/utils';

const KB_MAX = 100_000;

// Loaded only when the preview is opened (keeps the main bundle small)
const Markdown = lazy(() => import('react-markdown'));

export function BotSettingsPage() {
  const { id = '' } = useParams<{ id: string }>();
  const qc = useQueryClient();
  const query = useQuery({
    queryKey: ['bot', id],
    queryFn: () => api<BotDto>(`/api/clients/${id}/bot`),
  });

  usePageTitle(query.data ? `Bot settings · ${query.data.name}` : 'Bot settings');

  if (query.isPending) {
    return (
      <div className="space-y-4">
        <Skeleton className="h-8 w-56" />
        <Skeleton className="h-[480px] w-full" />
      </div>
    );
  }
  if (query.isError) {
    const err = query.error;
    const missing = err instanceof ApiError && (err.status === 404 || err.status === 403);
    return (
      <div className="py-16 text-center">
        <p className="font-medium">{missing ? 'Bot settings not found' : 'Could not load the bot settings'}</p>
        {!missing && <p className="mt-1 text-sm text-muted-foreground">{err.message}</p>}
        <Button variant="outline" className="mt-4" onClick={() => void query.refetch()}>
          Try again
        </Button>
      </div>
    );
  }

  return (
    <BotSettingsForm
      // Keyed by client only: a background refetch must not wipe unsaved edits
      key={query.data.clientId}
      bot={query.data}
      onSaved={(bot) => qc.setQueryData(['bot', id], bot)}
    />
  );
}

/** "menuItems.2.reply" -> "Menu item 3 reply" for the error summary. */
function friendlyPath(path: string): string {
  const m = /^menuItems\.(\d+)\.(\w+)$/.exec(path);
  if (m) return `Menu item ${Number(m[1]) + 1} ${m[2]}`;
  const names: Record<string, string> = {
    menuItems: 'Menu items',
    welcomeMenu: 'Welcome menu',
    greetingKeywords: 'Greeting keywords',
    handoffKeywords: 'Handoff keywords',
    handoffReply: 'Handoff reply',
    callbackAskReply: 'Call-back question',
    nonTextReply: 'Non-text reply',
    fallbackReply: 'Fallback reply',
    systemPrompt: 'System prompt',
    knowledgeBase: 'Knowledge base',
  };
  return names[path.split('.')[0] ?? ''] ?? path;
}

function BotSettingsForm({ bot, onSaved }: { bot: BotDto; onSaved: (bot: BotDto) => void }) {
  const me = useSession();
  // The saved settings this draft started from (updated after each save)
  const [base, setBase] = useState<BotSettings>(bot.settings);
  const [draft, setDraft] = useState<BotSettings>(bot.settings);
  const [error, setError] = useState<Error | null>(null);
  const [tab, setTab] = useState('menu');

  const dirty = useMemo(() => JSON.stringify(draft) !== JSON.stringify(base), [draft, base]);
  useUnsavedChangesWarning(dirty);

  function set<K extends keyof BotSettings>(key: K, value: BotSettings[K]) {
    setDraft((d) => ({ ...d, [key]: value }));
  }

  const save = useMutation({
    mutationFn: () => api<BotDto>(`/api/clients/${bot.clientId}/bot`, { method: 'PUT', body: draft }),
    onMutate: () => setError(null),
    onSuccess: (saved) => {
      toast.success('Bot settings saved');
      setBase(saved.settings);
      setDraft(saved.settings);
      onSaved(saved);
    },
    onError: (err) => setError(err),
  });

  const details = error instanceof ApiError ? error.details : [];
  const errorFor = (path: string) => details.find((d) => d.path === path)?.message;
  const tabHasError = (paths: string[]) => details.some((d) => paths.some((p) => d.path === p || d.path.startsWith(`${p}.`)));

  const saveButton = (
    <Button onClick={() => save.mutate()} disabled={!dirty || save.isPending}>
      {save.isPending && <Loader2Icon className="animate-spin" />}
      Save changes
    </Button>
  );

  return (
    <div className={cn(dirty && 'pb-20')}>
      <PageHeader
        back={me.user.role === 'superadmin' ? { to: `/clients/${bot.clientId}`, label: bot.name } : undefined}
        title="Bot settings"
        description={
          <>
            {bot.name} · {aiProviderLabel(bot.aiProvider)} <span className="font-mono">{bot.aiModel}</span>
            {bot.isHealthcare && ' · healthcare safety rules on'}
          </>
        }
        actions={saveButton}
      />

      {error && (
        <Alert variant="destructive" className="mb-4">
          <AlertDescription>
            {details.length > 0 ? (
              <ul className="list-inside list-disc">
                {details.slice(0, 5).map((d) => (
                  <li key={d.path + d.message}>
                    {friendlyPath(d.path)}: {d.message}
                  </li>
                ))}
              </ul>
            ) : (
              error.message
            )}
          </AlertDescription>
        </Alert>
      )}

      <div className="grid gap-6 xl:grid-cols-[minmax(0,1fr)_380px]">
        <div className="min-w-0 space-y-4">
          <SwitchField
            id="botEnabled"
            label="Bot replies on WhatsApp"
            description="When off, messages are still saved in the inbox but the bot stays quiet."
            checked={draft.botEnabled}
            onCheckedChange={(v) => set('botEnabled', v)}
          />

          <Tabs value={tab} onValueChange={setTab}>
            <TabsList className="w-full justify-start overflow-x-auto sm:w-fit">
              <TabTrigger value="menu" error={tabHasError(['welcomeMenu', 'menuItems', 'greetingKeywords'])}>
                Menu
              </TabTrigger>
              <TabTrigger value="replies" error={tabHasError(['handoffKeywords', 'handoffReply', 'callbackAskReply', 'nonTextReply', 'fallbackReply'])}>
                Handoff &amp; replies
              </TabTrigger>
              <TabTrigger value="prompt" error={tabHasError(['systemPrompt'])}>
                AI instructions
              </TabTrigger>
              <TabTrigger value="kb" error={tabHasError(['knowledgeBase'])}>
                Knowledge base
              </TabTrigger>
            </TabsList>

            <TabsContent value="menu" className="mt-4 space-y-6">
              <Field
                id="welcomeMenu"
                label="Welcome menu"
                error={errorFor('welcomeMenu')}
                description={
                  <>
                    Sent when a customer greets the bot. <code className="rounded bg-muted px-1">{'{{menu}}'}</code> becomes
                    the numbered list of menu items below.
                  </>
                }
              >
                <Textarea
                  id="welcomeMenu"
                  rows={9}
                  maxLength={4000}
                  value={draft.welcomeMenu}
                  onChange={(e) => set('welcomeMenu', e.target.value)}
                />
              </Field>

              <div className="space-y-2">
                <div>
                  <h3 className="text-sm font-medium">Menu items</h3>
                  <p className="text-xs text-muted-foreground">
                    A customer who sends just the number gets that reply. Up to 9 items.
                  </p>
                  {errorFor('menuItems') && <p className="text-sm text-destructive">{errorFor('menuItems')}</p>}
                </div>
                <MenuItemsEditor items={draft.menuItems} onChange={(v) => set('menuItems', v)} errorFor={errorFor} />
              </div>

              <Field
                id="greetingKeywords"
                label="Greeting keywords"
                error={errorFor('greetingKeywords')}
                description="The welcome menu is sent when the whole message is one of these. Case, emoji and punctuation are ignored."
              >
                <TagInput
                  id="greetingKeywords"
                  value={draft.greetingKeywords}
                  onChange={(v) => set('greetingKeywords', v)}
                  placeholder="hi, hello, menu…"
                />
              </Field>
            </TabsContent>

            <TabsContent value="replies" className="mt-4 space-y-6">
              <Field
                id="handoffKeywords"
                label="Handoff keywords"
                error={errorFor('handoffKeywords')}
                description="If a message contains one of these words or phrases, the bot hands the chat to a human: it replies once, pauses, and marks the chat “Needs human”. With a call-back question below, it asks for the customer’s details first."
              >
                <TagInput
                  id="handoffKeywords"
                  value={draft.handoffKeywords}
                  onChange={(v) => set('handoffKeywords', v)}
                  placeholder="human, agent, call me…"
                />
              </Field>
              <Field
                id="callbackAskReply"
                label="Call-back question"
                error={errorFor('callbackAskReply')}
                description="Sent first when a customer asks for a call. Their next message is read as their name, hospital / company and problem, which go into the CRM lead and the admin alert; then the handoff reply is sent. Without an answer in 30 minutes the request is saved anyway. Leave empty to hand off at once."
              >
                <Textarea
                  id="callbackAskReply"
                  rows={5}
                  maxLength={2000}
                  placeholder={'Zaroor! 📞 Team aapko call karegi. Kripya ek message mein bhejein:\n1. Aapka naam\n2. Hospital / company ka naam\n3. Aapki problem'}
                  value={draft.callbackAskReply}
                  onChange={(e) => set('callbackAskReply', e.target.value)}
                />
              </Field>
              <Field
                id="handoffReply"
                label="Handoff reply"
                error={errorFor('handoffReply')}
                description="Sent when the chat is handed to a human (after the call-back details, when that question is set)."
              >
                <Textarea
                  id="handoffReply"
                  rows={4}
                  maxLength={2000}
                  value={draft.handoffReply}
                  onChange={(e) => set('handoffReply', e.target.value)}
                />
              </Field>
              <Field
                id="nonTextReply"
                label="Reply to photos, voice notes and stickers"
                error={errorFor('nonTextReply')}
                description="Sent once, until the customer types text."
              >
                <Textarea
                  id="nonTextReply"
                  rows={3}
                  maxLength={2000}
                  value={draft.nonTextReply}
                  onChange={(e) => set('nonTextReply', e.target.value)}
                />
              </Field>
              <Field
                id="fallbackReply"
                label="Fallback reply"
                error={errorFor('fallbackReply')}
                description="Sent when the AI fails or takes longer than 20 seconds."
              >
                <Textarea
                  id="fallbackReply"
                  rows={3}
                  maxLength={2000}
                  value={draft.fallbackReply}
                  onChange={(e) => set('fallbackReply', e.target.value)}
                />
              </Field>
            </TabsContent>

            <TabsContent value="prompt" className="mt-4 space-y-2">
              <Field
                id="systemPrompt"
                label="Instructions for the AI"
                error={errorFor('systemPrompt')}
                description={
                  <>
                    Who the bot is and how it should answer for this client. The global safety rules (customer's language,
                    short WhatsApp replies, knowledge base only
                    {bot.isHealthcare ? ', no diagnosis or medicines, emergencies to 108 / 112' : ''}) are always added and
                    cannot be turned off here.
                  </>
                }
              >
                <Textarea
                  id="systemPrompt"
                  rows={16}
                  maxLength={10_000}
                  value={draft.systemPrompt}
                  onChange={(e) => set('systemPrompt', e.target.value)}
                />
              </Field>
            </TabsContent>

            <TabsContent value="kb" className="mt-4">
              <KnowledgeBaseEditor
                value={draft.knowledgeBase}
                onChange={(v) => set('knowledgeBase', v)}
                error={errorFor('knowledgeBase')}
              />
            </TabsContent>
          </Tabs>
        </div>

        <TestChat
          clientId={bot.clientId}
          settings={draft}
          className="h-[560px] xl:sticky xl:top-6 xl:h-[calc(100dvh-3rem)] xl:max-h-[760px]"
        />
      </div>

      {dirty && (
        <div className="fixed inset-x-0 bottom-0 z-20 border-t bg-background/95 backdrop-blur lg:left-60">
          <div className="mx-auto flex max-w-6xl items-center justify-between gap-3 px-4 py-3 sm:px-6 lg:px-8">
            <span className="text-sm text-muted-foreground">You have unsaved changes</span>
            <div className="flex gap-2">
              <Button
                variant="ghost"
                onClick={() => {
                  setDraft(base);
                  setError(null);
                }}
                disabled={save.isPending}
              >
                Discard
              </Button>
              {saveButton}
            </div>
          </div>
        </div>
      )}
    </div>
  );
}

function TabTrigger({ value, error, children }: { value: string; error: boolean; children: React.ReactNode }) {
  return (
    <TabsTrigger value={value} className="flex-none">
      {children}
      {error && <span className="size-1.5 rounded-full bg-destructive" aria-label="has errors" />}
    </TabsTrigger>
  );
}

function KnowledgeBaseEditor({ value, onChange, error }: { value: string; onChange: (v: string) => void; error?: string }) {
  const [mode, setMode] = useState<'edit' | 'preview'>('edit');
  return (
    <div className="space-y-2">
      <div className="flex flex-wrap items-end justify-between gap-2">
        <div>
          <h3 className="text-sm font-medium">
            <label htmlFor="knowledgeBase">Knowledge base</label>
          </h3>
          <p className="text-xs text-muted-foreground">
            Markdown. The AI answers only from this text; keep facts, prices, timings and links here.
          </p>
        </div>
        <div className="inline-flex rounded-md border p-0.5" role="group" aria-label="Knowledge base view">
          {(['edit', 'preview'] as const).map((m) => (
            <button
              key={m}
              type="button"
              aria-pressed={mode === m}
              onClick={() => setMode(m)}
              className={cn(
                'rounded px-3 py-1 text-sm capitalize transition-colors',
                mode === m ? 'bg-secondary font-medium' : 'text-muted-foreground hover:text-foreground',
              )}
            >
              {m}
            </button>
          ))}
        </div>
      </div>

      {mode === 'edit' ? (
        <Textarea
          id="knowledgeBase"
          rows={24}
          maxLength={KB_MAX}
          className="font-mono text-[13px] leading-relaxed"
          value={value}
          aria-invalid={error ? true : undefined}
          onChange={(e) => onChange(e.target.value)}
        />
      ) : (
        <div className="markdown max-h-[640px] min-h-40 overflow-y-auto rounded-md border bg-card p-4">
          {value.trim() ? (
            <Suspense fallback={<Skeleton className="h-40 w-full" />}>
              <Markdown>{value}</Markdown>
            </Suspense>
          ) : (
            <p className="text-muted-foreground">Nothing to preview yet.</p>
          )}
        </div>
      )}
      <div className="flex justify-between text-xs">
        <span className="text-destructive">{error}</span>
        <span className={cn('text-muted-foreground', value.length > KB_MAX * 0.9 && 'text-warning')}>
          {value.length.toLocaleString()} / {KB_MAX.toLocaleString()} characters
        </span>
      </div>
    </div>
  );
}
