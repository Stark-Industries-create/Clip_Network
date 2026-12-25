'use client';

import React, { Suspense, useEffect, useMemo, useRef, useState } from 'react';
import Link from 'next/link';
import { useSearchParams } from 'next/navigation';
import { Check, Eye, Mail, Megaphone, Send, Users } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Checkbox } from '@/components/ui/checkbox';
import { Dialog } from '@/components/ui/dialog';
import { Input, Textarea } from '@/components/ui/input';
import { StatusBadge } from '@/components/ui/status-badge';
import {
  AdminPage, DataBoundary, DataTable, EmptyState, EmptyValue, Frame, LoadingPanel, LoadingSheet, Panel, RefreshControl, Section, Segmented, ShareBar,
  StatStrip, Td, Th, toStats, useAdminData, useDebounced,
} from '@/components/admin/console/kit';
import { JourneyPanel, type Journey } from '@/components/admin/console/journey';
import { formatDateTime, formatNumber, timeAgo } from '@/components/admin/console/format';
import { planLabel } from '@/components/admin/admin-labels';
import { useAuth } from '@/components/providers/AuthProvider';
import { apiRequest } from '@/lib/saas-types';
import { cn } from '@/lib/utils';
import { Skeleton } from '@/components/ui/skeleton';
import { Alert } from '@/components/ui/alert';

// Shapes from apps/api/src/admin-email-routes.ts.
interface AutomaticEmail { id: string; name: string; trigger: string; sent7: number; sent30: number; lastSentAt: string | null }
interface TemplateInfo { id: string; name: string; group: 'Account' | 'Billing' | 'Clips' | 'Onboarding' | 'Waitlist'; trigger: string }
interface Audience { audience: 'accounts' | 'waitlist'; plan?: string; from?: string; to?: string; noClip: boolean; hitLimit: boolean; nearLimit: boolean }
interface BroadcastRow {
  id: string; startedAt: string; headline: string; recipients: number; delivered: number | null; failed: number | null;
  status: 'SENDING' | 'FINISHED'; audience: Partial<Audience> | null;
}
interface Tally { label: string; count: number }
interface EmailData {
  sending: { apiKey: boolean; from: string | null; appUrl: boolean };
  automatic: AutomaticEmail[];
  templates: TemplateInfo[];
  broadcasts: BroadcastRow[];
  /** The ready upgrade email for people near their Free limit. */
  nearLimitEmail: { headline: string; message: string; actionLabel: string; actionPath: string };
  limits: { maxRecipients: number; perDay: number };
  marketing: {
    referrals: { sharers: number; joined: number; confirmed: number; top: Array<{ label: string; joined: number; confirmed: number }> };
    journey: Journey;
    referrers: Tally[];
    utmSources: Tally[];
    accounts90d: number;
  };
}
interface Rendered { subject: string; html: string; text: string }
interface PreviewResult {
  recipients: number; matched: number; tooMany: boolean; preview: Rendered;
  excluded: { unverified: number; optedOut: number; registered: number; recent: number };
}

const PLANS = ['FREE', 'STARTER', 'PRO', 'ENTERPRISE'] as const;
const GROUPS: TemplateInfo['group'][] = ['Clips', 'Onboarding', 'Waitlist', 'Account', 'Billing'];
const people = (n: number) => `${formatNumber(n)} ${n === 1 ? 'person' : 'people'}`;

/**
 * Email and marketing: whether email can go out, the automatic emails and how often they went, every template, a
 * broadcast composer and where sign-ups come from. A broadcast reaches real people, so it is three plain steps with
 * a live count, a preview of the exact email and a confirm step.
 */
// useSearchParams needs a Suspense boundary so the page can still be prerendered.
export default function AdminEmailPage() {
  return <Suspense fallback={null}><AdminEmail /></Suspense>;
}

