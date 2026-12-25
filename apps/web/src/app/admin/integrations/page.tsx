'use client';

import React, { useState } from 'react';
import { CheckCircle2, CircleDashed, Copy, ExternalLink } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { StatusBadge } from '@/components/ui/status-badge';
import { AdminPage, DataBoundary, LoadingPanel, Panel, Section, useAdminData } from '@/components/admin/console/kit';
import { useAuth } from '@/components/providers/AuthProvider';
import { apiRequest } from '@/lib/saas-types';
import { useConfirm } from '@/components/ui/dialog';
import { Alert } from '@/components/ui/alert';
import { ToggleGroup, ToggleGroupItem } from '@/components/ui/toggle-group';

type Field = { key: string; label: string; secret: boolean; hint: string | null; source: 'ADMIN' | 'ENVIRONMENT' | 'MISSING'; preview: string | null;
  /** A switch: shown as a choice, saved on click. Missing while the server still runs the version before. */
  options?: { value: string; label: string; note: string }[] | null; choice?: string | null };
type Group = { id: string; title: string; description: string; docsUrl: string | null; ready: boolean; off?: boolean; fields: Field[] };
type Integrations = { redirectUri: string; googleLoginRedirectUri: string; webhookUrl: string; encryptionReady: boolean; groups: Group[] };

/** Platforms that send people back to us after they sign in there. */
const SIGN_IN_GROUPS = new Set(['youtube', 'facebook', 'instagram', 'tiktok', 'x']);

const SOURCE_LABEL = { ADMIN: 'Saved here', ENVIRONMENT: 'Set by engineering on the server', MISSING: 'Not set' } as const;

function CopyValue({ label, value }: { label: string; value: string }) {
  const { notify } = useAuth();
  return (
    <div className="space-y-1">
      <div className="text-xs font-medium text-muted-foreground">{label}</div>
      <div className="flex items-center gap-2">
        <code className="min-w-0 flex-1 truncate rounded-md border border-border bg-muted/40 px-2 py-1.5 font-mono text-xs">{value}</code>
        <Button type="button" size="icon" variant="outline" className="h-8 w-8 shrink-0" aria-label={`Copy ${label}`}
          onClick={() => void navigator.clipboard.writeText(value).then(() => notify('Copied.', 'success'))}>
          <Copy className="h-3.5 w-3.5" />
        </Button>
      </div>
    </div>
  );
}

