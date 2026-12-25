'use client';

import React, { Suspense, useState } from 'react';
import Link from 'next/link';
import { useSearchParams } from 'next/navigation';
import { ArrowUpToLine, CheckCircle2, RotateCcw, SearchX, XCircle } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { StatusBadge, type StatusTone } from '@/components/ui/status-badge';
import {
  AdminPage, DataBoundary, EmptyState, Frame, LoadingPanel, Pagination, RefreshControl, SearchBox, Section, Segmented, queryString, useAdminData, useDebounced,
} from '@/components/admin/console/kit';
import { useAuth } from '@/components/providers/AuthProvider';
import { apiRequest } from '@/lib/saas-types';
import { formatNumber } from '@/components/admin/console/format';
import { Select } from '@/components/ui/select';
import { Table, TableHeader, TableBody, TableRow, TableHead, TableCell } from '@/components/ui/table';
import { SplitBar, type SplitPart, type Tone } from '@/components/ui/viz';

type Kind = 'ANALYSIS' | 'RENDER' | 'VERSION' | 'POST';
type State = 'WAITING' | 'RUNNING' | 'RETRYING' | 'FAILED' | 'HELD' | 'DONE' | 'CANCELLED';

interface Job {
  kind: Kind;
  id: string;
  workspaceId: string;
  workspaceName: string;
  title: string;
  state: State;
  progress: string;
  error: string | null;
  detail: string | null;
  attempts: number | null;
  maxAttempts: number | null;
  updatedAt: string;
  canRetry: boolean;
  canCancel: boolean;
  canDoNext: boolean;
  /** Waiting work only: when its wait began. */
  since: string | null;
  note: string | null;
  speed: JobSpeed | null;
}
interface JobSpeed {
  realtimeFactor: number | null;
  analysisMinutes: number | null;
  firstClipMinutes: number | null;
  allClipsMinutes: number | null;
  firstClipAfterScanMinutes: number | null;
}
interface JobsPayload {
  jobs: Job[];
  counts: Record<State, number>;
  /** The same counts per type. */
  byKind?: Partial<Record<Kind, Record<State, number>>>;
  page: number;
  pageSize: number;
  total: number;
  /** Rows past this cannot be paged to. */
  reachable: number;
}

const STATE_FILL: Record<State, Tone> = {
  WAITING: 'soft', RUNNING: 'strong', RETRYING: 'warning', HELD: 'warning', FAILED: 'danger', DONE: 'success', CANCELLED: 'faint',
};
const MIX_ORDER: State[] = ['FAILED', 'RETRYING', 'HELD', 'RUNNING', 'WAITING', 'DONE', 'CANCELLED'];

function stateParts(counts: Record<State, number>): SplitPart[] {
  return MIX_ORDER.map((id) => ({
    key: id, label: STATES.find((option) => option.id === id)?.label ?? id, value: counts[id] ?? 0, tone: STATE_FILL[id],
  }));
}

/** Every status at once: one bar for everything, then one per type, so a pile-up in one type stands out. */
function JobMix({ data }: { data: JobsPayload }) {
  const kinds = (Object.keys(KIND_LABEL) as Kind[]).filter((k) => data.byKind?.[k]);
  const total = Object.values(data.counts).reduce((n, v) => n + v, 0);
  if (total === 0) return null;
  return (
    <Frame className="space-y-4 p-4">
      <SplitBar label="Items by status" parts={stateParts(data.counts)} />
      {kinds.length > 1 && (
        <ul className="space-y-2.5" aria-label="Items by type and status">
          {kinds.map((k) => {
            const counts = data.byKind![k]!;
            const sum = Object.values(counts).reduce((n, v) => n + v, 0);
            return (
              <li key={k} className="grid grid-cols-[minmax(0,9rem)_1fr_auto] items-center gap-3 text-sm">
                <span className="truncate text-muted-foreground">{KIND_LABEL[k]}</span>
                <SplitBar legend={false} label={`${KIND_LABEL[k]} by status`} parts={stateParts(counts)} />
                <span className="w-10 text-right font-mono text-xs tabular-nums text-muted-foreground">{formatNumber(sum)}</span>
              </li>
            );
          })}
        </ul>
      )}
    </Frame>
  );
}

