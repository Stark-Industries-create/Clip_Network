'use client';

import React, { Suspense, useState } from 'react';
import { useSearchParams } from 'next/navigation';
import { CheckCircle2, RotateCcw, SearchX, XCircle } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { StatusBadge, type StatusTone } from '@/components/ui/status-badge';
import {
  AdminPage, DataBoundary, EmptyState, Frame, LoadingPanel, RefreshControl, Section, Segmented, queryString, useAdminData,
} from '@/components/admin/console/kit';
import { useAuth } from '@/components/providers/AuthProvider';
import { apiRequest } from '@/lib/saas-types';
import { Select } from '@/components/ui/select';

type Kind = 'ANALYSIS' | 'RENDER' | 'VERSION' | 'POST';
type State = 'WAITING' | 'RUNNING' | 'RETRYING' | 'FAILED' | 'HELD' | 'DONE' | 'CANCELLED';

interface Job {
  kind: Kind;
  id: string;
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
interface JobsPayload { jobs: Job[]; counts: Record<State, number> }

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
  { id: 'RUNNING', label: 'In progress' }, { id: 'WAITING', label: 'Waiting' }, { id: 'HELD', label: 'On hold (plan limit)' },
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
const isState = (value: string | null): value is State => STATES.some((option) => option.id === value && value !== '');

const STATE_TONE: Record<State, StatusTone> = {
  FAILED: 'danger', RETRYING: 'warning', HELD: 'warning',
  RUNNING: 'info', WAITING: 'neutral', DONE: 'success', CANCELLED: 'neutral',
};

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
  // Busy rows by key, so acting on one row leaves every other row usable.
  const [busy, setBusy] = useState<ReadonlyMap<string, 'retry' | 'cancel'>>(new Map());
  const [confirming, setConfirming] = useState<string | null>(null);
  const [bulk, setBulk] = useState<{ done: number; total: number } | null>(null);

  // Every 15 seconds while the tab is visible: jobs move on their own.
  const jobs = useAdminData<JobsPayload>(`/api/v1/admin/jobs${queryString({ state, kind })}`, { refreshMs: 15_000 });
  const data = jobs.data;

  function mark(key: string, action: 'retry' | 'cancel' | null) {
    setBusy((prev) => {
      const next = new Map(prev);
      if (action) next.set(key, action); else next.delete(key);
      return next;
    });
  }

  async function send(job: Job, action: 'retry' | 'cancel') {
    return apiRequest<{ detail: string }>(`/api/v1/admin/jobs/${job.kind}/${job.id}/${action}`, { method: 'POST', token });
  }

  async function act(job: Job, action: 'retry' | 'cancel') {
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
  const viewLabel = (id: Exclude<View, 'OTHER'>, label: string) => (id && data ? `${label} ${data.counts[id]}` : label);

  return (
    <AdminPage
      title="Clip processing"
      description="Every recording check, clip being made, new version and post across all workspaces. Try again on anything that failed; cancel anything that has not started."
      actions={<RefreshControl updatedAt={jobs.updatedAt} refreshing={jobs.refreshing} onRefresh={() => void jobs.reload()} />}
    >
      <Section
        title={STATES.find((option) => option.id === state)?.label === 'All' ? 'All items' : STATES.find((option) => option.id === state)?.label ?? 'Items'}
        count={data ? data.jobs.length : undefined}
        description="Counts cover the latest 100 of each type."
        action={retryable.length > 1 || bulk ? (
          <Button size="sm" disabled={Boolean(bulk)} onClick={() => void retryAll(retryable)} aria-live="polite">
            <RotateCcw aria-hidden className="mr-1.5 h-3 w-3" />
            {bulk ? `Trying again: ${bulk.done} of ${bulk.total} done` : `Try again on ${retryable.length} failed (not posts)`}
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
          <label className="flex items-center gap-2 text-xs text-muted-foreground">
            Type
            <Select className="h-8 rounded-md border border-border bg-background px-2 text-xs text-foreground" value={kind}
              onChange={(event) => setKind(event.target.value as Kind | '')}>
              <option value="">All types</option>
              {(Object.keys(KIND_LABEL) as Kind[]).map((k) => <option key={k} value={k}>{KIND_LABEL[k]}</option>)}
            </Select>
          </label>
        </div>

        <DataBoundary state={jobs} loading={<LoadingPanel label="Loading clip processing" rows={8} />}>
        {(data) => (
          <Frame>
            {data.jobs.length === 0 ? (
              state === 'FAILED' && !kind ? (
                <EmptyState
                  compact
                  icon={CheckCircle2}
                  className="m-4"
                  title="Nothing has failed"
                  description="Anything that fails to process shows up here so you can try it again."
                  secondary={{ label: 'Show everything', onClick: () => setState('') }}
                />
              ) : (
                <EmptyState
                  compact
                  icon={SearchX}
                  className="m-4"
                  title="Nothing matches"
                  description="Nothing has this status and type right now."
                  action={state || kind ? { label: 'Show everything', onClick: () => { setState(''); setKind(''); } } : undefined}
                />
              )
            ) : (
              <div className="overflow-x-auto">
                <table className="w-full text-left text-xs">
                  <thead className="border-b border-border">
                    <tr className="font-mono text-xs text-muted-foreground">
                      <th className="p-3.5 font-normal">Item</th>
                      <th className="p-3.5 font-normal">Workspace</th>
                      <th className="p-3.5 font-normal">Status</th>
                      <th className="p-3.5 font-normal">Progress</th>
                      <th className="p-3.5 font-normal">Last change</th>
                      <th className="p-3.5 text-right font-normal"><span className="sr-only">Actions</span></th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-border">
                    {data.jobs.map((job) => {
                      const key = jobKey(job);
                      const rowBusy = busy.get(key);
                      return (
                        <tr key={key} className="align-top">
                          <td className="p-3.5">
                            <div className="font-medium">{job.title}</div>
                            <div className="text-xs text-muted-foreground">{KIND_LABEL[job.kind]}</div>
                          </td>
                          <td className="p-3.5 text-muted-foreground">{job.workspaceName}</td>
                          <td className="p-3.5"><StatusBadge tone={STATE_TONE[job.state]} size="sm">{STATES.find((s) => s.id === job.state)?.label}</StatusBadge></td>
                          <td className="p-3.5 max-w-sm">
                            <div>{job.progress}{job.attempts !== null && job.maxAttempts !== null && job.state !== 'RUNNING' && job.attempts > 0
                              ? ` · ${job.attempts} of ${job.maxAttempts} tries used` : ''}</div>
                            {job.error && <div className="mt-1 text-xs text-destructive">{job.error}</div>}
                            {job.detail && <div className="mt-1 break-words font-mono text-[11px] text-muted-foreground" title="What the program said">{job.detail}</div>}
                            {job.note && <div className="mt-1 text-xs text-muted-foreground">{job.note}</div>}
                            {job.speed && speedText(job.speed) && <div className="mt-1 text-xs text-muted-foreground tabular-nums">{speedText(job.speed)}</div>}
                          </td>
                          <td className="p-3.5 whitespace-nowrap text-muted-foreground" title={new Date(job.updatedAt).toLocaleString()}>{ago(job.updatedAt)}</td>
                          <td className="p-3.5">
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
                          </td>
                        </tr>
                      );
                    })}
                  </tbody>
                </table>
              </div>
            )}
          </Frame>
        )}
        </DataBoundary>
      </Section>
    </AdminPage>
  );
}