function GroupCard({ group, data, onSaved }: { group: Group; data: Integrations; onSaved: () => Promise<void> }) {
  const { confirm: askConfirm, dialog: confirmDialog } = useConfirm();
  const { token, notify } = useAuth();
  const [values, setValues] = useState<Record<string, string>>({});
  const [busy, setBusy] = useState(false);
  const dirty = Object.values(values).some((value) => value.trim());

  async function save(changes: Record<string, string | null>) {
    if (!token) return false;
    setBusy(true);
    const res = await apiRequest('/api/v1/admin/integrations', { method: 'PUT', token, body: { values: changes } });
    setBusy(false);
    if (!res.ok) {
      notify(typeof res.json.error === 'string' ? res.json.error : 'Could not save.', 'error');
      return false;
    }
    setValues({});
    await onSaved();
    return true;
  }

  async function onSubmit(event: React.FormEvent) {
    event.preventDefault();
    const changes = Object.fromEntries(Object.entries(values).filter(([, value]) => value.trim()));
    if (await save(changes)) notify(`${group.title} saved.`, 'success');
  }

  async function choose(field: Field, value: string) {
    if (value === field.choice) return;
    if (await save({ [field.key]: value })) notify(`${field.label}: ${field.options?.find((option) => option.value === value)?.label}.`, 'success');
  }

  async function clear(field: Field) {
    if (!(await askConfirm({ title: `Remove the saved ${field.label}?`, description: 'The service may stop working until a new one is added.', confirmLabel: 'Remove', destructive: true }))) return;
    if (await save({ [field.key]: null })) notify(`${field.label} removed.`, 'info');
  }

  async function creemAction(path: 'verify' | 'webhook') {
    if (!token) return;
    setBusy(true);
    const res = await apiRequest<{ account?: { environment: string }; url?: string }>(
      `/api/v1/admin/integrations/creem/${path}`, { method: 'POST', token });
    setBusy(false);
    if (!res.ok) {
      notify(typeof res.json.error === 'string' ? res.json.error : 'Creem did not accept that. Check the key and try again.', 'error');
      return;
    }
    if (path === 'verify') {
      const account = res.json.data?.account;
      notify(`Connected to Creem${account?.environment === 'test' ? ' in test mode (nobody is charged)' : ''}. Plan products are ready.`, 'success');
    } else {
      notify('Payment notifications connected. Creem will now tell us when a customer pays.', 'success');
    }
    await onSaved();
  }

  async function sendTestEmail() {
    if (!token) return;
    setBusy(true);
    const res = await apiRequest<{ to?: string }>('/api/v1/admin/integrations/email/test', { method: 'POST', token });
    setBusy(false);
    if (res.ok) notify(`Test email sent to ${res.json.data?.to ?? 'your address'}. Check the inbox (and spam).`, 'success');
    else notify(typeof res.json.error === 'string' ? res.json.error : 'The test email was not sent. Check the key and the from address.', 'error');
  }

  const creemKeySet = group.id === 'creem' && group.fields.some((field) => field.key === 'CREEM_API_KEY' && field.source !== 'MISSING');
  const emailKeySet = group.id === 'email' && group.fields.some((field) => field.key === 'RESEND_API_KEY' && field.source !== 'MISSING');

  return (
    <Panel
      as="h3"
      title={(
        <span className="inline-flex items-center gap-2">
          {group.ready && !group.off
            ? <CheckCircle2 className="h-4 w-4 text-success" aria-hidden="true" />
            : <CircleDashed className="h-4 w-4 text-muted-foreground" aria-hidden="true" />}
          {group.title}
        </span>
      )}
      meta={group.description}
      actions={(
        <>
          <StatusBadge tone={group.ready && !group.off ? 'success' : 'neutral'} size="sm">{!group.ready ? 'Not set up' : group.off ? 'Off' : 'Set up'}</StatusBadge>
          {group.docsUrl && (
            <a href={group.docsUrl} target="_blank" rel="noreferrer" className="inline-flex items-center gap-1 text-xs text-muted-foreground hover:text-foreground hover:underline">
              Open their settings <ExternalLink className="h-3 w-3" aria-hidden="true" />
            </a>
          )}
        </>
      )}
      bodyClassName="p-5"
    >
      {group.id === 'creem'
        ? <div className="mb-4"><CopyValue label="Payment notification address (the Connect payment notifications button registers it for you)" value={data.webhookUrl} /></div>
        : group.id === 'google-login'
          ? <div className="mb-4"><CopyValue label="Return address to paste into Google's sign-in settings" value={data.googleLoginRedirectUri} /></div>
          : SIGN_IN_GROUPS.has(group.id) && data.redirectUri && (
            <div className="mb-4"><CopyValue label="Return address to paste into this platform's app settings" value={data.redirectUri} /></div>
          )}

      <form onSubmit={onSubmit} className="grid gap-3 sm:grid-cols-2">
        {group.fields.filter((field) => field.options?.length).map((field) => (
          <div key={field.key} className="space-y-1.5 sm:col-span-2">
            <div className="text-sm font-medium" id={`integration-${field.key}`}>{field.label}</div>
            <ToggleGroup variant="segmented" aria-labelledby={`integration-${field.key}`} value={field.choice ?? ''} onValueChange={(value) => void choose(field, value)}>
              {field.options?.map((option) => <ToggleGroupItem key={option.value} value={option.value} disabled={busy}>{option.label}</ToggleGroupItem>)}
            </ToggleGroup>
            <p className="text-xs text-muted-foreground">{field.options?.find((option) => option.value === field.choice)?.note}</p>
          </div>
        ))}
        {group.fields.filter((field) => !field.options?.length).map((field) => (
          <div key={field.key} className="space-y-1">
            <Label htmlFor={`integration-${group.id}-${field.key}`}>{field.label}</Label>
            <Input
              id={`integration-${group.id}-${field.key}`}
              type={field.secret ? 'password' : 'text'}
              autoComplete="off"
              spellCheck={false}
              placeholder={field.preview ?? field.hint ?? ''}
              value={values[field.key] ?? ''}
              onChange={(event) => setValues((current) => ({ ...current, [field.key]: event.target.value }))}
            />
            <div className="flex items-center justify-between gap-2 text-xs text-muted-foreground">
              <span className="truncate">{SOURCE_LABEL[field.source]}{field.preview && field.source !== 'MISSING' ? `: ${field.preview}` : ''}</span>
              {field.source === 'ADMIN' && (
                <button type="button" className="shrink-0 text-destructive hover:underline" onClick={() => void clear(field)}>Remove</button>
              )}
            </div>
          </div>
        ))}
        <div className="flex flex-wrap gap-2 sm:col-span-2">
          <Button type="submit" disabled={busy || !dirty}>{busy ? 'Saving…' : 'Save'}</Button>
          {group.id === 'creem' && (
            <>
              <Button type="button" variant="outline" disabled={busy || !creemKeySet} onClick={() => void creemAction('verify')}>
                Check connection and set up plan products
              </Button>
              <Button type="button" variant="outline" disabled={busy || !creemKeySet} onClick={() => void creemAction('webhook')}>
                Connect payment notifications
              </Button>
            </>
          )}
          {group.id === 'email' && (
            <Button type="button" variant="outline" disabled={busy || !emailKeySet} onClick={() => void sendTestEmail()}>
              Send me a test email
            </Button>
          )}
        </div>
      </form>
      {confirmDialog}
    </Panel>
  );
}

export default function AdminIntegrationsPage() {
  const state = useAdminData<Integrations>('/api/v1/admin/integrations');
  // A save reloads quietly, so the forms stay on screen.
  const load = async () => { await state.reload(); };

  return (
    <AdminPage
      title="Connected services"
      description="The outside services used for payments, social accounts and email. Keys pasted here are stored encrypted and never shown in full again."
    >
      <DataBoundary
        state={state}
        loading={<Section title="Services"><LoadingPanel label="Loading connected services" rows={8} /></Section>}
      >
      {(data) => (<>
      {!data.encryptionReady && (
        <Section title="Needs attention">
          <Alert variant="warning" className="text-xs">
            Saved keys are not fully protected yet: the server is missing its own encryption key. Ask engineering to add it before going live.
            <span className="mt-1 block font-mono text-xs text-muted-foreground">Setting name for engineering: ENCRYPTION_MASTER_KEY</span>
          </Alert>
        </Section>
      )}
      <Section
        title="Services"
        count={`${data.groups.filter((group) => group.ready).length} of ${data.groups.length} set up`}
      >
        <div className="space-y-4">
          {data.groups.map((group) => <GroupCard key={group.id} group={group} data={data} onSaved={load} />)}
        </div>
      </Section>
      </>)}
      </DataBoundary>
    </AdminPage>
  );
}
