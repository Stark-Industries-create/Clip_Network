'use client';

import React, { Suspense, useEffect, useState } from 'react';
import { useSearchParams } from 'next/navigation';
import Link from 'next/link';
import { Activity, Building2, KeyRound, LifeBuoy, LogOut, MonitorSmartphone, SearchX, Users } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { StatusBadge } from '@/components/ui/status-badge';
import { accountLabel, planLabel, priorityLabel, roleLabel, ticketStatusLabel, workspaceBillingLabel } from '@/components/admin/admin-labels';
import {
  AdminPage, CHART, DailyBars, DataBoundary, DataTable, DetailDrawer, DrawerSection, EmptyState, FactList, Frame, LoadingPanel, Pagination,
  Panel, RefreshControl, RowButton, SearchBox, Section, Segmented, SelectFilter, StatStrip, Td, Th, Toolbar, queryString, toStats, useAdminData, useDebounced,
} from '@/components/admin/console/kit';
import { countryName, formatDate, formatDateTime, formatNumber, timeAgo } from '@/components/admin/console/format';
import { useAuth } from '@/components/providers/AuthProvider';
import { apiRequest } from '@/lib/saas-types';
import { friendlyError, humanize } from '@/lib/humanize';
import { onlineStat, type OnlineCount } from '@/components/admin/console/kpis';

// Shapes from apps/api/src/admin-console-routes.ts (GET /api/v1/admin/console/users and /users/:userId).
interface PersonRow {
  id: string;
  name: string;
  email: string;
  systemRole: string;
  status: string;
  emailVerified: boolean;
  onboardingCompleted: boolean;
  twoFactor: boolean;
  country: string | null;
  createdAt: string;
  lastSignInAt: string | null;
  online?: boolean;
  workspaces: number;
  deletionScheduledAt: string | null;
}

interface PeopleSummary {
  online?: OnlineCount;
  everyone: number;
  confirmed: number;
  twoFactor: number;
  suspended: number;
  onboarded: number;
  signupsByDay: Array<{ start: string; count: number }>;
}

interface PeoplePage {
  total: number;
  page: number;
  pageSize: number;
  items: PersonRow[];
  /** Figures for everyone, whatever the filters. Missing from an API older than this page. */
  summary?: PeopleSummary;
}

function share(part: number, whole: number) {
  return whole > 0 ? `${Math.round((part / whole) * 100)}% of everyone` : undefined;
}

/** The at-a-glance strip and 30 days of sign-ups. Describes everyone, so it stays put while filtering. */
function PeopleOverview({ summary }: { summary: PeopleSummary }) {
  const signups = summary.signupsByDay.reduce((sum, d) => sum + d.count, 0);
  return (
    <Section title="At a glance">
      <StatStrip
        stats={toStats([
          ...(summary.online ? [onlineStat(summary.online)] : []),
          { label: 'Everyone', value: formatNumber(summary.everyone), note: `${formatNumber(summary.onboarded)} finished setup` },
          { label: 'Email confirmed', value: formatNumber(summary.confirmed), note: share(summary.confirmed, summary.everyone) },
          { label: 'Two-step sign-in', value: formatNumber(summary.twoFactor), note: share(summary.twoFactor, summary.everyone) },
          { label: 'Suspended', value: formatNumber(summary.suspended), tone: summary.suspended ? 'warning' : 'default' },
        ])}
      />
      <Panel as="h3" title="New accounts per day" meta={`${formatNumber(signups)} in the last 30 days, UTC`}>
        <DailyBars
          points={summary.signupsByDay}
          unit={['new account', 'new accounts']}
          color={CHART.ink}
          label={`New accounts per day over the last 30 days: ${formatNumber(signups)} in all.`}
        />
      </Panel>
    </Section>
  );
}

interface PersonDetail {
  id: string;
  name: string;
  email: string;
  systemRole: string;
  status: string;
  emailVerified: boolean;
  onboardingCompleted: boolean;
  twoFactor: boolean;
  country: string | null;
  createdAt: string;
  deletionScheduledAt: string | null;
  lastSeenAt?: string | null;
  online?: boolean;
  workspaces: Array<{ id: string; name: string; planTier: string; subscriptionStatus: string; given: boolean; role: string; joinedAt: string }>;
  sessions: Array<{ id: string; country: string | null; device: string; createdAt: string; expiresAt: string }>;
  tickets: Array<{ id: string; subject: string; status: string; priority: string; createdAt: string }>;
  activity: Array<{ id: string; action: string; entityType: string; createdAt: string }>;
}

