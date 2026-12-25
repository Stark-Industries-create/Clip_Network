'use client';

import React, { useState } from 'react';
import { Megaphone, X } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Input, Textarea } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Select } from '@/components/ui/select';
import { Alert } from '@/components/ui/alert';
import { useConfirm } from '@/components/ui/dialog';
import { StatusBadge } from '@/components/ui/status-badge';
import {
  AdminPage, DataBoundary, DataTable, EmptyState, Frame, LoadingPanel, LoadingSheet, RefreshControl, Section, StatStrip, Td, Th,
  toStats, useAdminData,
} from '@/components/admin/console/kit';
import { formatDateTime, formatNumber } from '@/components/admin/console/format';
import { useAuth } from '@/components/providers/AuthProvider';
import { apiRequest } from '@/lib/saas-types';
import { SAAS_PLANS } from '@clip-network/shared/client';

// Shapes from apps/api/src/marketing-routes.ts.
type Audience = 'EVERYONE' | 'FREE' | 'STARTER' | 'PRO' | 'ENTERPRISE' | 'PAID' | 'NO_CLIP' | 'HIT_LIMIT';
type Goal = 'CLICK' | 'UPGRADE' | 'FIRST_CLIP' | 'AUTOCLIP';
interface Funnel { seen: number; clicked: number; dismissed: number; goalReached: number }
interface Message {
  id: string; message: string; actionLabel: string | null; actionPath: string | null; audience: Audience; goal: Goal;
  status: 'DRAFT' | 'LIVE' | 'ENDED'; startedAt: string | null; endedAt: string | null; createdAt: string; funnel: Funnel;
}
interface MarketingData {
  messages: Message[];
  reach: Record<Audience, number>;
  goalWindowDays: number;
  referralCard: { seen: number; shared: number; dismissed: number; friendsJoined: number; friendsRewarded: number };
}

const AUDIENCE_GROUPS: Array<{ group: string; options: Array<{ value: Audience; label: string }> }> = [
  { group: 'Everyone', options: [{ value: 'EVERYONE', label: 'Everyone' }] },
  {
    group: 'By plan',
    options: [
      { value: 'FREE', label: `${SAAS_PLANS.FREE.name} plan` },
      { value: 'STARTER', label: `${SAAS_PLANS.STARTER.name} plan` },
      { value: 'PRO', label: `${SAAS_PLANS.PRO.name} plan` },
      { value: 'ENTERPRISE', label: `${SAAS_PLANS.ENTERPRISE.name} plan` },
      { value: 'PAID', label: 'Any paid plan' },
    ],
  },
  {
    group: 'By stage',
    options: [
      { value: 'NO_CLIP', label: 'No clip yet' },
      { value: 'HIT_LIMIT', label: 'Hit the limit' },
    ],
  },
];
const AUDIENCES = AUDIENCE_GROUPS.flatMap((g) => g.options);
const GOALS: Array<{ value: Goal; label: string; sentence: string }> = [
  { value: 'CLICK', label: 'Click', sentence: 'Click the button' },
  { value: 'UPGRADE', label: 'Upgrade', sentence: 'Upgrade to a paid plan' },
  { value: 'FIRST_CLIP', label: 'First clip', sentence: 'Make their first clip' },
  { value: 'AUTOCLIP', label: 'Auto-clip on', sentence: 'Turn on auto-clip for a channel' },
];
const audienceLabel = (a: Audience) => AUDIENCES.find((x) => x.value === a)?.label ?? a;
const AUDIENCE_PHRASE: Record<Audience, string> = {
  EVERYONE: 'everyone', FREE: 'people on the Free plan', STARTER: 'people on the Starter plan', PRO: 'people on the Pro plan',
  ENTERPRISE: 'people on the Enterprise plan', PAID: 'people on a paid plan',
  NO_CLIP: 'workspaces with no clip yet', HIT_LIMIT: 'workspaces that hit their clip limit',
};
const goalLabel = (g: Goal) => GOALS.find((x) => x.value === g)?.label ?? g;
const pctOf = (part: number, whole: number) => (whole ? `${Math.round((part / whole) * 100)}%` : '—');
const MESSAGE_MAX = 160;

