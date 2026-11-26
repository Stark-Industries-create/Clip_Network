'use client';

import React, { useCallback, useEffect, useState } from 'react';
import Link from 'next/link';
import { CheckCircle2, Eye, XCircle } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Badge } from '@/components/ui/badge';
import { AutopilotButton } from '@/components/AutopilotButton';
import { AppShell } from '@/components/layout/AppShell';
import { useAuth } from '@/components/providers/AuthProvider';
import { apiRequest, type ClipJob } from '@/lib/saas-types';
import { ProfilePhoto, Thumbnail } from '@/components/ui/profile-photo';
import { PipelineList } from '@/components/PipelineStatus';
import { ComplianceBadge } from '@/components/campaigns/ComplianceBits';

export default function ApprovalsQueuePage() {
  const { token, notify, permissions } = useAuth();
  const canReview = permissions.includes('clip.review');
  const [clips, setClips] = useState<ClipJob[]>([]);
  const [selected, setSelected] = useState<Set<string>>(new Set());
  const [bulkBusy, setBulkBusy] = useState(false);
  const [confirmBulkReject, setConfirmBulkReject] = useState(false);
  const [loadState, setLoadState] = useState<'loading' | 'ready' | 'error'>('loading');
  const [deciding, setDeciding] = useState<string | null>(null);

  const load = useCallback(async () => {
    if (!token) return;
    const res = await apiRequest<ClipJob[]>('/api/v1/clips', { token });
    if (res.ok && res.json.data) {
      // Flagged clips (a quality issue such as a cut-off sentence) also wait for a person.
      const waiting = res.json.data.filter((c) => c.executionStatus === 'COMPLETED' && ['AWAITING_APPROVAL', 'NEEDS_REVIEW'].includes(c.approvalStatus));
      setClips(waiting);
      // Keep only selections that are still waiting.
      setSelected((prev) => new Set([...prev].filter((id) => waiting.some((c) => c.id === id))));
    }
    setLoadState(res.ok && res.json.data ? 'ready' : 'error');
  }, [token]);

  useEffect(() => {
    void load();
  }, [load]);

  async function decide(id: string, decision: 'APPROVED' | 'REJECTED') {
    if (!token || deciding) return;
    setDeciding(id);
    const res = await apiRequest(`/api/v1/clips/${id}/decision`, {
      method: 'POST',
      token,
      body: { decision },
    });
    if (res.ok) {
      notify(`Clip ${decision === 'APPROVED' ? 'approved' : 'rejected'}.`, 'success');
    } else {
      // e.g. someone else already decided on this clip; reload so the list matches reality.
      notify(typeof res.json.error === 'string' ? res.json.error : 'Could not save your decision. Try again.', 'error');
    }
    await load();
    setDeciding(null);
  }

  async function decideSelected(action: 'APPROVE' | 'REJECT') {
    if (!token || bulkBusy || selected.size === 0) return;
    setBulkBusy(true);
    const res = await apiRequest<{ succeeded: number; failed: number; results: { clipId: string; ok: boolean; error?: string }[] }>(
      '/api/v1/clips/bulk', { method: 'POST', token, body: { action, clipIds: [...selected] } },
    );
    setBulkBusy(false);
    setConfirmBulkReject(false);
    if (!res.ok || !res.json.data) {
      notify(typeof res.json.error === 'string' ? res.json.error : 'Could not save your decisions. Try again.', 'error');
      return;
    }
    const { succeeded, failed, results } = res.json.data;
    const verb = action === 'APPROVE' ? 'Approved' : 'Rejected';
    if (failed === 0) {
      notify(`${verb} ${succeeded} ${succeeded === 1 ? 'clip' : 'clips'}.`, 'success');
    } else {
      const firstError = results.find((r) => !r.ok)?.error ?? 'Some clips could not be decided.';
      notify(`${verb} ${succeeded}. ${failed} not changed: ${firstError}`, 'error');
    }
    setSelected(new Set());
    await load();
  }

  const selectable = clips.filter((c) => c.compliancePassed);
  const allSelected = selectable.length > 0 && selectable.every((c) => selected.has(c.id));
  const toggle = (id: string) => setSelected((prev) => {
    const next = new Set(prev);
    if (next.has(id)) next.delete(id); else next.add(id);
    return next;
  });

  return (
    <AppShell
      title="Approval Queue"
      subtitle="Check each clip before it is posted to your accounts."
      breadcrumb="OPERATIONS / APPROVAL QUEUE"
      actions={<AutopilotButton />}
    >
      <PipelineList className="mb-6" />
      {loadState === 'error' && (
        <div role="alert" className="mb-4 flex items-center gap-3 text-sm">
          <span>Could not load clips waiting for approval.</span>
          <Button size="sm" variant="outline" onClick={() => void load()}>Retry</Button>
        </div>
      )}
      {clips.length === 0 ? loadState === 'loading' ? (
        <p role="status" className="text-sm text-muted-foreground">Loading clips waiting for approval…</p>
      ) : loadState === 'ready' && (
        <div className="rounded-lg border border-dashed border-border p-12 text-center space-y-2">
          <p className="text-sm font-medium">All caught up</p>
          <p className="text-xs text-muted-foreground">No clips are waiting for your approval.</p>
        </div>
      ) : (
        <div className="divide-y divide-border rounded-lg border border-border bg-card">
          {canReview && (
            <div className="flex flex-wrap items-center gap-3 p-3 text-xs">
              <label className="flex items-center gap-2">
                <input type="checkbox" checked={allSelected} disabled={bulkBusy || selectable.length === 0}
                  onChange={() => setSelected(allSelected ? new Set() : new Set(selectable.map((c) => c.id)))} />
                Select all that pass their checks ({selectable.length})
              </label>
              {selected.size > 0 && (
                <div className="ml-auto flex items-center gap-2">
                  <span className="text-muted-foreground">{selected.size} selected</span>
                  <Button size="sm" disabled={bulkBusy} onClick={() => void decideSelected('APPROVE')}>
                    <CheckCircle2 className="mr-1 h-3.5 w-3.5" /> Approve selected
                  </Button>
                  {!confirmBulkReject ? (
                    <Button size="sm" variant="outline" disabled={bulkBusy} onClick={() => setConfirmBulkReject(true)}>
                      <XCircle className="mr-1 h-3.5 w-3.5" /> Reject selected
                    </Button>
                  ) : (
                    <Button size="sm" variant="destructive" disabled={bulkBusy} onClick={() => void decideSelected('REJECT')}>
                      Confirm reject {selected.size}
                    </Button>
                  )}
                </div>
              )}
            </div>
          )}
          {clips.map((c) => (
            <div key={c.id} className="flex flex-wrap items-center justify-between gap-4 p-4">
              {canReview && (
                <input type="checkbox" aria-label={`Select ${c.title}`} checked={selected.has(c.id)}
                  disabled={bulkBusy || !c.compliancePassed} onChange={() => toggle(c.id)} />
              )}
              <Link href={`/clips/${c.id}`} className="flex min-w-0 flex-1 items-center gap-4">
                <div className="relative shrink-0">
                  <Thumbnail src={c.thumbnailUrl ?? c.sourceVideo?.thumbnailUrl} className="h-[72px] w-32" />
                  <span className="absolute bottom-1 right-1 rounded bg-black/75 px-1 font-mono text-[10px] text-white">{Math.round(c.durationSec)}s</span>
                </div>
                <div className="min-w-0 space-y-1">
                  <div className="line-clamp-2 text-sm font-medium hover:text-primary">{c.title}</div>
                  <div className="flex items-center gap-2 text-xs text-muted-foreground">
                    <ProfilePhoto src={c.creator?.avatarUrl} name={c.creator?.displayName ?? 'Creator'} size={18} />
                    <span>{c.creator?.displayName ?? 'Creator'}</span>
                    <span>·</span>
                    <span>Score {c.complianceScore}/100</span>
                    {c.campaignStatus && <ComplianceBadge status={c.campaignStatus} className="px-2 py-0 text-[10px]" />}
                  </div>
                  {c.qualityIssue && <div className="text-xs text-warning">Check before approving: {c.qualityIssue}</div>}
                </div>
              </Link>
              <div className="flex items-center gap-2">
                <Badge variant="outline">{c.approvalStatus === 'NEEDS_REVIEW' ? 'Flagged' : c.compliancePassed ? 'Passed checks' : 'Failed checks'}</Badge>
                <Button size="sm" variant="ghost" asChild>
                  <Link href={`/clips/${c.id}`}><Eye className="mr-1 h-3.5 w-3.5" /> Open</Link>
                </Button>
                {canReview && (
                  <>
                    <Button size="sm" disabled={!c.compliancePassed || deciding !== null || bulkBusy} onClick={() => decide(c.id, 'APPROVED')}>
                      <CheckCircle2 className="mr-1 h-3.5 w-3.5" /> Approve
                    </Button>
                    <Button size="sm" variant="outline" disabled={deciding !== null || bulkBusy} onClick={() => decide(c.id, 'REJECTED')}>
                      <XCircle className="mr-1 h-3.5 w-3.5" /> Reject
                    </Button>
                  </>
                )}
              </div>
            </div>
          ))}
        </div>
      )}
    </AppShell>
  );
}