const PAGE_SIZE = 25;

const STATUS_OPTIONS = [
  { value: '', label: 'Everyone' },
  { value: 'ONLINE', label: 'Online now' },
  { value: 'ACTIVE', label: 'Can sign in' },
  { value: 'SUSPENDED', label: 'Suspended' },
];

const ROLE_OPTIONS = [
  { value: '', label: 'Any' },
  { value: 'USER', label: 'Customer' },
  { value: 'SUPER_ADMIN', label: 'Company admin' },
];

const VERIFIED_OPTIONS = [
  { value: '', label: 'Any' },
  { value: 'yes', label: 'Confirmed' },
  { value: 'no', label: 'Not confirmed' },
];

const MEMBER_ROLE: Record<string, string> = { OWNER: 'Owner', ADMIN: 'Admin', EDITOR: 'Editor', OPERATOR: 'Reviewer', VIEWER: 'Viewer' };

/** An audit action code as a sentence: ADMIN_USER_SIGNED_OUT becomes "Admin user signed out". */
function activitySentence(action: string) {
  return humanize(action);
}

// useSearchParams needs a Suspense boundary so the page can still be prerendered.
export default function AdminUsersPage() {
  return <Suspense fallback={null}><People /></Suspense>;
}

function People() {
  const asked = useSearchParams()?.get('status') ?? '';
  const [q, setQ] = useState('');
  const [status, setStatus] = useState(asked);
  // "Online now" in the menu also works while this page is already open.
  useEffect(() => { if (asked) setStatus(asked); }, [asked]);
  const [role, setRole] = useState('');
  const [verified, setVerified] = useState('');
  const [openId, setOpenId] = useState<string | null>(null);
  const search = useDebounced(q.trim(), 300);

  // A new search or filter starts again from the first page (no extra request for the old page).
  const filterKey = [search, status, role, verified].join('|');
  const [paging, setPaging] = useState({ key: filterKey, page: 1 });
  const page = paging.key === filterKey ? paging.page : 1;
  const setPage = (next: number) => setPaging({ key: filterKey, page: next });

  const list = useAdminData<PeoplePage>(
    `/api/v1/admin/console/users${queryString({ q: search, status, role, verified, page, pageSize: PAGE_SIZE })}`, { refreshMs: 60_000 },
  );
  const filtered = Boolean(search || status || role || verified);
  // The figures describe everyone, so the last ones stay on screen while a new filter loads.
  const [summary, setSummary] = useState<PeopleSummary | null>(null);
  const latestSummary = list.data?.summary;
  useEffect(() => { if (latestSummary) setSummary(latestSummary); }, [latestSummary]);

  function clearFilters() {
    setQ(''); setStatus(''); setRole(''); setVerified('');
  }

  return (
    <AdminPage
      title="People"
      description="Everyone with an account. Check whether they confirmed their email, see where they sign in from, and suspend or reactivate sign-in."
      actions={<RefreshControl updatedAt={list.updatedAt} refreshing={list.refreshing} onRefresh={list.reload} />}
    >
      {summary && <PeopleOverview summary={summary} />}
      <Section
        title="Accounts"
        count={list.data ? `${formatNumber(list.data.total)} ${list.data.total === 1 ? 'person' : 'people'}` : undefined}
      >
      <Toolbar>
        <SearchBox value={q} onChange={setQ} placeholder="Search by name or email…" label="Search people" />
        <Segmented label="Sign-in" value={status} options={STATUS_OPTIONS} onChange={setStatus} />
        <SelectFilter label="Account type" value={role} options={ROLE_OPTIONS} onChange={setRole} />
        <SelectFilter label="Email" value={verified} options={VERIFIED_OPTIONS} onChange={setVerified} />
      </Toolbar>

      <DataBoundary state={list} loading={<LoadingPanel label="Loading people" rows={8} />}>
        {(data) => (
          <Frame>
            {data.items.length === 0 ? (
              filtered ? (
                <EmptyState
                  compact
                  className="m-4"
                  icon={SearchX}
                  title="Nobody matches"
                  description="Try a different name or email, or clear the filters to see everyone."
                  action={{ label: 'Clear filters', onClick: clearFilters }}
                />
              ) : (
                <EmptyState
                  compact
                  className="m-4"
                  icon={Users}
                  title="No accounts yet"
                  description="People appear here as soon as they sign up. Share the waitlist to invite the first ones."
                  action={{ label: 'Open the waitlist', href: '/admin/waitlist' }}
                />
              )
            ) : (
              <>
                <DataTable label="People">
                  <thead>
                    <tr>
                      <Th>Person</Th>
                      <Th>Account type</Th>
                      <Th>Country</Th>
                      <Th>Last sign-in</Th>
                      <Th>Two-step sign-in</Th>
                      <Th>Sign-in</Th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-border">
                    {data.items.map((u) => {
                      const account = accountLabel(u.status);
                      return (
                        <tr key={u.id} onClick={() => setOpenId(u.id)} className="cursor-pointer transition-colors hover:bg-secondary/40">
                          <Td>
                            <RowButton onOpen={() => setOpenId(u.id)} label={`Open details for ${u.name || u.email}`}>
                              {u.name || 'No name given'}
                            </RowButton>
                            <div className="text-xs text-muted-foreground">{u.email}</div>
                          </Td>
                          <Td className="whitespace-nowrap">{roleLabel(u.systemRole)}</Td>
                          <Td className="whitespace-nowrap text-muted-foreground">{countryName(u.country)}</Td>
                          <Td className="whitespace-nowrap font-mono text-xs text-muted-foreground">{u.online ? <span className="text-success">Online now</span> : timeAgo(u.lastSignInAt)}</Td>
                          <Td className="font-mono text-xs">{u.twoFactor ? 'On' : <span className="text-muted-foreground">Off</span>}</Td>
                          <Td>
                            <div className="flex flex-wrap items-center gap-1.5">
                              <StatusBadge tone={account.tone} size="sm">{account.label}</StatusBadge>
                              {u.deletionScheduledAt && <StatusBadge tone="warning" size="sm">Deleting</StatusBadge>}
                            </div>
                          </Td>
                        </tr>
                      );
                    })}
                  </tbody>
                </DataTable>
                <Pagination page={data.page} pageSize={data.pageSize} total={data.total} onPage={setPage} />
              </>
            )}
          </Frame>
        )}
      </DataBoundary>
      </Section>

      <PersonDrawer id={openId} onClose={() => setOpenId(null)} onChanged={list.reload} />
    </AdminPage>
  );
}

