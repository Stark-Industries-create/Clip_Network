'use client';

import React, { useCallback, useEffect, useState } from 'react';
import { CheckCircle2, RotateCcw, SearchX, XCircle } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { StatusBadge, type StatusTone } from '@/components/ui/status-badge';
import { EmptyState } from '@/components/ui/empty-state';
import { AppShell } from '@/components/layout/AppShell';
import { AdminSubnav } from '@/components/admin/AdminSubnav';
import { useAuth } from '@/components/providers/AuthProvider';
import { apiRequest } from '@/lib/saas-types';
import { cn } from '@/lib/utils';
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

export default function AdminOperationsPage() {
  const { token, notify } = useAuth();
  const [data, setData] = useState<JobsPayload | null>(null);
  const [loadError, setLoadError] = useState(false);
  const [state, setState] = useState<State | ''>('FAILED');
  const [kind, setKind] = useState<Kind | ''>('');
  const [busy, setBusy] = useState<string | null>(null);
  const [confirming, setConfirming] = useState<string | null>(null);

  const load = useCallback(async () => {
    if (!token) return;
    const params = new URLSearchParams();
    if (state) params.set('state', state);
    if (kind) params.set('kind', kind);
    const query = params.toString();
    const res = await apiRequest<JobsPayload>(`/api/v1/admin/jobs${query ? `?${query}` : ''}`, { token });
    if (res.ok && res.json.data) { setData(res.json.data); setLoadError(false); } else setLoadError(true);
  }, [token, state, kind]);

  // Every 15 seconds while the tab is visible: jobs move on their own.
  useEffect(() => {
    void load();
    const timer = setInterval(() => { if (document.visibilityState === 'visible') void load(); }, 15_000);
    return () => clearInterval(timer);
  }, [load]);

  async function act(job: Job, action: 'retry' | 'cancel') {
    if (!token || busy) return;
    setBusy(`${job.id}:${action}`);
    setConfirming(null);
    const res = await apiRequest<{ detail: string }>(`/api/v1/admin/jobs/${job.kind}/${job.id}/${action}`, { method: 'POST', token });
    setBusy(null);
    if (res.ok && res.json.data) notify(`${KIND_LABEL[job.kind]}: ${res.json.data.detail}.`, 'success');
    else notify(typeof res.json.error === 'string' ? res.json.error : 'That did not work. Refresh and try again.', 'error');
    await load();
  }

  return (
    <AppShell
      title="Clip processing"
      subtitle="Every recording check, clip being made, new version and post across all workspaces. Try again on anything that failed; cancel anything that has not started."
      breadcrumb="Admin / Clip processing"
      requireSuperAdmin
    >
      <AdminSubnav />

      <div className="space-y-4">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div className="flex flex-wrap gap-1.5" role="tablist" aria-label="Show by status">
            {STATES.map((option) => (
              <button key={option.id || 'all'} type="button" role="tab" aria-selected={state === option.id}
                onClick={() => setState(option.id)}
                className={cn('rounded-full border px-3 py-1 text-xs',
                  state === option.id ? 'border-primary bg-primary/10 text-foreground' : 'border-border text-muted-foreground hover:text-foreground')}>
                {option.label}
                {option.id && data ? <span className="ml-1.5 tabular-nums text-muted-foreground">{data.counts[option.id]}</span> : null}
              </button>
            ))}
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
        <p className="text-[11px] text-muted-foreground">Counts cover the latest 100 of each type.</p>

        {loadError && (
          <div role="alert" className="flex items-center gap-3 text-sm">
            <span>Could not load the list.</span>
            <Button size="sm" variant="outline" onClick={() => void load()}>Try again</Button>
          </div>
        )}
        {!data && !loadError && <p role="status" className="text-xs text-muted-foreground">Loading…</p>}

        {data && (
          <div className="rounded-lg border border-border bg-card overflow-hidden">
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
                    <tr className="font-mono text-[11px] text-muted-foreground">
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
                      const key = `${job.kind}:${job.id}`;
                      return (
                        <tr key={key} className="align-top">
                          <td className="p-3.5">
                            <div className="font-medium">{job.title}</div>
                            <div className="text-[11px] text-muted-foreground">{KIND_LABEL[job.kind]}</div>
                          </td>
                          <td className="p-3.5 text-muted-foreground">{job.workspaceName}</td>
                          <td className="p-3.5"><StatusBadge tone={STATE_TONE[job.state]} size="sm">{STATES.find((s) => s.id === job.state)?.label}</StatusBadge></td>
                          <td className="p-3.5 max-w-sm">
                            <div>{job.progress}{job.attempts !== null && job.maxAttempts !== null && job.state !== 'RUNNING' && job.attempts > 0
                              ? ` · ${job.attempts} of ${job.maxAttempts} tries used` : ''}</div>
                            {job.error && <div className="mt-1 text-[11px] text-destructive">{job.error}</div>}
                            {job.note && <div className="mt-1 text-[11px] text-muted-foreground">{job.note}</div>}
                            {job.speed && speedText(job.speed) && <div className="mt-1 text-[11px] text-muted-foreground tabular-nums">{speedText(job.speed)}</div>}
                          </td>
                          <td className="p-3.5 whitespace-nowrap text-muted-foreground" title={new Date(job.updatedAt).toLocaleString()}>{ago(job.updatedAt)}</td>
                          <td className="p-3.5">
                            <div className="flex flex-wrap justify-end gap-2">
                              {job.canRetry && (
                                <Button size="sm" variant="outline" disabled={Boolean(busy)} onClick={() => void act(job, 'retry')}>
                                  <RotateCcw className="mr-1.5 h-3 w-3" /> {busy === `${job.id}:retry` ? 'Trying again…' : 'Try again'}
                                </Button>
                              )}
                              {job.canCancel && (confirming === key ? (
                                <>
                                  <Button size="sm" variant="destructive" disabled={Boolean(busy)} onClick={() => void act(job, 'cancel')}>
                                    {busy === `${job.id}:cancel` ? 'Cancelling…' : 'Yes, cancel'}
                                  </Button>
                                  <Button size="sm" variant="ghost" onClick={() => setConfirming(null)}>Keep</Button>
                                </>
                              ) : (
                                <Button size="sm" variant="ghost" disabled={Boolean(busy)} onClick={() => setConfirming(key)}>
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
          </div>
        )}
      </div>
    </AppShell>
  );
}