/** "Scanned 12.4x faster than real time in 4.8 min · first clip after 9 min · all clips after 15 min" */
function speedText(speed: JobSpeed) {
  const parts: string[] = [];
  if (speed.realtimeFactor !== null) {
    parts.push(`Scanned ${speed.realtimeFactor}x faster than real time${speed.analysisMinutes !== null ? ` in ${speed.analysisMinutes} min` : ''}`);
  }
  if (speed.firstClipAfterScanMinutes !== null) parts.push(`first clip ${speed.firstClipAfterScanMinutes} min after the scan`);
  if (speed.firstClipMinutes !== null) parts.push(`first clip ${speed.firstClipMinutes} min after it was found`);
  if (speed.allClipsMinutes !== null) parts.push(`all clips after ${speed.allClipsMinutes} min`);
  return parts.join(' · ');
}

const KIND_LABEL: Record<Kind, string> = {
  ANALYSIS: 'Recording check', RENDER: 'Making a clip', VERSION: 'New version', POST: 'Post',
};
const STATES: { id: State | ''; label: string }[] = [
  { id: '', label: 'All' }, { id: 'FAILED', label: 'Failed' }, { id: 'RETRYING', label: 'Trying again' },
  { id: 'RUNNING', label: 'In progress' }, { id: 'WAITING', label: 'Waiting' }, { id: 'HELD', label: 'On hold' },
  { id: 'DONE', label: 'Done' }, { id: 'CANCELLED', label: 'Cancelled' },
];
/*
 * The status switch shows the three states staff act on plus All. The rarer ones (trying again, on hold, done,
 * cancelled) sit behind Other, which opens a small select, so the switch stays one short row.
 */
type View = 'FAILED' | 'RUNNING' | 'WAITING' | '' | 'OTHER';
const MAIN_VIEWS: Array<{ id: Exclude<View, 'OTHER'>; label: string }> = [
  { id: 'FAILED', label: 'Failed' }, { id: 'RUNNING', label: 'In progress' }, { id: 'WAITING', label: 'Waiting' }, { id: '', label: 'All' },
];
const OTHER_STATES: State[] = ['RETRYING', 'HELD', 'DONE', 'CANCELLED'];
const viewOf = (state: State | ''): View => (OTHER_STATES.includes(state as State) ? 'OTHER' : (state as View));
/** What a status means, where the word alone could mislead. */
const STATE_HELP: Record<State | '', string> = {
  '': 'Everything on record. Counts cover all of it, not only this page.',
  FAILED: 'Gave up. Nothing more happens unless someone tries it again.',
  RUNNING: 'Being worked on right now.',
  WAITING: 'Ready to start as soon as a worker is free. Longest wait first.',
  RETRYING: 'Did not work yet and tries again by itself.',
  HELD: 'Waits for something other than a worker: a plan, a set time, a broadcast to end, or someone to ask for it.',
  DONE: 'Finished, including recordings with nothing worth clipping.',
  CANCELLED: 'Stopped before it finished.',
};
const isState = (value: string | null): value is State => STATES.some((option) => option.id === value && value !== '');

const STATE_TONE: Record<State, StatusTone> = {
  FAILED: 'danger', RETRYING: 'warning', HELD: 'warning',
  RUNNING: 'info', WAITING: 'neutral', DONE: 'success', CANCELLED: 'neutral',
};

type Action = 'retry' | 'cancel' | 'next';

/** "Waited 3 h", in the same steps as `ago`. */
const waited = (iso: string) => `Waited ${ago(iso).replace(' ago', '').replace('just now', 'under a minute')}`;

function ago(iso: string) {
  const minutes = Math.max(0, Math.round((Date.now() - new Date(iso).getTime()) / 60_000));
  if (minutes < 1) return 'just now';
  if (minutes < 60) return `${minutes} min ago`;
  const hours = Math.round(minutes / 60);
  return hours < 24 ? `${hours} h ago` : `${Math.round(hours / 24)} d ago`;
}

// useSearchParams needs a Suspense boundary so the page can still be prerendered.
export default function AdminOperationsPage() {
  return (
    <Suspense fallback={null}>
      <OperationsConsole />
    </Suspense>
  );
}

const jobKey = (job: Job) => `${job.kind}:${job.id}`;