type Pending = 'suspend' | 'reactivate' | 'signout' | 'confirm' | 'confirmation' | 'password-reset' | null;

/** What each step says before it happens, on its button, and once it worked. */
const STEP: Record<Exclude<Pending, null>, { ask: (who: string) => string; act: string; done: string; destructive?: boolean }> = {
  suspend: { ask: (who) => `${who} will be signed out and cannot sign in until you reactivate them.`, act: 'Suspend sign-in', done: 'Suspended. They can no longer sign in.', destructive: true },
  reactivate: { ask: (who) => `${who} will be able to sign in again.`, act: 'Reactivate', done: 'Reactivated. They can sign in again.' },
  signout: { ask: (who) => `Ends every sign-in for ${who}. They can sign in again straight away.`, act: 'Sign out everywhere', done: 'Signed out.', destructive: true },
  confirm: { ask: (who) => `Marks the address of ${who} as confirmed without the link. Only do this when you know it is theirs.`, act: 'Mark as confirmed', done: 'Email address confirmed.' },
  confirmation: { ask: (who) => `Emails ${who} a new link to confirm their address. Older links stop working.`, act: 'Send link', done: 'Confirmation link sent.' },
  'password-reset': { ask: (who) => `Emails ${who} a link to choose a new password. It works for one hour.`, act: 'Send link', done: 'Password link sent.' },
};