function AdminEmail() {
  const email = useAdminData<EmailData>('/api/v1/admin/email');
  const [templateId, setTemplateId] = useState('nudge-replay');
  const templatesRef = useRef<HTMLDivElement>(null);

  function openTemplate(id: string) {
    setTemplateId(id);
    templatesRef.current?.scrollIntoView({ behavior: 'smooth', block: 'start' });
  }

  return (
    <AdminPage
      title="Email"
      description="The emails Clip Network sends on its own, what each looks like, and one-off messages to the people you choose."
      actions={<RefreshControl updatedAt={email.updatedAt} refreshing={email.refreshing} onRefresh={() => void email.reload()} />}
    >
      <DataBoundary state={email} loading={<><LoadingSheet count={4} /><LoadingPanel label="Loading email" rows={8} /></>}>
        {(d) => (
          <>
            <SendingSection data={d} />
            <BroadcastSection data={d} onSent={() => void email.reload()} />
            <AutomaticSection rows={d.automatic} onPreview={openTemplate} />
            <div ref={templatesRef} className="scroll-mt-6">
              <TemplatesSection templates={d.templates} selected={templateId} onSelect={setTemplateId} canSend={d.sending.apiKey} />
            </div>
            <MarketingSection marketing={d.marketing} />
          </>
        )}
      </DataBoundary>
    </AdminPage>
  );
}

// ---------------------------------------------------------------------------------------------------------------
// Sending status

function SendingSection({ data }: { data: EmailData }) {
  const { apiKey, from } = data.sending;
  const sent7 = data.automatic.reduce((sum, row) => sum + row.sent7, 0);
  const sent30 = data.automatic.reduce((sum, row) => sum + row.sent30, 0);
  return (
    <Section title="Sending" description="Email goes out through Resend, from the address below.">
      {!(apiKey && from) && (
        <Alert variant="warning" action={<Button asChild size="sm" variant="outline"><Link href="/admin/integrations">Open Connected services</Link></Button>}>
          {!apiKey ? 'No Resend key is saved, so no email goes out.' : 'No From address is set, so Resend refuses to send.'}
          {' '}Automatic emails start as soon as both are set.
        </Alert>
      )}
      <StatStrip
        stats={toStats([
          { label: 'Resend key', value: apiKey ? 'Saved' : 'Missing', tone: apiKey ? 'success' : 'danger', href: '/admin/integrations' },
          { label: 'From address', value: from ? <span className="break-all text-base">{from}</span> : 'Not set', tone: from ? 'default' : 'warning', href: '/admin/integrations' },
          { label: 'Automatic, 7 days', value: formatNumber(sent7), note: `${formatNumber(sent30)} in 30 days` },
          { label: 'Broadcasts sent', value: formatNumber(data.broadcasts.length), note: `Up to ${data.limits.perDay} a day` },
        ])}
      />
    </Section>
  );
}

// ---------------------------------------------------------------------------------------------------------------
// Broadcast composer

function StepHead({ n, title, done }: { n: number; title: string; done: boolean }) {
  return (
    <h3 className="flex items-center gap-2.5 font-display text-base font-semibold">
      <span
        aria-hidden
        className={cn(
          'grid h-6 w-6 shrink-0 place-items-center rounded-full border font-mono text-xs transition-colors',
          done ? 'border-foreground bg-foreground text-background' : 'border-border text-muted-foreground',
        )}
      >
        {done ? <Check className="h-3.5 w-3.5" /> : n}
      </span>
      <span><span className="sr-only">Step {n}{done ? ', done' : ''}: </span>{title}</span>
    </h3>
  );
}

function Field({ label, hint, children, htmlFor }: { label: string; hint?: React.ReactNode; children: React.ReactNode; htmlFor: string }) {
  return (
    <div className="min-w-0 space-y-1.5">
      <div className="flex items-baseline justify-between gap-2">
        <label htmlFor={htmlFor} className="text-sm font-medium">{label}</label>
        {hint && <span className="truncate font-mono text-xs text-muted-foreground">{hint}</span>}
      </div>
      {children}
    </div>
  );
}

function describeAudience(a: Partial<Audience> | null) {
  if (!a) return 'Unknown';
  const parts = [a.audience === 'waitlist' ? 'Approved waitlist, no account' : a.plan ? `${planLabel(a.plan)} accounts` : 'All accounts'];
  if (a.from || a.to) parts.push(`${a.audience === 'waitlist' ? 'joined' : 'signed up'} ${a.from ?? 'any time'} to ${a.to ?? 'today'}`);
  if (a.noClip) parts.push('no clip yet');
  if (a.hitLimit) parts.push('hit a limit');
  if (a.nearLimit) return 'Free, near or at the clip limit';
  return parts.join(', ');
}