function OperationsConsole() {
  const { token, notify } = useAuth();
  const params = useSearchParams();
  // Links from elsewhere in the console (the overview's attention list) can open a status with ?state=.
  const initial = params?.get('state') ?? null;
  const [state, setState] = useState<State | ''>(isState(initial) ? initial : initial === '' ? '' : 'FAILED');
  const [kind, setKind] = useState<Kind | ''>('');
  const [days, setDays] = useState(params?.get('days') ?? '');
  // A workspace's page links here with only its own work.
  const [workspaceId, setWorkspaceId] = useState(params?.get('workspace') ?? '');
  const [q, setQ] = useState('');
  const search = useDebounced(q.trim(), 300);
  // A new search or filter starts again from the first page.
  const filterKey = [state, kind, days, workspaceId, search].join('|');
  const [paging, setPaging] = useState({ key: filterKey, page: 1 });
  const page = paging.key === filterKey ? paging.page : 1;
  // Busy rows by key, so acting on one row leaves every other row usable.
  const [busy, setBusy] = useState<ReadonlyMap<string, Action>>(new Map());
  const [confirming, setConfirming] = useState<string | null>(null);
  const [bulk, setBulk] = useState<{ done: number; total: number } | null>(null);

  // Every 15 seconds while the tab is visible: jobs move on their own.
  const jobs = useAdminData<JobsPayload>(`/api/v1/admin/jobs${queryString({ state, kind, days, workspaceId, q: search, page })}`, { refreshMs: 15_000 });
  const data = jobs.data;

  function mark(key: string, action: Action | null) {
    setBusy((prev) => {
      const next = new Map(prev);
      if (action) next.set(key, action); else next.delete(key);
      return next;
    });
  }

  async function send(job: Job, action: Action) {
    return apiRequest<{ detail: string }>(`/api/v1/admin/jobs/${job.kind}/${job.id}/${action}`, { method: 'POST', token });
  }

  async function act(job: Job, action: Action) {
    const key = jobKey(job);
    if (!token || busy.has(key)) return;
    mark(key, action);
    setConfirming(null);
    const res = await send(job, action);
    mark(key, null);
    if (res.ok && res.json.data) notify(`${KIND_LABEL[job.kind]}: ${res.json.data.detail}.`, 'success');
    else notify(typeof res.json.error === 'string' ? res.json.error : 'That did not work. Refresh and try again.', 'error');
    await jobs.reload();
  }

  /**
   * Tries every failed item again, one after another rather than all at once, so a wave of failures does not
   * land on the workers in a single burst and each answer can be counted.
   */
  async function retryAll(list: Job[]) {
    if (!token || bulk || list.length === 0) return;
    let failed = 0;
    const reasons = new Set<string>();
    setBulk({ done: 0, total: list.length });
    for (const [index, job] of list.entries()) {
      const key = jobKey(job);
      mark(key, 'retry');
      const res = await send(job, 'retry');
      mark(key, null);
      if (!res.ok) {
        failed += 1;
        if (typeof res.json.error === 'string') reasons.add(res.json.error);
      }
      setBulk({ done: index + 1, total: list.length });
    }
    setBulk(null);
    const worked = list.length - failed;
    if (failed === 0) notify(`Trying ${worked === 1 ? 'that item' : `all ${worked} items`} again.`, 'success');
    else notify(`${worked} of ${list.length} queued again. ${failed} could not be retried. ${[...reasons].join(' ')}`, 'error');
    await jobs.reload();
  }

  const view = viewOf(state);
  // Posts stay one at a time: a post the platform did not confirm may already be live, so each needs a look at the
  // account first, and retrying them in bulk could post the same clip twice.
  const retryable = data && state === 'FAILED' ? data.jobs.filter((job) => job.canRetry && job.kind !== 'POST') : [];
  const viewLabel = (id: Exclude<View, 'OTHER'>, label: string) => (id && data ? `${label} ${formatNumber(data.counts[id])}` : label);

  return (
    <AdminPage
      title="Clip processing"
      description="Every recording check, clip, new version and post, across all workspaces."
      actions={<RefreshControl updatedAt={jobs.updatedAt} refreshing={jobs.refreshing} onRefresh={() => void jobs.reload()} />}
    >
      <Section
        title={STATES.find((option) => option.id === state)?.label === 'All' ? 'All items' : STATES.find((option) => option.id === state)?.label ?? 'Items'}
        count={data ? formatNumber(data.total) : undefined}
        description={STATE_HELP[state]}
        action={retryable.length > 1 || bulk ? (
          <Button size="sm" disabled={Boolean(bulk)} onClick={() => void retryAll(retryable)} aria-live="polite">
            <RotateCcw aria-hidden className="mr-1.5 h-3 w-3" />
            {bulk ? `Trying again: ${bulk.done} of ${bulk.total} done` : data && data.total > data.jobs.length ? `Try the ${retryable.length} on this page again` : `Try ${retryable.length} again`}
          </Button>
        ) : undefined}
      >
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div className="flex flex-wrap items-center gap-2">
            <Segmented<View>
              label="Show by status"
              value={view}
              options={[
                ...MAIN_VIEWS.map((option) => ({ value: option.id as View, label: viewLabel(option.id, option.label) })),
                { value: 'OTHER' as View, label: 'Other' },
              ]}
              onChange={(next) => setState(next === 'OTHER' ? 'RETRYING' : next)}
            />
            {view === 'OTHER' && (
              <Select aria-label="Other status" className="h-8 rounded-md border border-border bg-background px-2 text-xs text-foreground" value={state}
                onChange={(event) => setState(event.target.value as State)}>
                {OTHER_STATES.map((id) => (
                  <option key={id} value={id}>{STATES.find((option) => option.id === id)?.label}{data ? ` (${data.counts[id]})` : ''}</option>
                ))}
              </Select>
            )}
          </div>
          <div className="flex flex-wrap items-center gap-3">
          <SearchBox value={q} onChange={setQ} placeholder="Title or workspace…" label="Search clip processing" />
          <label className="flex items-center gap-2 text-xs text-muted-foreground">
            From
            <Select className="h-8 rounded-md border border-border bg-background px-2 text-xs text-foreground" value={days} onChange={(event) => setDays(event.target.value)}>
              <option value="">Any time</option>
              <option value="1">Last 24 hours</option>
              <option value="7">Last 7 days</option>
              <option value="30">Last 30 days</option>
            </Select>
          </label>
          <label className="flex items-center gap-2 text-xs text-muted-foreground">
            Type
            <Select className="h-8 rounded-md border border-border bg-background px-2 text-xs text-foreground" value={kind}
              onChange={(event) => setKind(event.target.value as Kind | '')}>
              <option value="">All types</option>
              {(Object.keys(KIND_LABEL) as Kind[]).map((k) => <option key={k} value={k}>{KIND_LABEL[k]}</option>)}
            </Select>
          </label>
          </div>
        </div>
        {workspaceId && (
          <p className="text-xs text-muted-foreground">
            Only one workspace{data?.jobs[0] ? `: ${data.jobs[0].workspaceName}` : ''}.{' '}
            <button type="button" className="underline underline-offset-2 hover:text-foreground" onClick={() => setWorkspaceId('')}>Show every workspace</button>
          </p>
        )}

        <DataBoundary state={jobs} loading={<LoadingPanel label="Loading clip processing" rows={8} />}>
        {(data) => (
          <div className="space-y-4">
          {!state && <JobMix data={data} />}
          <Frame>
            {data.jobs.length === 0 ? (
              state === 'FAILED' && !kind && !search && !workspaceId ? (
                <EmptyState
                  compact
                  icon={CheckCircle2}
                  className="m-4"
                  title={days ? 'Nothing has failed in that time' : 'Nothing has failed'}
                  description="Anything that fails to process shows up here so you can try it again."
                  secondary={{ label: 'Show everything', onClick: () => setState('') }}
                />
              ) : (
                <EmptyState
                  compact
                  icon={SearchX}
                  className="m-4"
                  title="Nothing matches"
                  description="Nothing fits these filters right now."
                  action={state || kind || days || q || workspaceId ? { label: 'Show everything', onClick: () => { setState(''); setKind(''); setDays(''); setQ(''); setWorkspaceId(''); } } : undefined}
                />
              )
            ) : (
              <div className="overflow-x-auto">
                <Table>
                  <TableHeader>
                    <TableRow>
                      <TableHead>Item</TableHead>
                      <TableHead className="hidden sm:table-cell">Workspace</TableHead>
                      <TableHead className="hidden sm:table-cell">Status</TableHead>
                      <TableHead>Progress</TableHead>
                      <TableHead className="hidden lg:table-cell">Last change</TableHead>
                      <TableHead className="text-right"><span className="sr-only">Actions</span></TableHead>
                    </TableRow>
                  </TableHeader>
                  <TableBody>
                    {data.jobs.map((job) => {
                      const key = jobKey(job);
                      const rowBusy = busy.get(key);
                      return (
                        <TableRow key={key}>
                          <TableCell>
                            <div className="font-medium">{job.title}</div>
                            <div className="text-xs text-muted-foreground">{KIND_LABEL[job.kind]}<span className="sm:hidden"> · {job.workspaceName}</span></div>
                          </TableCell>
                          <TableCell className="hidden text-muted-foreground sm:table-cell">
                            <Link href={`/admin/workspaces?open=${job.workspaceId}`} className="outline-none hover:text-foreground hover:underline focus-visible:rounded focus-visible:ring-2 focus-visible:ring-ring">{job.workspaceName}</Link>
                          </TableCell>
                          <TableCell className="hidden sm:table-cell"><StatusBadge tone={STATE_TONE[job.state]} size="sm">{STATES.find((s) => s.id === job.state)?.label}</StatusBadge></TableCell>
                          <TableCell className="max-w-sm">
                            <div>{job.progress}{job.attempts !== null && job.maxAttempts !== null && job.state !== 'RUNNING' && job.attempts > 0
                              ? ` · ${job.attempts} of ${job.maxAttempts} tries used` : ''}</div>
                            {job.error && <div className="mt-1 text-xs text-destructive">{job.error}</div>}
                            {job.detail && (
                              <details className="mt-1 text-xs text-muted-foreground">
                                <summary className="cursor-pointer hover:text-foreground">What the program said</summary>
                                <p className="mt-1 break-words font-mono">{job.detail}</p>
                              </details>
                            )}
                            {job.note && <div className="mt-1 text-xs text-muted-foreground">{job.note}</div>}
                            {job.speed && speedText(job.speed) && <div className="mt-1 text-xs text-muted-foreground tabular-nums">{speedText(job.speed)}</div>}
                          </TableCell>
                          <TableCell className="hidden whitespace-nowrap text-muted-foreground lg:table-cell" title={new Date(job.since ?? job.updatedAt).toLocaleString()}>{job.since ? waited(job.since) : ago(job.updatedAt)}</TableCell>
                          <TableCell>
                            <div className="flex flex-wrap justify-end gap-2">
                              {job.canRetry && confirming === `${key}:retry` ? (
                                <>
                                  <Button size="sm" variant="destructive" disabled={Boolean(rowBusy)} onClick={() => void act(job, 'retry')}>Not there, post it</Button>
                                  <Button size="sm" variant="ghost" onClick={() => setConfirming(null)}>Back</Button>
                                </>
                              ) : job.canRetry && (
                                <Button size="sm" variant="outline" disabled={Boolean(rowBusy)}
                                  onClick={() => (job.kind === 'POST' && job.note ? setConfirming(`${key}:retry`) : void act(job, 'retry'))}>
                                  <RotateCcw className="mr-1.5 h-3 w-3" /> {rowBusy === 'retry' ? 'Trying again…' : 'Try again'}
                                </Button>
                              )}
                              {job.canDoNext && confirming !== key && (
                                <Button size="sm" variant="outline" disabled={Boolean(rowBusy)} title="Starts when a worker is free. Paid workspaces still go first." onClick={() => void act(job, 'next')}>
                                  <ArrowUpToLine className="mr-1.5 h-3 w-3" /> {rowBusy === 'next' ? 'Moving…' : 'Do next'}
                                </Button>
                              )}
                              {job.canCancel && (confirming === key ? (
                                <>
                                  <Button size="sm" variant="destructive" disabled={Boolean(rowBusy)} onClick={() => void act(job, 'cancel')}>
                                    {rowBusy === 'cancel' ? 'Cancelling…' : 'Yes, cancel'}
                                  </Button>
                                  <Button size="sm" variant="ghost" onClick={() => setConfirming(null)}>Keep</Button>
                                </>
                              ) : (
                                <Button size="sm" variant="ghost" disabled={Boolean(rowBusy)} onClick={() => setConfirming(key)}>
                                  <XCircle className="mr-1.5 h-3 w-3" /> Cancel
                                </Button>
                              ))}
                            </div>
                          </TableCell>
                        </TableRow>
                      );
                    })}
                  </TableBody>
                </Table>
                <Pagination page={data.page} pageSize={data.pageSize} total={data.reachable} onPage={(next) => setPaging({ key: filterKey, page: next })} />
                {data.total > data.reachable && <p className="px-4 pb-3 text-xs text-muted-foreground">Only the first {formatNumber(data.reachable)} can be paged through. Search or filter to reach the rest.</p>}
              </div>
            )}
          </Frame>
          </div>
        )}
        </DataBoundary>
      </Section>
    </AdminPage>
  );
}
