import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import {
  BotIcon,
  CheckCircle2Icon,
  CopyIcon,
  EyeIcon,
  EyeOffIcon,
  Loader2Icon,
  PlugZapIcon,
  WebhookIcon,
  XCircleIcon,
} from 'lucide-react';
import { useMemo, useState } from 'react';
import { Link, useNavigate, useParams } from 'react-router';
import { toast } from 'sonner';
import { Field, SwitchField } from '@/components/Field';
import { PageHeader } from '@/components/PageHeader';
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from '@/components/ui/alert-dialog';
import { Alert, AlertDescription } from '@/components/ui/alert';
import { Button } from '@/components/ui/button';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card';
import { Input } from '@/components/ui/input';
import { Skeleton } from '@/components/ui/skeleton';
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip';
import { api, ApiError, errorMessage } from '@/lib/api';
import { useSession } from '@/lib/auth';
import { copyText, usePageTitle, useUnsavedChangesWarning } from '@/lib/hooks';
import type { ClientDto, ClientInput, ConnectionResult, SetWebhookResult } from '@/lib/types';
import { CLIENTS_KEY } from './ClientsPage';

const DEFAULT_EVOLUTION_URL = 'https://evo.avptechsolution.com';

const EMPTY: ClientInput = {
  name: '',
  slug: '',
  evolutionUrl: DEFAULT_EVOLUTION_URL,
  instanceName: '',
  apiKey: '',
  adminPhone: '',
  geminiModel: 'gemini-2.5-flash',
  isHealthcare: false,
  botEnabled: true,
  isActive: true,
};

function fromDto(c: ClientDto): ClientInput {
  return {
    name: c.name,
    slug: c.slug,
    evolutionUrl: c.evolutionUrl,
    instanceName: c.instanceName,
    apiKey: '',
    adminPhone: c.adminPhone ?? '',
    geminiModel: c.geminiModel,
    isHealthcare: c.isHealthcare,
    botEnabled: c.botEnabled,
    isActive: c.isActive,
  };
}

function slugify(name: string): string {
  return name
    .toLowerCase()
    .normalize('NFKD')
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 50);
}

export function ClientFormPage() {
  const { id } = useParams<{ id: string }>();
  const isNew = !id;
  const qc = useQueryClient();

  const query = useQuery({
    queryKey: ['client', id],
    queryFn: async () => (await api<{ client: ClientDto }>(`/api/clients/${id}`)).client,
    enabled: !isNew,
  });

  usePageTitle(isNew ? 'New client' : (query.data?.name ?? 'Client'));

  if (!isNew && query.isPending) {
    return (
      <div className="space-y-4">
        <Skeleton className="h-8 w-48" />
        <Skeleton className="h-96 w-full" />
      </div>
    );
  }
  if (!isNew && query.isError) {
    const notFound = query.error instanceof ApiError && query.error.status === 404;
    return (
      <div className="py-16 text-center">
        <p className="font-medium">{notFound ? 'Client not found' : 'Could not load the client'}</p>
        {!notFound && <p className="mt-1 text-sm text-muted-foreground">{query.error.message}</p>}
        <Button asChild variant="outline" className="mt-4">
          <Link to="/clients">Back to clients</Link>
        </Button>
      </div>
    );
  }

  const saved = query.data ?? null;
  return (
    <ClientForm
      // Re-mount with fresh values after every save
      key={saved ? saved.updatedAt : 'new'}
      saved={saved}
      onSaved={(c) => {
        qc.setQueryData(['client', c.id], c);
        void qc.invalidateQueries({ queryKey: CLIENTS_KEY });
      }}
    />
  );
}