function BroadcastSection({ data, onSent }: { data: EmailData; onSent: () => void }) {
  const { token, notify } = useAuth();
  const ready = data.nearLimitEmail;
  // Analytics links here with the group chosen ("Email them").
  const startNear = useSearchParams()?.get('audience') === 'near-limit';
  const [audience, setAudience] = useState<Audience>({ audience: 'accounts', noClip: false, hitLimit: false, nearLimit: startNear });
  const [headline, setHeadline] = useState(startNear ? ready.headline : '');
  const [message, setMessage] = useState(startNear ? ready.message : '');
  const [actionLabel, setActionLabel] = useState(startNear ? ready.actionLabel : '');
  const [actionPath, setActionPath] = useState(startNear ? ready.actionPath : '');
  const [result, setResult] = useState<PreviewResult | null>(null);
  const [counting, setCounting] = useState(true);
  const [previewError, setPreviewError] = useState<string | null>(null);
  const [confirming, setConfirming] = useState(false);
  const [sending, setSending] = useState(false);
  const [sent, setSent] = useState<{ recipients: number; headline: string } | null>(null);

  const accounts = audience.audience === 'accounts';
  const near = accounts && audience.nearLimit;
  const request = useMemo(() => ({
    audience: {
      audience: audience.audience,
      ...(accounts && !near && audience.plan ? { plan: audience.plan } : {}),
      ...(audience.from ? { from: audience.from } : {}),
      ...(audience.to ? { to: audience.to } : {}),
      noClip: accounts && !near && audience.noClip,
      hitLimit: accounts && !near && audience.hitLimit,
      nearLimit: near,
    },
    message: { headline, message, actionLabel, actionPath },
  }), [audience, accounts, near, headline, message, actionLabel, actionPath]);
  // Typing settles before the preview reloads, so it does not flicker; the count shows it is updating meanwhile.
  const settled = useDebounced(request, 250);

  useEffect(() => {
    if (!token) return;
    let stale = false;
    setCounting(true);
    void apiRequest<PreviewResult>('/api/v1/admin/email/broadcast/preview', { method: 'POST', token, body: settled }).then((res) => {
      if (stale) return;
      setCounting(false);
      if (res.ok && res.json.data) {
        setResult(res.json.data);
        setPreviewError(null);
      } else {
        setPreviewError(typeof res.json.error === 'string' ? res.json.error : 'Could not count the audience. Try again.');
      }
    });
    return () => { stale = true; };
  }, [settled, token]);

  const count = result?.recipients ?? 0;
  const pathOk = !actionPath.trim() || /^\/(?!\/)/.test(actionPath.trim());
  const audienceDone = count > 0 && !result?.tooMany && !previewError;
  const messageDone = headline.trim().length >= 3 && message.trim().length >= 10 && pathOk;
  const blocker = !data.sending.apiKey ? 'Set up email in Connected services first.'
    : previewError ? previewError
    : result?.tooMany ? `Narrow the filters: a broadcast goes to at most ${formatNumber(data.limits.maxRecipients)} people.`
    : count === 0 ? 'No one matches these filters.'
    : headline.trim().length < 3 ? 'Write a subject to continue.'
    : message.trim().length < 10 ? 'Write a message of at least 10 characters.'
    : !near && /\{(used|limit)\}/.test(`${headline} ${message}`) ? '{used} and {limit} only work for people near their limit.'
    : !pathOk ? 'The button link must be a page in the app, starting with /.'
    : null;

  async function send() {
    if (!token || !result) return;
    setSending(true);
    const res = await apiRequest<{ id: string; recipients: number }>('/api/v1/admin/email/broadcast', {
      method: 'POST', token,
      body: {
        audience: request.audience,
        message: {
          headline: headline.trim(), message: message.trim(),
          ...(actionLabel.trim() ? { actionLabel: actionLabel.trim() } : {}),
          ...(actionPath.trim() ? { actionPath: actionPath.trim() } : {}),
        },
        confirmCount: result.recipients,
      },
    });
    setSending(false);
    setConfirming(false);
    if (!res.ok || !res.json.data) {
      notify(typeof res.json.error === 'string' ? res.json.error : 'The broadcast did not send. Try again.', 'error');
      return;
    }
    setSent({ recipients: res.json.data.recipients, headline: headline.trim() });
    setHeadline(''); setMessage(''); setActionLabel(''); setActionPath('');
    onSent();
  }

  const set = (patch: Partial<Audience>) => setAudience((a) => ({ ...a, ...patch }));
  function fillReady() {
    setHeadline(ready.headline); setMessage(ready.message); setActionLabel(ready.actionLabel); setActionPath(ready.actionPath);
  }
  const isReady = headline === ready.headline && message === ready.message && actionLabel === ready.actionLabel && actionPath === ready.actionPath;
  /** Choosing the group brings its email; leaving it takes that email away again. Words the admin wrote stay. */
  function setNear(on: boolean) {
    set({ nearLimit: on });
    if (on && !headline.trim() && !message.trim()) fillReady();
    if (!on && isReady) { setHeadline(''); setMessage(''); setActionLabel(''); setActionPath(''); }
  }
  const excluded = result?.excluded;
  const leftOut = excluded ? [
    excluded.unverified ? `${formatNumber(excluded.unverified)} not verified` : '',
    excluded.optedOut ? `${formatNumber(excluded.optedOut)} turned off tips` : '',
    excluded.recent ? `${formatNumber(excluded.recent)} got this email in the last 30 days` : '',
    excluded.registered ? `${formatNumber(excluded.registered)} already have an account` : '',
  ].filter(Boolean) : [];

  return (
    <Section
      title="Broadcast"
      description="A one-off email to the people you pick. It goes only to verified addresses, never to anyone who turned off Tips and weekly summary."
    >
      {sent ? (
        <Frame>
          <div className="flex flex-col items-start gap-4 p-6 sm:flex-row sm:items-center sm:justify-between">
            <div className="flex items-start gap-3">
              <span aria-hidden className="grid h-10 w-10 shrink-0 place-items-center rounded-full bg-success/15 text-success"><Check className="h-5 w-5" /></span>
              <div role="status">
                <p className="font-display text-lg font-semibold">Sending “{sent.headline}” to {people(sent.recipients)}</p>
                <p className="mt-1 text-sm text-muted-foreground">
                  They go out one by one over about {Math.max(1, Math.ceil((sent.recipients * 0.6) / 60))} min. Sent broadcasts below shows how many were delivered; the audit log has the record.
                </p>
              </div>
            </div>
            <Button variant="outline" onClick={() => setSent(null)}>Write another</Button>
          </div>
        </Frame>
      ) : (
        <div className="grid gap-4 lg:grid-cols-2">
          <Frame>
            <div className="divide-y divide-border">
              <fieldset className="min-w-0 space-y-4 p-5">
                <legend className="sr-only">Who gets it</legend>
                <StepHead n={1} title="Who gets it" done={audienceDone} />
                <Segmented
                  label="Audience"
                  value={audience.audience}
                  options={[{ value: 'accounts', label: 'Accounts' }, { value: 'waitlist', label: 'Approved, no account' }]}
                  onChange={(value) => set({ audience: value })}
                />
                {accounts && (
                  <label className="flex min-h-10 cursor-pointer items-start gap-2 py-2 text-sm">
                    <Checkbox checked={audience.nearLimit} onChange={(e) => setNear(e.target.checked)} className="mt-0.5" />
                    <span>
                      <span className="font-medium">Near or at the Free limit</span>
                      <span className="block text-muted-foreground">Owners who used 80% or more of this month’s clips and were active in the last 14 days.</span>
                    </span>
                  </label>
                )}
                <div className={cn('grid gap-3', accounts && !near ? 'sm:grid-cols-3' : 'sm:grid-cols-2')}>
                  {accounts && !near && (
                    <Field label="Plan" htmlFor="bc-plan">
                      <select
                        id="bc-plan"
                        value={audience.plan ?? ''}
                        onChange={(e) => set({ plan: e.target.value || undefined })}
                        className="h-9 w-full rounded-lg border border-input bg-background px-2 text-sm outline-none focus-visible:ring-2 focus-visible:ring-ring"
                      >
                        <option value="">Any plan</option>
                        {PLANS.map((tier) => <option key={tier} value={tier}>{planLabel(tier)}</option>)}
                      </select>
                    </Field>
                  )}
                  <Field label={accounts ? 'Signed up from' : 'Joined from'} htmlFor="bc-from">
                    <Input id="bc-from" type="date" value={audience.from ?? ''} max={audience.to} onChange={(e) => set({ from: e.target.value || undefined })} />
                  </Field>
                  <Field label="To" htmlFor="bc-to">
                    <Input id="bc-to" type="date" value={audience.to ?? ''} min={audience.from} onChange={(e) => set({ to: e.target.value || undefined })} />
                  </Field>
                </div>
                {accounts && !near && (
                  <div className="flex flex-wrap gap-x-6 gap-y-1">
                    <label className="flex min-h-10 cursor-pointer items-center gap-2 text-sm">
                      <Checkbox checked={audience.noClip} onChange={(e) => set({ noClip: e.target.checked })} /> No clip made yet
                    </label>
                    <label className="flex min-h-10 cursor-pointer items-center gap-2 text-sm">
                      <Checkbox checked={audience.hitLimit} onChange={(e) => set({ hitLimit: e.target.checked })} /> Ever hit a Free limit
                    </label>
                  </div>
                )}
              </fieldset>

              <fieldset className="min-w-0 space-y-4 p-5">
                <legend className="sr-only">What it says</legend>
                <div className="flex min-h-8 items-center justify-between gap-3">
                  <StepHead n={2} title="What it says" done={messageDone} />
                  {near && !isReady && <Button size="sm" variant="outline" onClick={fillReady}>Use the upgrade email</Button>}
                </div>
                <Field label="Subject" htmlFor="bc-subject" hint={`${headline.length}/120`}>
                  <Input id="bc-subject" maxLength={120} value={headline} onChange={(e) => setHeadline(e.target.value)} placeholder="Auto-clip now works with Kick" />
                </Field>
                <Field label="Message" htmlFor="bc-message" hint="Blank line for a new paragraph">
                  <Textarea id="bc-message" rows={near ? 10 : 6} maxLength={4000} value={message} onChange={(e) => setMessage(e.target.value)} placeholder="Say what changed and how it helps, in two or three sentences." />
                </Field>
                <p className="text-sm text-muted-foreground">
                  {near && 'Each person sees their own numbers and up to three of their own clips. The price list comes from the plan. '}
                  A line under the message asks people to write to support@clipnetwork.io, and replies go there.
                </p>
                <div className="grid gap-3 sm:grid-cols-2">
                  <Field label="Button" htmlFor="bc-label">
                    <Input id="bc-label" maxLength={40} value={actionLabel} onChange={(e) => setActionLabel(e.target.value)} placeholder={accounts ? 'Open Clip Network' : 'Create my workspace'} />
                  </Field>
                  <Field label="Button opens" htmlFor="bc-path">
                    <Input id="bc-path" value={actionPath} onChange={(e) => setActionPath(e.target.value)} placeholder={accounts ? '/dashboard' : '/register'} aria-invalid={!pathOk} className="font-mono" />
                  </Field>
                </div>
              </fieldset>

              <div className="space-y-3 p-5">
                <StepHead n={3} title="Check and send" done={false} />
                <Button size="lg" className="h-12 w-full text-base" disabled={Boolean(blocker) || counting} onClick={() => setConfirming(true)}>
                  <Send aria-hidden className="h-4 w-4" />
                  {count ? `Review and send to ${people(count)}` : 'Review and send'}
                </Button>
                {blocker && !counting && <p className="text-sm text-muted-foreground">{blocker}</p>}
              </div>
            </div>
          </Frame>

          {/* The monitor: who it reaches, and exactly what they will see. */}
          <div className="min-w-0 lg:sticky lg:top-4 lg:self-start">
            <Panel
              title="Preview"
              meta={<span className="break-words">Subject: <span className="text-foreground">{result?.preview.subject ?? 'Loading…'}</span></span>}
              actions={(
                <span className="flex items-baseline gap-1.5" aria-live="polite" aria-busy={counting}>
                  <span className={cn('font-mono text-2xl font-semibold tabular-nums transition-opacity', counting && 'opacity-40')}>{formatNumber(count)}</span>
                  <span className="text-xs text-muted-foreground">{count === 1 ? 'person' : 'people'}</span>
                </span>
              )}
            >
              {leftOut.length > 0 && (
                <p className="border-b border-border px-5 py-2 text-xs text-muted-foreground">
                  <Users aria-hidden className="mr-1.5 inline h-3.5 w-3.5 align-[-2px]" />
                  Left out: {leftOut.join(', ')}.
                </p>
              )}
              <EmailFrame html={result?.preview.html ?? null} title="Preview of the broadcast email" />
            </Panel>
          </div>
        </div>
      )}

      <BroadcastHistory rows={data.broadcasts} />

      <Dialog
        open={confirming}
        onClose={() => { if (!sending) setConfirming(false); }}
        title={`Send to ${people(count)}?`}
        description="The emails start going out right away and cannot be called back."
        footer={(
          <>
            <Button variant="outline" disabled={sending} onClick={() => setConfirming(false)}>Keep editing</Button>
            <Button disabled={sending} onClick={() => void send()}>
              <Send aria-hidden className="h-4 w-4" />{sending ? 'Starting…' : `Send to ${people(count)}`}
            </Button>
          </>
        )}
      >
        <dl className="divide-y divide-border rounded-md border border-border text-sm">
          <div className="grid grid-cols-[5.5rem_1fr] gap-3 px-3 py-2"><dt className="font-mono text-xs leading-5 text-muted-foreground">Subject</dt><dd className="break-words">{headline.trim()}</dd></div>
          <div className="grid grid-cols-[5.5rem_1fr] gap-3 px-3 py-2"><dt className="font-mono text-xs leading-5 text-muted-foreground">Audience</dt><dd>{describeAudience(request.audience)}</dd></div>
          <div className="grid grid-cols-[5.5rem_1fr] gap-3 px-3 py-2"><dt className="font-mono text-xs leading-5 text-muted-foreground">Recorded</dt><dd>In the audit log, under your name</dd></div>
        </dl>
      </Dialog>
    </Section>
  );
}

