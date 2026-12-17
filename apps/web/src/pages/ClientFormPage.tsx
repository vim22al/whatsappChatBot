import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import {
  BotIcon,
  CheckCircle2Icon,
  CopyIcon,
  EyeIcon,
  EyeOffIcon,
  Loader2Icon,
  PlugZapIcon,
  SparklesIcon,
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
import { AI_PROVIDER_ORDER, AI_PROVIDERS, type AiProvider } from '@/lib/ai-providers';
import { ME_KEY, useSession } from '@/lib/auth';
import { copyText, usePageTitle, useUnsavedChangesWarning } from '@/lib/hooks';
import type {
  AiModelTestResult,
  AiTestResult,
  ClientDto,
  ClientInput,
  ConnectionResult,
  CrmTestResult,
  SetWebhookResult,
} from '@/lib/types';
import { cn } from '@/lib/utils';
import { CLIENTS_KEY } from './ClientsPage';

const DEFAULT_EVOLUTION_URL = 'https://evo.avptechsolution.com';

const EMPTY: ClientInput = {
  name: '',
  slug: '',
  evolutionUrl: DEFAULT_EVOLUTION_URL,
  instanceName: '',
  apiKey: '',
  adminPhone: '',
  aiProvider: 'gemini',
  aiModel: AI_PROVIDERS.gemini.defaultModel,
  aiBackupModel: '',
  aiApiKey: '',
  aiBaseUrl: '',
  isHealthcare: false,
  botEnabled: true,
  isActive: true,
  crmEnabled: false,
  crmUrl: '',
  crmApiToken: '',
  crmLeadSourceId: '',
  crmLeadStatusId: '',
  crmAssignedStaffId: '',
};

const idText = (id: number | null) => (id === null ? '' : String(id));

function fromDto(c: ClientDto): ClientInput {
  return {
    name: c.name,
    slug: c.slug,
    evolutionUrl: c.evolutionUrl,
    instanceName: c.instanceName,
    apiKey: '',
    adminPhone: c.adminPhone ?? '',
    aiProvider: c.aiProvider,
    aiModel: c.aiModel,
    aiBackupModel: c.aiBackupModel ?? '',
    aiApiKey: '',
    aiBaseUrl: c.aiBaseUrl ?? '',
    isHealthcare: c.isHealthcare,
    botEnabled: c.botEnabled,
    isActive: c.isActive,
    crmEnabled: c.crmEnabled,
    crmUrl: c.crmUrl ?? '',
    crmApiToken: '',
    crmLeadSourceId: idText(c.crmLeadSourceId),
    crmLeadStatusId: idText(c.crmLeadStatusId),
    crmAssignedStaffId: idText(c.crmAssignedStaffId),
  };
}

const selectClass = cn(
  'h-9 w-full min-w-0 rounded-md border border-input bg-background px-3 py-1 text-base text-foreground shadow-xs outline-none md:text-sm',
  'focus-visible:border-ring focus-visible:ring-[3px] focus-visible:ring-ring/50',
);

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
        // The "AI not set up" banner
        void qc.invalidateQueries({ queryKey: ME_KEY });
      }}
    />
  );
}