function ClientForm({ saved, onSaved }: { saved: ClientDto | null; onSaved: (c: ClientDto) => void }) {
  const navigate = useNavigate();
  const initial = useMemo(() => (saved ? fromDto(saved) : EMPTY), [saved]);
  const [form, setForm] = useState<ClientInput>(initial);
  const [slugTouched, setSlugTouched] = useState(false);
  const [error, setError] = useState<ApiError | Error | null>(null);

  const dirty = JSON.stringify(form) !== JSON.stringify(initial);
  useUnsavedChangesWarning(dirty);

  function set<K extends keyof ClientInput>(key: K, value: ClientInput[K]) {
    setForm((f) => {
      const next = { ...f, [key]: value };
      if (key === 'name' && !saved && !slugTouched) next.slug = slugify(String(value));
      return next;
    });
  }

  const save = useMutation({
    mutationFn: async () => {
      const body: Record<string, unknown> = { ...form };
      if (!form.apiKey) delete body.apiKey;
      if (saved) {
        delete body.slug;
        return (await api<{ client: ClientDto }>(`/api/clients/${saved.id}`, { method: 'PATCH', body })).client;
      }
      return (await api<{ client: ClientDto }>('/api/clients', { method: 'POST', body })).client;
    },
    onMutate: () => setError(null),
    onSuccess: (client) => {
      onSaved(client);
      if (saved) {
        toast.success('Client saved');
      } else {
        toast.success(`${client.name} created`);
        navigate(`/clients/${client.id}`, { replace: true });
      }
    },
    onError: (err) => setError(err),
  });

  const fieldError = (path: string) => (error instanceof ApiError ? error.field(path) : undefined);

  return (
    <>
      <PageHeader
        back={{ to: '/clients', label: 'Clients' }}
        title={saved ? saved.name : 'New client'}
        description={saved ? <span className="font-mono">{saved.slug}</span> : 'Connect a WhatsApp number from Evolution API.'}
        actions={
          saved && (
            <Button asChild variant="outline">
              <Link to={`/clients/${saved.id}/bot`}>
                <BotIcon />
                Bot settings
              </Link>
            </Button>
          )
        }
      />

      <div className="grid gap-6 xl:grid-cols-[minmax(0,1fr)_380px]">
        <form
          className="space-y-6"
          onSubmit={(e) => {
            e.preventDefault();
            save.mutate();
          }}
          noValidate
        >
          <Card>
            <CardHeader>
              <CardTitle>Details</CardTitle>
            </CardHeader>
            <CardContent className="grid gap-4 sm:grid-cols-2">
              <Field id="name" label="Name" error={fieldError('name')} className="sm:col-span-2">
                <Input id="name" value={form.name} onChange={(e) => set('name', e.target.value)} autoFocus={!saved} />
              </Field>
              {!saved && (
                <Field
                  id="slug"
                  label="Slug"
                  error={fieldError('slug')}
                  description="Used in the webhook URL. Cannot be changed later."
                  className="sm:col-span-2"
                >
                  <Input
                    id="slug"
                    className="font-mono"
                    value={form.slug}
                    onChange={(e) => {
                      setSlugTouched(true);
                      set('slug', e.target.value);
                    }}
                  />
                </Field>
              )}
              <Field
                id="adminPhone"
                label="Admin WhatsApp number"
                error={fieldError('adminPhone')}
                description="Optional. Gets an alert when a customer asks for a human. With country code, e.g. 919876543210."
                className="sm:col-span-2"
              >
                <Input
                  id="adminPhone"
                  inputMode="tel"
                  value={form.adminPhone}
                  onChange={(e) => set('adminPhone', e.target.value)}
                />
              </Field>
            </CardContent>
          </Card>

          <Card>
            <CardHeader>
              <CardTitle>Evolution API</CardTitle>
              <CardDescription>The WhatsApp instance this client's bot answers on.</CardDescription>
            </CardHeader>
            <CardContent className="grid gap-4 sm:grid-cols-2">
              <Field
                id="evolutionUrl"
                label="Evolution URL"
                error={fieldError('evolutionUrl')}
                description="Base URL, without /manager."
                className="sm:col-span-2"
              >
                <Input
                  id="evolutionUrl"
                  inputMode="url"
                  value={form.evolutionUrl}
                  onChange={(e) => set('evolutionUrl', e.target.value)}
                />
              </Field>
              <Field
                id="instanceName"
                label="Instance name"
                error={fieldError('instanceName')}
                description="Exactly as in the Evolution manager."
              >
                <Input id="instanceName" value={form.instanceName} onChange={(e) => set('instanceName', e.target.value)} />
              </Field>
              <Field
                id="apiKey"
                label="API key"
                error={fieldError('apiKey')}
                description={
                  saved?.hasApiKey
                    ? 'A key is saved. Leave blank to keep it.'
                    : 'The instance token (or global API key). Stored encrypted.'
                }
              >
                <Input
                  id="apiKey"
                  type="password"
                  autoComplete="off"
                  placeholder={saved?.hasApiKey ? '••••••••  (saved)' : ''}
                  value={form.apiKey}
                  onChange={(e) => set('apiKey', e.target.value)}
                />
              </Field>
            </CardContent>
          </Card>

          <Card>
            <CardHeader>
              <CardTitle>Bot</CardTitle>
            </CardHeader>
            <CardContent className="space-y-3">
              <Field
                id="geminiModel"
                label="Gemini model"
                error={fieldError('geminiModel')}
                description="Default: gemini-2.5-flash"
              >
                <Input
                  id="geminiModel"
                  className="font-mono"
                  value={form.geminiModel}
                  onChange={(e) => set('geminiModel', e.target.value)}
                />
              </Field>
              <SwitchField
                id="isHealthcare"
                label="Healthcare client"
                description="Adds the medical safety rules: no diagnosis or medicines, emergencies go to 108 / 112."
                checked={form.isHealthcare}
                onCheckedChange={(v) => set('isHealthcare', v)}
              />
              <SwitchField
                id="botEnabled"
                label="Bot replies"
                description="When off, messages are saved but the bot does not reply."
                checked={form.botEnabled}
                onCheckedChange={(v) => set('botEnabled', v)}
              />
              <SwitchField
                id="isActive"
                label="Client active"
                description="A disabled client's webhook is ignored and nothing is saved."
                checked={form.isActive}
                onCheckedChange={(v) => set('isActive', v)}
              />
            </CardContent>
          </Card>

          {error && !(error instanceof ApiError && error.details.length > 0) && (
            <Alert variant="destructive">
              <AlertDescription>{error.message}</AlertDescription>
            </Alert>
          )}
          {error instanceof ApiError && error.details.length > 0 && (
            <Alert variant="destructive">
              <AlertDescription>Fix the highlighted fields and save again.</AlertDescription>
            </Alert>
          )}

          <div className="flex justify-end gap-2">
            {saved && dirty && (
              <Button type="button" variant="ghost" onClick={() => setForm(initial)} disabled={save.isPending}>
                Discard changes
              </Button>
            )}
            <Button type="submit" disabled={save.isPending || (!!saved && !dirty)}>
              {save.isPending && <Loader2Icon className="animate-spin" />}
              {saved ? 'Save changes' : 'Create client'}
            </Button>
          </div>
        </form>

        {saved && <ConnectionCard client={saved} dirty={dirty} />}
      </div>
    </>
  );
}