function BroadcastHistory({ rows }: { rows: BroadcastRow[] }) {
  return (
    <Panel title="Sent broadcasts" as="h3" count={rows.length || undefined}>
      {rows.length === 0 ? (
        <EmptyState compact icon={Megaphone} title="No broadcasts yet" description="Each one you send shows here with how many were delivered." className="m-4" />
      ) : (
        <DataTable label="Sent broadcasts">
          <thead><tr><Th>Subject</Th><Th>Audience</Th><Th align="right">People</Th><Th align="right">Delivered</Th><Th>Sent</Th></tr></thead>
          <tbody className="divide-y divide-border">
            {rows.map((row) => (
              <tr key={row.id}>
                <Td className="max-w-[18rem] truncate font-medium">{row.headline}</Td>
                <Td className="text-muted-foreground">{describeAudience(row.audience)}</Td>
                <Td align="right" className="font-mono text-[13px]">{formatNumber(row.recipients)}</Td>
                <Td align="right" className="font-mono text-[13px]">
                  {row.status === 'SENDING'
                    ? <StatusBadge status="SENDING" tone="info" size="sm">Sending</StatusBadge>
                    : <>{formatNumber(row.delivered)}{row.failed ? <span className="text-destructive"> · {formatNumber(row.failed)} failed</span> : null}</>}
                </Td>
                <Td className="whitespace-nowrap text-muted-foreground">{formatDateTime(row.startedAt)}</Td>
              </tr>
            ))}
          </tbody>
        </DataTable>
      )}
    </Panel>
  );
}