/**
 * In-app messages: one line shown above every page of the app to the people chosen, with one button, until each
 * person clicks it or closes it. Each message has its funnel (seen, clicked, then the goal it was written for), and
 * the referral card on Home has its own. Email is the other half of Marketing.
 */
export default function AdminMarketingPage() {
  const data = useAdminData<MarketingData>('/api/v1/admin/marketing');
  return (
    <AdminPage
      title="In-app messages"
      description="A one-line message above every page of the app, for the people you choose, and how far each one got them."
      actions={<RefreshControl updatedAt={data.updatedAt} refreshing={data.refreshing} onRefresh={() => void data.reload()} />}
    >
      <DataBoundary state={data} loading={<><LoadingSheet count={4} /><LoadingPanel label="Loading messages" rows={6} /></>}>
        {(d) => (
          <>
            <Composer reach={d.reach} onSaved={() => void data.reload()} />
            <MessageList messages={d.messages} goalWindowDays={d.goalWindowDays} onChanged={() => void data.reload()} />
            <ReferralCard card={d.referralCard} />
          </>
        )}
      </DataBoundary>
    </AdminPage>
  );
}

/** The bar as people see it, so the words are judged in place. */
function Preview({ message, actionLabel }: { message: string; actionLabel: string }) {
  return (
    <div aria-hidden className="flex w-full items-center gap-3 rounded-lg border border-border bg-card py-2 pl-4 pr-2 text-sm">
      <Megaphone className="h-4 w-4 shrink-0 text-muted-foreground" />
      <p className="min-w-0 flex-1 text-pretty">{message || <span className="text-muted-foreground">Your message appears here.</span>}</p>
      {actionLabel && <span className="inline-flex h-8 shrink-0 items-center rounded-md bg-secondary px-3 text-xs font-medium">{actionLabel}</span>}
      <span className="inline-flex h-8 w-8 shrink-0 items-center justify-center text-muted-foreground"><X className="h-4 w-4" /></span>
    </div>
  );
}