function ClientForm({ saved, onSaved }: { saved: ClientDto | null; onSaved: (c: ClientDto) => void }) {
  const navigate = useNavigate();
  const initial = useMemo(() => (saved ? fromDto(saved) : EMPTY), [saved]);
  const [form, setForm] = useState<ClientInput>(initial);
  const [slugTouched, setSlugTouched] = useState(false);
  // Switching provider swaps the model (and clears the backup model) too, unless the admin typed one
  const [modelTouched, setModelTouched] = useState(false);
  const [backupTouched, setBackupTouched] = useState(false);
  const [error, setError] = useState<ApiError | Error | null>(null);

  const dirty = JSON.stringify(form) !== JSON.stringify(initial);
  useUnsavedChangesWarning(dirty);

  function set<K extends keyof ClientInput>(key: K, value: ClientInput[K]) {
    setForm((f) => {
      const next = { ...f, [key]: value };
      if (key === 'name' && !saved && !slugTouched) next.slug = slugify(String(value));
      if (key === 'aiProvider' && !modelTouched) {
        const p = value as AiProvider;
        next.aiModel = saved && saved.aiProvider === p ? saved.aiModel : AI_PROVIDERS[p].defaultModel;
      }
      if (key === 'aiProvider' && !backupTouched) {
        // A backup model belongs to one provider
        next.aiBackupModel = saved && saved.aiProvider === value ? (saved.aiBackupModel ?? '') : '';
      }
      return next;
    });
  }

  const save = useMutation({
    mutationFn: async () => {
      const body: Record<string, unknown> = { ...form };
      if (!form.apiKey) delete body.apiKey;
      if (!form.aiApiKey) delete body.aiApiKey;
      if (!form.crmApiToken) delete body.crmApiToken;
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

  const provider = AI_PROVIDERS[form.aiProvider];
  const aiKeySaved = !!saved?.hasAiKey && saved.aiProvider === form.aiProvider;
  const aiKeyDescription =
    saved?.hasAiKey && saved.aiProvider !== form.aiProvider
      ? `Enter the ${provider.label} key. The saved key is for ${AI_PROVIDERS[saved.aiProvider].label}.`
      : aiKeySaved
        ? 'A key is saved. Leave blank to keep it.'
        : `${provider.keyHint} Stored encrypted. Without a key, questions get the fallback reply.`;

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
              <CardTitle>AI</CardTitle>
              <CardDescription>Answers free questions. Each client uses its own provider and API key.</CardDescription>
            </CardHeader>
            <CardContent className="grid gap-4 sm:grid-cols-2">
              <Field id="aiProvider" label="Provider" error={fieldError('aiProvider')}>
                <select
                  id="aiProvider"
                  className={selectClass}
                  value={form.aiProvider}
                  onChange={(e) => set('aiProvider', e.target.value as AiProvider)}
                >
                  {AI_PROVIDER_ORDER.map((p) => (
                    <option key={p} value={p}>
                      {AI_PROVIDERS[p].label}
                    </option>
                  ))}
                </select>
              </Field>
              <Field
                id="aiModel"
                label="Model"
                error={fieldError('aiModel')}
                description={
                  provider.defaultModel ? `Default: ${provider.defaultModel}` : 'Exactly as the service names it, e.g. deepseek-chat'
                }
              >
                <Input
                  id="aiModel"
                  className="font-mono"
                  list="aiModel-options"
                  autoComplete="off"
                  value={form.aiModel}
                  onChange={(e) => {
                    setModelTouched(true);
                    set('aiModel', e.target.value);
                  }}
                />
                <datalist id="aiModel-options">
                  {provider.models.map((m) => (
                    <option key={m} value={m} />
                  ))}
                </datalist>
              </Field>
              <Field
                id="aiBackupModel"
                label="Backup model"
                error={fieldError('aiBackupModel')}
                description="Optional. Answers with the same key when the main model is busy. Leave empty to retry the main model."
                className="sm:col-span-2"
              >
                <Input
                  id="aiBackupModel"
                  className="font-mono sm:max-w-[calc(50%-0.5rem)]"
                  list="aiBackupModel-options"
                  autoComplete="off"
                  placeholder="None"
                  value={form.aiBackupModel}
                  onChange={(e) => {
                    setBackupTouched(true);
                    set('aiBackupModel', e.target.value);
                  }}
                />
                <datalist id="aiBackupModel-options">
                  {provider.models
                    .filter((m) => m !== form.aiModel.trim())
                    .map((m) => (
                      <option key={m} value={m} />
                    ))}
                </datalist>
              </Field>
              {form.aiProvider === 'custom' && (
                <Field
                  id="aiBaseUrl"
                  label="Base URL"
                  error={fieldError('aiBaseUrl')}
                  description="The part before /chat/completions, e.g. https://openrouter.ai/api/v1 or https://api.deepseek.com/v1"
                  className="sm:col-span-2"
                >
                  <Input
                    id="aiBaseUrl"
                    inputMode="url"
                    autoComplete="off"
                    value={form.aiBaseUrl}
                    onChange={(e) => set('aiBaseUrl', e.target.value)}
                  />
                </Field>
              )}
              <Field
                id="aiApiKey"
                label="API key"
                error={fieldError('aiApiKey')}
                description={aiKeyDescription}
                className="sm:col-span-2"
              >
                <Input
                  id="aiApiKey"
                  type="password"
                  autoComplete="new-password"
                  placeholder={aiKeySaved ? '••••••••  (saved)' : ''}
                  value={form.aiApiKey}
                  onChange={(e) => set('aiApiKey', e.target.value)}
                />
              </Field>
              {saved && <AiTest client={saved} dirty={dirty} />}
            </CardContent>
          </Card>

          <Card>
            <CardHeader>
              <CardTitle>CRM leads</CardTitle>
              <CardDescription>
                When a customer asks for a call, the bot saves them as a lead in Perfex CRM (REST API module).
              </CardDescription>
            </CardHeader>
            <CardContent className="grid gap-4 sm:grid-cols-2">
              <div className="sm:col-span-2">
                <SwitchField
                  id="crmEnabled"
                  label="Save call requests as leads"
                  description="One lead per phone number. If the CRM already has the number, the chat is linked to that lead."
                  checked={form.crmEnabled}
                  onCheckedChange={(v) => set('crmEnabled', v)}
                />
              </div>
              <Field
                id="crmUrl"
                label="CRM address"
                error={fieldError('crmUrl')}
                description="For example https://ai.lyicrm.com. You can leave out the /admin part."
                className="sm:col-span-2"
              >
                <Input
                  id="crmUrl"
                  inputMode="url"
                  autoComplete="off"
                  value={form.crmUrl}
                  onChange={(e) => set('crmUrl', e.target.value)}
                />
              </Field>
              <Field
                id="crmApiToken"
                label="API token"
                error={fieldError('crmApiToken')}
                description={
                  saved?.hasCrmToken
                    ? 'A token is saved. Leave blank to keep it.'
                    : 'In Perfex: Setup > API > API Management. Give it the Leads permissions "get" and "create". Stored encrypted.'
                }
                className="sm:col-span-2"
              >
                <Input
                  id="crmApiToken"
                  type="password"
                  autoComplete="new-password"
                  placeholder={saved?.hasCrmToken ? '••••••••  (saved)' : ''}
                  value={form.crmApiToken}
                  onChange={(e) => set('crmApiToken', e.target.value)}
                />
              </Field>
              <div className="grid gap-4 sm:col-span-2 sm:grid-cols-3">
                <Field
                  id="crmLeadSourceId"
                  label="Lead source ID"
                  error={fieldError('crmLeadSourceId')}
                  description="Setup > Leads > Sources"
                >
                  <Input
                    id="crmLeadSourceId"
                    inputMode="numeric"
                    autoComplete="off"
                    value={form.crmLeadSourceId}
                    onChange={(e) => set('crmLeadSourceId', e.target.value)}
                  />
                </Field>
                <Field
                  id="crmLeadStatusId"
                  label="Lead status ID"
                  error={fieldError('crmLeadStatusId')}
                  description="Setup > Leads > Statuses"
                >
                  <Input
                    id="crmLeadStatusId"
                    inputMode="numeric"
                    autoComplete="off"
                    value={form.crmLeadStatusId}
                    onChange={(e) => set('crmLeadStatusId', e.target.value)}
                  />
                </Field>
                <Field
                  id="crmAssignedStaffId"
                  label="Assigned staff ID"
                  error={fieldError('crmAssignedStaffId')}
                  description="The number in the staff member's page URL"
                >
                  <Input
                    id="crmAssignedStaffId"
                    inputMode="numeric"
                    autoComplete="off"
                    value={form.crmAssignedStaffId}
                    onChange={(e) => set('crmAssignedStaffId', e.target.value)}
                  />
                </Field>
              </div>
              {saved && <CrmTest client={saved} dirty={dirty} />}
            </CardContent>
          </Card>

          <Card>
            <CardHeader>
              <CardTitle>Bot</CardTitle>
            </CardHeader>
            <CardContent className="space-y-3">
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

/** One tiny request to the provider with the saved settings. */
function AiTest({ client, dirty }: { client: ClientDto; dirty: boolean }) {
  const [result, setResult] = useState<AiTestResult | null>(null);
  const test = useMutation({
    mutationFn: () => api<AiTestResult>(`/api/clients/${client.id}/test-ai`, { method: 'POST' }),
    onMutate: () => setResult(null),
    onSuccess: setResult,
    onError: (err) => setResult({ ok: false, ms: 0, error: errorMessage(err) }),
  });
  const blocked = dirty ? 'Save your changes first.' : !client.hasAiKey ? 'Add the API key first.' : null;

  return (
    <div className="space-y-2 sm:col-span-2">
      <div className="flex flex-wrap items-center gap-3">
        <Button type="button" variant="outline" onClick={() => test.mutate()} disabled={test.isPending || blocked !== null}>
          {test.isPending ? <Loader2Icon className="animate-spin" /> : <SparklesIcon />}
          Test AI
        </Button>
        {blocked && <span className="text-xs text-muted-foreground">{blocked}</span>}
      </div>
      {result && (
        <AiTestOutcome label={result.backup ? `Main model ${result.model ?? ''}`.trim() : 'AI'} result={result} />
      )}
      {result?.backup && <AiTestOutcome label={`Backup model ${result.backup.model ?? ''}`.trim()} result={result.backup} />}
    </div>
  );
}

function AiTestOutcome({ label, result }: { label: string; result: AiModelTestResult }) {
  return result.ok ? (
    <div className="flex gap-2 rounded-md border border-success/40 bg-success/10 p-3 text-sm">
      <CheckCircle2Icon className="mt-0.5 size-4 shrink-0 text-success" />
      <div className="min-w-0 break-words">
        <div className="font-medium">
          {label} answered in {(result.ms / 1000).toFixed(1)} s
        </div>
        <div className="text-muted-foreground">“{result.reply}”</div>
      </div>
    </div>
  ) : (
    <div className="flex gap-2 rounded-md border border-destructive/30 bg-destructive/5 p-3 text-sm">
      <XCircleIcon className="mt-0.5 size-4 shrink-0 text-destructive" />
      <div className="min-w-0 break-words">
        <div className="font-medium text-destructive">{label} test failed</div>
        <div className="text-muted-foreground">{result.error}</div>
      </div>
    </div>
  );
}

/** A harmless lead search in the CRM with the saved address and token. */
function CrmTest({ client, dirty }: { client: ClientDto; dirty: boolean }) {
  const [result, setResult] = useState<CrmTestResult | null>(null);
  const test = useMutation({
    mutationFn: () => api<CrmTestResult>(`/api/clients/${client.id}/test-crm`, { method: 'POST' }),
    onMutate: () => setResult(null),
    onSuccess: setResult,
    onError: (err) => setResult({ ok: false, status: null, error: errorMessage(err) }),
  });
  const blocked = dirty
    ? 'Save your changes first.'
    : !client.crmUrl
      ? 'Add the CRM address first.'
      : !client.hasCrmToken
        ? 'Add the API token first.'
        : null;

  return (
    <div className="space-y-2 sm:col-span-2">
      <div className="flex flex-wrap items-center gap-3">
        <Button type="button" variant="outline" onClick={() => test.mutate()} disabled={test.isPending || blocked !== null}>
          {test.isPending ? <Loader2Icon className="animate-spin" /> : <PlugZapIcon />}
          Test CRM
        </Button>
        {blocked && <span className="text-xs text-muted-foreground">{blocked}</span>}
      </div>
      {result &&
        (result.ok ? (
          <div className="flex gap-2 rounded-md border border-success/40 bg-success/10 p-3 text-sm">
            <CheckCircle2Icon className="mt-0.5 size-4 shrink-0 text-success" />
            <div className="min-w-0 break-words">
              <div className="font-medium">CRM answered in {(result.ms / 1000).toFixed(1)} s</div>
              <div className="text-muted-foreground">The address and the token work, and the token can search leads.</div>
            </div>
          </div>
        ) : (
          <div className="flex gap-2 rounded-md border border-destructive/30 bg-destructive/5 p-3 text-sm">
            <XCircleIcon className="mt-0.5 size-4 shrink-0 text-destructive" />
            <div className="min-w-0 break-words">
              <div className="font-medium text-destructive">CRM test failed{result.status ? ` (${result.status})` : ''}</div>
              <div className="text-muted-foreground">{result.error}</div>
            </div>
          </div>
        ))}
    </div>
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