function PersonDrawer({ id, onClose, onChanged }: { id: string | null; onClose: () => void; onChanged: () => void }) {
  const { token, notify, user: me } = useAuth();
  const detail = useAdminData<PersonDetail>(id ? `/api/v1/admin/console/users/${id}` : null);
  const [pending, setPending] = useState<Pending>(null);
  const [busy, setBusy] = useState(false);

  // A different person starts with no confirm step open.
  useEffect(() => { setPending(null); }, [id]);

  const person = detail.status === 'ready' || detail.status === 'error' ? detail.data : null;
  const isMe = Boolean(person && me && person.id === me.id);
  const isAdmin = person?.systemRole === 'SUPER_ADMIN';

  async function run(action: Exclude<Pending, null>) {
    if (!token || !person) return;
    setBusy(true);
    const post = (path: string) => apiRequest<{ sessionsEnded?: number }>(path, { method: 'POST', token });
    const res = action === 'signout' ? await post(`/api/v1/admin/console/users/${person.id}/sign-out`)
      : action === 'confirm' ? await post(`/api/v1/admin/users/${person.id}/confirm-email`)
        : action === 'confirmation' || action === 'password-reset' ? await post(`/api/v1/admin/users/${person.id}/send-link/${action}`)
          : await apiRequest<{ sessionsEnded?: number }>(`/api/v1/admin/users/${person.id}/status`, {
            method: 'PATCH', token, body: { status: action === 'suspend' ? 'SUSPENDED' : 'ACTIVE' },
          });
    setBusy(false);
    setPending(null);
    if (!res.ok) {
      notify(friendlyError(res.json.error, 'That did not work. Try again.'), 'error');
      return;
    }
    if (action === 'signout') {
      const ended = res.json.data?.sessionsEnded ?? 0;
      notify(ended ? `Signed out of ${ended} ${ended === 1 ? 'device' : 'devices'}.` : 'They were not signed in anywhere.', 'success');
    } else {
      notify(STEP[action].done, 'success');
    }
    onChanged();
    void detail.reload();
  }

  const footer = person ? (
    pending ? (
      <div className="flex w-full flex-wrap items-center justify-between gap-2">
        <p className="text-xs text-muted-foreground">
          {STEP[pending].ask(person.name || person.email)}
        </p>
        <div className="flex gap-2">
          <Button size="sm" variant="ghost" onClick={() => setPending(null)} disabled={busy}>Keep as is</Button>
          <Button size="sm" variant={STEP[pending].destructive ? 'destructive' : 'default'} onClick={() => void run(pending)} disabled={busy}>
            {busy ? 'Working…' : STEP[pending].act}
          </Button>
        </div>
      </div>
    ) : (
      <>
        {/* The safe action sits on the left and the account-changing one on the far right, so a slip of the
            pointer lands on the harmless button. Both still ask before they act. */}
        <Button
          size="sm"
          variant="ghost"
          onClick={() => setPending('signout')}
          disabled={isMe}
          title={isMe ? 'Use Settings to sign yourself out.' : undefined}
        >
          <LogOut aria-hidden className="h-3.5 w-3.5" />Sign out everywhere
        </Button>
        {isAdmin && <span className="text-xs text-muted-foreground">Company admins cannot be suspended here.</span>}
        {!isAdmin && (person.status === 'ACTIVE' ? (
          <Button
            size="sm"
            variant="outline"
            className="ml-auto border-destructive/50 text-destructive hover:bg-destructive/10 hover:text-destructive"
            onClick={() => setPending('suspend')}
          >
            Suspend
          </Button>
        ) : (
          <Button size="sm" className="ml-auto" onClick={() => setPending('reactivate')}>Reactivate</Button>
        ))}
      </>
    )
  ) : undefined;

  const account = person ? accountLabel(person.status) : null;

  return (
    <DetailDrawer
      open={id !== null}
      onClose={onClose}
      title={person ? person.name || 'No name given' : 'Person'}
      subtitle={person ? (
        <span className="flex flex-wrap items-center gap-2">
          <span>{person.email}</span>
          {account && <StatusBadge tone={account.tone} size="sm">{account.label}</StatusBadge>}
        </span>
      ) : undefined}
      footer={footer}
    >
      <DataBoundary state={detail} loading={<LoadingPanel label="Loading this person" rows={6} />}>
        {(p) => (
          <>
            <FactList
              items={[
                { label: 'Account type', value: roleLabel(p.systemRole) },
                { label: 'Joined', value: formatDate(p.createdAt) },
                { label: 'Last used the app', value: p.online ? 'Online now' : p.lastSeenAt ? timeAgo(p.lastSeenAt) : 'Not recorded yet' },
                { label: 'Country', value: countryName(p.country) },
                { label: 'Email confirmed', value: p.emailVerified ? 'Yes' : 'Not yet' },
                { label: 'Setup finished', value: p.onboardingCompleted ? 'Yes' : 'Still setting up' },
                { label: 'Two-step sign-in', value: p.twoFactor ? 'On' : 'Off' },
                {
                  label: 'Deletion scheduled',
                  value: p.deletionScheduledAt
                    ? <span className="text-warning">Account will be deleted {formatDate(p.deletionScheduledAt)}</span>
                    : 'No',
                },
                { label: 'Reference ID', value: <span className="font-mono text-xs">{p.id}</span> },
              ]}
            />

            {p.status === 'ACTIVE' && (
              <DrawerSection title="Help them in" icon={KeyRound}>
                <div className="flex flex-wrap gap-2">
                  {!p.emailVerified && (
                    <>
                      <Button size="sm" variant="outline" onClick={() => setPending('confirmation')}>Send confirmation link</Button>
                      <Button size="sm" variant="outline" onClick={() => setPending('confirm')}>Mark email as confirmed</Button>
                    </>
                  )}
                  <Button size="sm" variant="outline" onClick={() => setPending('password-reset')}>Send password link</Button>
                </div>
              </DrawerSection>
            )}

            <DrawerSection title="Workspaces" count={p.workspaces.length} icon={Building2}>
              {p.workspaces.length === 0 ? (
                <p className="text-sm text-muted-foreground">Not a member of any workspace.</p>
              ) : (
                <ul className="divide-y divide-border rounded-md border border-border">
                  {p.workspaces.map((w) => {
                    const billing = workspaceBillingLabel(w);
                    return (
                      <li key={w.id} className="flex flex-wrap items-center justify-between gap-2 px-3 py-2 text-sm">
                        <div className="min-w-0">
                          <Link href={`/admin/workspaces?open=${w.id}`} className="block truncate font-medium outline-none hover:underline focus-visible:rounded focus-visible:ring-2 focus-visible:ring-ring">{w.name}</Link>
                          <div className="font-mono text-xs text-muted-foreground">
                            {MEMBER_ROLE[w.role] ?? humanize(w.role)} · {planLabel(w.planTier)} plan · joined {formatDate(w.joinedAt)}
                          </div>
                        </div>
                        <StatusBadge tone={billing.tone} size="sm">{billing.label}</StatusBadge>
                      </li>
                    );
                  })}
                </ul>
              )}
            </DrawerSection>

            <DrawerSection title="Signed in on" count={p.sessions.length} icon={MonitorSmartphone}>
              {p.sessions.length === 0 ? (
                <p className="text-sm text-muted-foreground">Not signed in anywhere right now.</p>
              ) : (
                <ul className="divide-y divide-border rounded-md border border-border">
                  {p.sessions.map((s) => (
                    <li key={s.id} className="px-3 py-2 text-sm">
                      <div className="flex flex-wrap items-baseline justify-between gap-x-3">
                        <span className="font-medium">{s.device}</span>
                        <span className="text-xs text-muted-foreground">{countryName(s.country)}</span>
                      </div>
                      <div className="font-mono text-xs text-muted-foreground">
                        Started {formatDateTime(s.createdAt)} · ends {formatDateTime(s.expiresAt)}
                      </div>
                    </li>
                  ))}
                </ul>
              )}
            </DrawerSection>

            <DrawerSection title="Support requests" count={p.tickets.length} icon={LifeBuoy}>
              {p.tickets.length === 0 ? (
                <p className="text-sm text-muted-foreground">No support requests.</p>
              ) : (
                <ul className="divide-y divide-border rounded-md border border-border">
                  {p.tickets.map((t) => {
                    const st = ticketStatusLabel(t.status);
                    const pr = priorityLabel(t.priority);
                    return (
                      <li key={t.id} className="flex flex-wrap items-center justify-between gap-2 px-3 py-2 text-sm">
                        <div className="min-w-0">
                          <div className="truncate">{t.subject}</div>
                          <div className="font-mono text-xs text-muted-foreground">{formatDate(t.createdAt)}</div>
                        </div>
                        <div className="flex gap-1.5">
                          {t.priority === 'HIGH' && <StatusBadge tone={pr.tone} size="sm">{pr.label}</StatusBadge>}
                          <StatusBadge tone={st.tone} size="sm">{st.label}</StatusBadge>
                        </div>
                      </li>
                    );
                  })}
                </ul>
              )}
            </DrawerSection>

            <DrawerSection title="Recent activity" icon={Activity}>
              {p.activity.length === 0 ? (
                <p className="text-sm text-muted-foreground">Nothing recorded yet.</p>
              ) : (
                <ul className="divide-y divide-border rounded-md border border-border">
                  {p.activity.map((a) => (
                    <li key={a.id} className="flex items-baseline justify-between gap-3 px-3 py-2 text-sm">
                      <span className="min-w-0">{activitySentence(a.action)}</span>
                      <span className="shrink-0 font-mono text-xs text-muted-foreground" title={formatDateTime(a.createdAt)}>{timeAgo(a.createdAt)}</span>
                    </li>
                  ))}
                </ul>
              )}
            </DrawerSection>
          </>
        )}
      </DataBoundary>
    </DetailDrawer>
  );
}