function Composer({ reach, onSaved }: { reach: Record<Audience, number>; onSaved: () => void }) {
  const { token } = useAuth();
  const [message, setMessage] = useState('');
  const [actionLabel, setActionLabel] = useState('');
  const [actionPath, setActionPath] = useState('');
  const [audience, setAudience] = useState<Audience>('EVERYONE');
  const [goal, setGoal] = useState<Goal>('CLICK');
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [saved, setSaved] = useState(false);

  async function save() {
    setSaving(true);
    setError(null);
    setSaved(false);
    const res = await apiRequest('/api/v1/admin/marketing/messages', {
      method: 'POST', token, body: { message, actionLabel, actionPath, audience, goal },
    });
    setSaving(false);
    if (!res.ok) { setError(typeof res.json.error === 'string' ? res.json.error : 'Could not save the message. Try again.'); return; }
    setMessage(''); setActionLabel(''); setActionPath(''); setGoal('CLICK');
    setSaved(true);
    onSaved();
  }

  return (
    <Section title="New message" description="Saved as a draft. Nothing shows until you make it live from the list below.">
      <Frame>
        <div className="grid gap-6 p-5 lg:grid-cols-2">
          <div className="min-w-0 space-y-4">
            <div className="space-y-1.5">
              <div className="flex items-baseline justify-between gap-2">
                <Label htmlFor="msg-text">Message</Label>
                <span className="font-mono text-xs text-muted-foreground">{message.length}/{MESSAGE_MAX}</span>
              </div>
              <Textarea id="msg-text" rows={2} maxLength={MESSAGE_MAX} value={message} onChange={(e) => setMessage(e.target.value)}
                placeholder={`Starter checks ${SAAS_PLANS.STARTER.monthlyAnalysisHours} hours of streams a month, ${SAAS_PLANS.FREE.monthlyAnalysisHours} on Free.`} />
            </div>
            <div className="grid gap-3 sm:grid-cols-2">
              <div className="space-y-1.5">
                <Label htmlFor="msg-label">Button</Label>
                <Input id="msg-label" maxLength={28} value={actionLabel} onChange={(e) => setActionLabel(e.target.value)} placeholder="See plans" />
              </div>
              <div className="space-y-1.5">
                <Label htmlFor="msg-path">Opens</Label>
                <Input id="msg-path" value={actionPath} onChange={(e) => setActionPath(e.target.value)} placeholder="/settings/billing or https://…" className="font-mono" />
              </div>
            </div>
            <div className="space-y-1.5">
              <Label htmlFor="msg-audience" className="block">Who sees it</Label>
              <Select id="msg-audience" value={audience} onChange={(e) => setAudience(e.target.value as Audience)} className="sm:w-72">
                {AUDIENCE_GROUPS.map((g) => (
                  <optgroup key={g.group} label={g.group}>
                    {g.options.map((o) => <option key={o.value} value={o.value}>{o.label}</option>)}
                  </optgroup>
                ))}
              </Select>
              <p className="font-mono text-xs text-muted-foreground">{formatNumber(reach[audience] ?? 0)} {(reach[audience] ?? 0) === 1 ? 'workspace' : 'workspaces'} today, without those being deleted</p>
            </div>
            <div className="space-y-1.5">
              <Label htmlFor="msg-goal" className="block">It worked when they</Label>
              <Select id="msg-goal" value={goal} onChange={(e) => setGoal(e.target.value as Goal)} className="sm:w-72">
                {GOALS.map((o) => <option key={o.value} value={o.value}>{o.sentence}</option>)}
              </Select>
            </div>
          </div>
          <div className="min-w-0 space-y-3">
            <p className="text-xs font-medium leading-none text-muted-foreground">Preview</p>
            <Preview message={message.trim()} actionLabel={actionLabel.trim()} />
            {error && <Alert variant="destructive">{error}</Alert>}
            {saved && !error && <p role="status" className="text-sm text-muted-foreground">Saved as a draft below.</p>}
            <Button onClick={() => void save()} pending={saving} disabled={!message.trim()}>Save draft</Button>
          </div>
        </div>
      </Frame>
    </Section>
  );
}