function maskWebhookUrl(url: string): string {
  const i = url.lastIndexOf('/');
  return i > 0 ? `${url.slice(0, i + 1)}${'•'.repeat(12)}` : url;
}

function ConnectionCard({ client, dirty }: { client: ClientDto; dirty: boolean }) {
  const me = useSession();
  const [reveal, setReveal] = useState(false);
  const [confirmOpen, setConfirmOpen] = useState(false);
  const [connection, setConnection] = useState<ConnectionResult | null>(null);
  const [webhookError, setWebhookError] = useState<string | null>(null);

  const test = useMutation({
    mutationFn: () => api<ConnectionResult>(`/api/clients/${client.id}/test-connection`, { method: 'POST' }),
    onMutate: () => setConnection(null),
    onSuccess: setConnection,
    onError: (err) => setConnection({ ok: false, status: null, error: errorMessage(err) }),
  });

  const setWebhook = useMutation({
    mutationFn: () =>
      api<SetWebhookResult>(`/api/clients/${client.id}/set-webhook`, { method: 'POST', body: { confirm: true } }),
    onMutate: () => setWebhookError(null),
    onSuccess: (res) => {
      setConfirmOpen(false);
      if (res.ok) toast.success(`Webhook set on "${client.instanceName}". New messages now come to this app.`);
      else setWebhookError(res.error);
    },
    onError: (err) => {
      setConfirmOpen(false);
      setWebhookError(errorMessage(err));
    },
  });

  const blockedReason = dirty
    ? 'Save your changes first.'
    : !client.hasApiKey
      ? 'Add the API key first.'
      : null;
  const webhookBlocked = blockedReason ?? (me.app.dryRun ? 'Not available in dry-run mode (EVOLUTION_DRY_RUN=true).' : null);

  async function handleCopy() {
    if (await copyText(client.webhookUrl)) toast.success('Webhook URL copied');
    else toast.error('Could not copy. Select the URL and copy it by hand.');
  }

  return (
    <div className="space-y-6">
      <Card>
        <CardHeader>
          <CardTitle>Connection</CardTitle>
          <CardDescription>Check the instance and point its webhook to this app.</CardDescription>
        </CardHeader>
        <CardContent className="space-y-5">
          <div className="space-y-1.5">
            <div className="text-sm font-medium">Webhook URL</div>
            <div className="flex items-center gap-1 rounded-md border bg-muted/50 py-1 pr-1 pl-3">
              <code className="min-w-0 flex-1 truncate text-xs" title={reveal ? client.webhookUrl : undefined}>
                {reveal ? client.webhookUrl : maskWebhookUrl(client.webhookUrl)}
              </code>
              <Tooltip>
                <TooltipTrigger asChild>
                  <Button
                    variant="ghost"
                    size="icon-sm"
                    aria-label={reveal ? 'Hide secret' : 'Show secret'}
                    onClick={() => setReveal((r) => !r)}
                  >
                    {reveal ? <EyeOffIcon /> : <EyeIcon />}
                  </Button>
                </TooltipTrigger>
                <TooltipContent>{reveal ? 'Hide secret' : 'Show secret'}</TooltipContent>
              </Tooltip>
              <Tooltip>
                <TooltipTrigger asChild>
                  <Button variant="ghost" size="icon-sm" aria-label="Copy webhook URL" onClick={() => void handleCopy()}>
                    <CopyIcon />
                  </Button>
                </TooltipTrigger>
                <TooltipContent>Copy</TooltipContent>
              </Tooltip>
            </div>
            <p className="text-xs text-muted-foreground">The last part is a secret. Anyone with this URL can post to the bot.</p>
          </div>

          <div className="space-y-2">
            <Button
              variant="outline"
              className="w-full"
              onClick={() => test.mutate()}
              disabled={test.isPending || blockedReason !== null}
            >
              {test.isPending ? <Loader2Icon className="animate-spin" /> : <PlugZapIcon />}
              Test connection
            </Button>
            {connection && <ConnectionStatus result={connection} />}
          </div>

          <div className="space-y-2">
            <Button
              className="w-full"
              onClick={() => setConfirmOpen(true)}
              disabled={setWebhook.isPending || webhookBlocked !== null}
            >
              {setWebhook.isPending ? <Loader2Icon className="animate-spin" /> : <WebhookIcon />}
              Set webhook
            </Button>
            {webhookBlocked && <p className="text-xs text-muted-foreground">{webhookBlocked}</p>}
            {webhookError && (
              <Alert variant="destructive">
                <AlertDescription>{webhookError}</AlertDescription>
              </Alert>
            )}
          </div>
        </CardContent>
      </Card>

      <AlertDialog open={confirmOpen} onOpenChange={(open) => !setWebhook.isPending && setConfirmOpen(open)}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>Replace the webhook on "{client.instanceName}"?</AlertDialogTitle>
            <AlertDialogDescription asChild>
              <div className="space-y-2">
                <p>
                  This replaces whatever webhook the instance has now (for example an n8n workflow). From then on, every
                  new message goes to this app and the bot replies from here.
                </p>
                <p>Events: MESSAGES_UPSERT only. You can point it back to the old URL in the Evolution manager.</p>
              </div>
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel disabled={setWebhook.isPending}>Cancel</AlertDialogCancel>
            <AlertDialogAction
              disabled={setWebhook.isPending}
              onClick={(e) => {
                e.preventDefault();
                setWebhook.mutate();
              }}
            >
              {setWebhook.isPending && <Loader2Icon className="animate-spin" />}
              Replace webhook
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </div>
  );
}