/** A rendered email, isolated from the page: no scripts, no same-origin access. */
function EmailFrame({ html, title }: { html: string | null; title: string }) {
  if (!html) return <Skeleton aria-busy="true" className="h-[560px] rounded-none bg-secondary/40 motion-reduce:animate-none" />;
  return <iframe title={title} sandbox="" srcDoc={html} className="block h-[560px] w-full bg-[#F3F2EE]" />;
}

// ---------------------------------------------------------------------------------------------------------------
// Automatic emails

function AutomaticSection({ rows, onPreview }: { rows: AutomaticEmail[]; onPreview: (id: string) => void }) {
  const sent30 = rows.reduce((sum, row) => sum + row.sent30, 0);
  return (
    <Section
      title="Automatic emails"
      count={rows.length}
      description="Each goes out on its own at the moment described. Counted when it was due, so a send Resend refused still counts."
    >
      <Frame>
        <DataTable label="Automatic emails">
          <thead><tr><Th>Email</Th><Th>When it goes</Th><Th align="right">7 days</Th><Th align="right">30 days</Th><Th className="w-[14%]">Share, 30 days</Th><Th>Last sent</Th><Th><span className="sr-only">Preview</span></Th></tr></thead>
          <tbody className="divide-y divide-border">
            {rows.map((row) => (
              <tr key={row.id}>
                <Td className="whitespace-nowrap font-medium">{row.name}</Td>
                <Td className="min-w-[16rem] text-muted-foreground">{row.trigger}</Td>
                <Td align="right" className="font-mono text-[13px]">{row.sent7 ? formatNumber(row.sent7) : <EmptyValue>0</EmptyValue>}</Td>
                <Td align="right" className="font-mono text-[13px]">{row.sent30 ? formatNumber(row.sent30) : <EmptyValue>0</EmptyValue>}</Td>
                <Td><ShareBar value={row.sent30} total={sent30} showPct /></Td>
                <Td className="whitespace-nowrap text-muted-foreground">
                  {row.lastSentAt ? <span title={formatDateTime(row.lastSentAt)}>{timeAgo(row.lastSentAt)}</span> : <EmptyValue>Never</EmptyValue>}
                </Td>
                <Td align="right">
                  <Button size="sm" variant="ghost" onClick={() => onPreview(row.id)} aria-label={`Preview ${row.name}`}>
                    <Eye aria-hidden className="h-3.5 w-3.5" />Preview
                  </Button>
                </Td>
              </tr>
            ))}
          </tbody>
        </DataTable>
      </Frame>
    </Section>
  );
}