function MessageList({ messages, goalWindowDays, onChanged }: { messages: Message[]; goalWindowDays: number; onChanged: () => void }) {
  const { token } = useAuth();
  const { confirm, dialog } = useConfirm();
  const [busy, setBusy] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  async function act(row: Message, kind: 'LIVE' | 'ENDED' | 'DELETE') {
    const ok = await confirm(kind === 'LIVE'
      ? { title: 'Show this message now?', description: `It appears above every page for ${AUDIENCE_PHRASE[row.audience]} until each person clicks or closes it. Its words cannot change once it is live.`, confirmLabel: 'Make live' }
      : kind === 'ENDED'
        ? { title: 'End this message?', description: 'It stops showing at once. Its funnel stays here.', confirmLabel: 'End message' }
        : { title: 'Delete this draft?', confirmLabel: 'Delete draft', destructive: true });
    if (!ok) return;
    setBusy(row.id);
    setError(null);
    const res = kind === 'DELETE'
      ? await apiRequest(`/api/v1/admin/marketing/messages/${row.id}`, { method: 'DELETE', token })
      : await apiRequest(`/api/v1/admin/marketing/messages/${row.id}`, { method: 'PATCH', token, body: { status: kind } });
    setBusy(null);
    if (!res.ok) setError(typeof res.json.error === 'string' ? res.json.error : 'That did not work. Try again.');
    onChanged();
  }

  return (
    <Section title="Messages" count={messages.length || undefined}
      description={`Seen counts people, once each. A goal counts when it happens within ${goalWindowDays} days of seeing the message.`}>
      {dialog}
      {error && <Alert variant="destructive">{error}</Alert>}
      <Frame>
        {messages.length === 0 ? (
          <EmptyState compact className="m-4" icon={Megaphone} title="No messages yet" description="Write one above. It stays a draft until you make it live." />
        ) : (
          <DataTable label="Messages">
            <thead>
              <tr>
                <Th>Message</Th>
                <Th>Who</Th>
                <Th>State</Th>
                <Th align="right">Seen</Th>
                <Th align="right">Clicked</Th>
                <Th align="right">Closed</Th>
                <Th align="right">Goal</Th>
                <Th><span className="sr-only">Actions</span></Th>
              </tr>
            </thead>
            <tbody className="divide-y divide-border">
              {messages.map((row) => (
                <tr key={row.id}>
                  <Td className="max-w-md">
                    <p className="line-clamp-2 text-sm">{row.message}</p>
                    {row.actionLabel && <p className="mt-0.5 font-mono text-xs text-muted-foreground">{row.actionLabel} · {row.actionPath}</p>}
                  </Td>
                  <Td className="text-sm">{audienceLabel(row.audience)}</Td>
                  <Td>
                    <StatusBadge status={row.status} tone={row.status === 'LIVE' ? 'success' : 'neutral'} size="sm" dot={row.status === 'LIVE'}>
                      {row.status === 'LIVE' ? 'Live' : row.status === 'DRAFT' ? 'Draft' : 'Ended'}
                    </StatusBadge>
                    <p className="mt-1 font-mono text-[11px] text-muted-foreground">
                      {row.status === 'DRAFT' ? formatDateTime(row.createdAt) : row.endedAt ? `Ended ${formatDateTime(row.endedAt)}` : row.startedAt ? `Since ${formatDateTime(row.startedAt)}` : ''}
                    </p>
                  </Td>
                  <Td align="right" className="font-mono text-[13px]">{formatNumber(row.funnel.seen)}</Td>
                  <Td align="right" className="font-mono text-[13px]">
                    {formatNumber(row.funnel.clicked)} <span className="text-muted-foreground">{pctOf(row.funnel.clicked, row.funnel.seen)}</span>
                  </Td>
                  <Td align="right" className="font-mono text-[13px]">
                    {formatNumber(row.funnel.dismissed)} <span className="text-muted-foreground">{pctOf(row.funnel.dismissed, row.funnel.seen)}</span>
                  </Td>
                  <Td align="right" className="font-mono text-[13px]">
                    {row.goal === 'CLICK' ? <span className="text-muted-foreground">Click</span> : (
                      <>{formatNumber(row.funnel.goalReached)} <span className="text-muted-foreground">{pctOf(row.funnel.goalReached, row.funnel.seen)}</span>
                        <span className="block text-[11px] text-muted-foreground">{goalLabel(row.goal)}</span></>
                    )}
                  </Td>
                  <Td align="right">
                    <div className="flex justify-end gap-1.5">
                      {row.status === 'DRAFT' && (
                        <>
                          <Button size="sm" variant="ghost" disabled={busy === row.id} onClick={() => void act(row, 'DELETE')}>Delete</Button>
                          <Button size="sm" variant="outline" pending={busy === row.id} onClick={() => void act(row, 'LIVE')}>Make live</Button>
                        </>
                      )}
                      {row.status === 'LIVE' && <Button size="sm" variant="outline" pending={busy === row.id} onClick={() => void act(row, 'ENDED')}>End</Button>}
                    </div>
                  </Td>
                </tr>
              ))}
            </tbody>
          </DataTable>
        )}
      </Frame>
    </Section>
  );
}

function ReferralCard({ card }: { card: MarketingData['referralCard'] }) {
  return (
    <Section title="Referral card on Home" description="Shown after a workspace posts its first clip. Friends count when they sign up with the link of a workspace that saw the card; a friend's first clip pays both sides.">
      <StatStrip
        stats={toStats([
          { label: 'Saw the card', value: formatNumber(card.seen), note: `${formatNumber(card.dismissed)} closed it` },
          { label: 'Copied or shared', value: formatNumber(card.shared), note: `${pctOf(card.shared, card.seen)} of those who saw it` },
          { label: 'Friends signed up', value: formatNumber(card.friendsJoined) },
          { label: 'Friends made a clip', value: formatNumber(card.friendsRewarded), note: `${pctOf(card.friendsRewarded, card.friendsJoined)} of friends` },
        ])}
      />
    </Section>
  );
}