function ConnectionStatus({ result }: { result: ConnectionResult }) {
  if (!result.ok) {
    return (
      <div className="flex gap-2 rounded-md border border-destructive/30 bg-destructive/5 p-3 text-sm">
        <XCircleIcon className="mt-0.5 size-4 shrink-0 text-destructive" />
        <div className="min-w-0 break-words">
          <div className="font-medium text-destructive">Connection failed{result.status ? ` (${result.status})` : ''}</div>
          <div className="text-muted-foreground">{result.error}</div>
        </div>
      </div>
    );
  }
  const open = result.state === 'open';
  return (
    <div
      className={
        open
          ? 'flex gap-2 rounded-md border border-success/40 bg-success/10 p-3 text-sm'
          : 'flex gap-2 rounded-md border border-warning/50 bg-warning/10 p-3 text-sm'
      }
    >
      {open ? (
        <CheckCircle2Icon className="mt-0.5 size-4 shrink-0 text-success" />
      ) : (
        <XCircleIcon className="mt-0.5 size-4 shrink-0 text-warning" />
      )}
      <div>
        <div className="font-medium">
          {open ? 'Connected' : 'Reached Evolution'} · state: <code>{result.state}</code>
        </div>
        {!open && (
          <div className="text-muted-foreground">WhatsApp is not connected. Scan the QR code in the Evolution manager.</div>
        )}
      </div>
    </div>
  );
}