// ---------------------------------------------------------------------------------------------------------------
// Templates

function TemplatesSection({ templates, selected, onSelect, canSend }: { templates: TemplateInfo[]; selected: string; onSelect: (id: string) => void; canSend: boolean }) {
  const { token, notify } = useAuth();
  const [rendered, setRendered] = useState<Rendered | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [testing, setTesting] = useState(false);
  const current = templates.find((t) => t.id === selected) ?? templates[0];
  const currentId = current?.id;

  useEffect(() => {
    if (!token || !currentId) return;
    let stale = false;
    setRendered(null);
    setError(null);
    void apiRequest<Rendered>(`/api/v1/admin/email/templates/${currentId}`, { token }).then((res) => {
      if (stale) return;
      if (res.ok && res.json.data) setRendered(res.json.data); else setError('Could not load this preview. Try again.');
    });
    return () => { stale = true; };
  }, [currentId, token]);

  async function sendTest() {
    if (!token || !current) return;
    setTesting(true);
    const res = await apiRequest<{ to: string }>(`/api/v1/admin/email/templates/${current.id}/test`, { method: 'POST', token });
    setTesting(false);
    if (res.ok && res.json.data) notify(`Sent “${current.name}” to ${res.json.data.to}.`, 'success');
    else notify(typeof res.json.error === 'string' ? res.json.error : 'The test email did not send.', 'error');
  }

  return (
    <Section title="Templates" count={templates.length} description="Every email Clip Network sends, with sample details filled in.">
      <div className="grid gap-4 lg:grid-cols-[17rem_minmax(0,1fr)]">
        <Frame className="self-start">
          <nav aria-label="Email templates" className="divide-y divide-border">
            {GROUPS.map((group) => (
              <div key={group} className="py-2">
                <p className="px-4 pb-1 font-mono text-xs text-muted-foreground">{group}</p>
                <ul>
                  {templates.filter((t) => t.group === group).map((t) => {
                    const active = t.id === currentId;
                    return (
                      <li key={t.id}>
                        <button
                          type="button"
                          aria-current={active ? 'true' : undefined}
                          onClick={() => onSelect(t.id)}
                          className={cn(
                            'flex min-h-10 w-full items-center gap-2 border-l-2 px-4 py-2 text-left text-sm outline-none transition-colors focus-visible:bg-secondary',
                            active ? 'border-foreground bg-secondary font-medium text-foreground' : 'border-transparent text-muted-foreground hover:bg-secondary/60 hover:text-foreground',
                          )}
                        >
                          <Mail aria-hidden className="h-3.5 w-3.5 shrink-0" />{t.name}
                        </button>
                      </li>
                    );
                  })}
                </ul>
              </div>
            ))}
          </nav>
        </Frame>
        {current && (
          <Panel
            title={current.name}
            meta={current.trigger}
            actions={(
              <Button size="sm" variant="outline" disabled={testing || !canSend} onClick={() => void sendTest()} title={canSend ? undefined : 'Save a Resend key first'}>
                <Send aria-hidden className="h-3.5 w-3.5" />{testing ? 'Sending…' : 'Send test to me'}
              </Button>
            )}
          >
            {error ? <div className="p-5"><Alert variant="destructive">{error}</Alert></div> : (
              <>
                <p className="border-b border-border px-5 py-2 text-xs text-muted-foreground">
                  Subject: <span className="text-foreground">{rendered?.subject ?? 'Loading…'}</span>
                </p>
                <EmailFrame html={rendered?.html ?? null} title={`Preview of the ${current.name} email`} />
              </>
            )}
          </Panel>
        )}
      </div>
    </Section>
  );
}

// ---------------------------------------------------------------------------------------------------------------
// Marketing

function Breakdown({ title, rows, empty }: { title: string; rows: Tally[]; empty: string }) {
  const max = Math.max(1, ...rows.map((r) => r.count));
  return (
    <Panel title={title} as="h3">
      {rows.length === 0 ? <p className="px-5 py-4 text-sm text-muted-foreground">{empty}</p> : (
        <ul className="divide-y divide-border">
          {rows.map((row) => (
            <li key={row.label} className="flex items-center gap-3 px-5 py-2 text-sm">
              <span className={cn('min-w-0 flex-1 truncate font-mono text-xs', row.label === 'None recorded' && 'text-muted-foreground')} title={row.label}>{row.label}</span>
              <span aria-hidden className="h-1.5 w-20 shrink-0 overflow-hidden rounded-full bg-muted">
                <span className="block h-full bg-foreground/60" style={{ width: `${(row.count / max) * 100}%` }} />
              </span>
              <span className="w-8 shrink-0 text-right font-mono text-xs tabular-nums">{row.count}</span>
            </li>
          ))}
        </ul>
      )}
    </Panel>
  );
}

function MarketingSection({ marketing }: { marketing: EmailData['marketing'] }) {
  const { referrals } = marketing;
  const rate = referrals.joined ? Math.round((referrals.confirmed / referrals.joined) * 100) : null;
  return (
    <>
      <Section title="Invite links and sources" description="Waitlist people share their link; each friend who confirms moves them up the line. Sources cover accounts from the last 90 days.">
        <StatStrip
          stats={toStats([
            { label: 'People sharing', value: formatNumber(referrals.sharers), note: 'At least one friend joined' },
            { label: 'Friends joined', value: formatNumber(referrals.joined) },
            { label: 'Friends confirmed', value: formatNumber(referrals.confirmed), note: rate !== null ? `${rate}% of those who joined` : 'No one yet' },
          ])}
        />
        <div className="grid gap-4 lg:grid-cols-3">
          <Panel title="Top sharers" as="h3">
            {referrals.top.length === 0 ? <p className="px-5 py-4 text-sm text-muted-foreground">No one has brought a friend yet.</p> : (
              <ul className="divide-y divide-border">
                {referrals.top.map((row, i) => (
                  <li key={`${row.label}-${i}`} className="flex items-center gap-3 px-5 py-2 text-sm">
                    <span className="min-w-0 flex-1 truncate">{row.label}</span>
                    <span className="shrink-0 font-mono text-xs tabular-nums text-muted-foreground">{row.confirmed} of {row.joined} confirmed</span>
                  </li>
                ))}
              </ul>
            )}
          </Panel>
          <Breakdown title="Sites that sent sign-ups" rows={marketing.referrers} empty="No accounts in the last 90 days." />
          <Breakdown title="Campaigns (utm_source)" rows={marketing.utmSources} empty="No accounts in the last 90 days." />
        </div>
      </Section>
      <JourneyPanel journey={marketing.journey} period="Last 90 days" />
    </>
  );
}
