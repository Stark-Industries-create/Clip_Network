'use client';

import React, { useCallback, useEffect, useState } from 'react';
import { CheckCircle2, Loader2, MessageSquare, XCircle } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Label } from '@/components/ui/label';
import { Panel } from '@/components/ui/section';
import { useAuth } from '@/components/providers/AuthProvider';
import { apiRequest } from '@/lib/saas-types';
import { fromLocalInput, timeZoneName, toLocalInput } from '@/components/publishing/PostEditor';

interface ReviewEventRow {
  id: string;
  action: 'APPROVE' | 'REJECT' | 'REQUEST_CHANGES' | 'EDIT' | 'REGENERATE';
  clipVersion: number;
  notes: string | null;
  createdAt: string;
  actorName: string;
}

const ACTION_TEXT: Record<ReviewEventRow['action'], string> = {
  APPROVE: 'approved', REJECT: 'rejected', REQUEST_CHANGES: 'asked for changes to',
  EDIT: 'edited', REGENERATE: 'made again',
};

export type Decision = 'APPROVED' | 'REJECTED' | 'CHANGES_REQUESTED';

/**
 * Review decisions with an optional note (shown to the team in the history below), and the clip's review
 * history: who approved, rejected, asked for changes or edited which version, and why.
 */
export function ReviewPanel({ clipId, canDecide, canApprove, canRequestChanges, refreshKey, onDecided, hasDestinations = true }: {
  /** The clip already has accounts to post to. Without any, approval posts only where the creator's rules send it. */
  hasDestinations?: boolean;
  clipId: string;
  /** The person's role allows reviewing. */
  canDecide: boolean;
  /** The clip is finished, passes its brand check and is waiting for review. */
  canApprove: boolean;
  canRequestChanges: boolean;
  /** Changes when something on the page may have added history (a decision or a new version). */
  refreshKey: string;
  onDecided: (decision: Decision) => Promise<void> | void;
}) {
  const { token, notify } = useAuth();
  const [notes, setNotes] = useState('');
  const [postAt, setPostAt] = useState('');
  const [busy, setBusy] = useState(false);
  const [confirmReject, setConfirmReject] = useState(false);
  const [events, setEvents] = useState<ReviewEventRow[] | null>(null);
  const [historyError, setHistoryError] = useState(false);

  const loadHistory = useCallback(async () => {
    if (!token) return;
    const res = await apiRequest<ReviewEventRow[]>(`/api/v1/clips/${clipId}/reviews`, { token });
    if (res.ok && res.json.data) {
      setEvents(res.json.data);
      setHistoryError(false);
    } else {
      setHistoryError(true);
    }
  }, [token, clipId]);

  useEffect(() => { void loadHistory(); }, [loadHistory, refreshKey]);

  async function decide(decision: Decision) {
    if (!token) return;
    setBusy(true);
    const res = await apiRequest(`/api/v1/clips/${clipId}/decision`, {
      method: 'POST', token, body: {
        decision, ...(notes.trim() ? { notes: notes.trim() } : {}),
        ...(decision === 'APPROVED' && fromLocalInput(postAt) ? { scheduledFor: fromLocalInput(postAt) } : {}),
      },
    });
    setBusy(false);
    setConfirmReject(false);
    if (!res.ok) {
      notify(typeof res.json.error === 'string' ? res.json.error : 'Something went wrong. Try again.', 'error');
      return;
    }
    setNotes('');
    setPostAt('');
    await onDecided(decision);
    await loadHistory();
  }

  const showActions = canDecide && (canApprove || canRequestChanges);
  return (
    <Panel title="Review" bodyClassName="space-y-4">
      {showActions && (
        <div className="space-y-3">
          <div className="space-y-1">
            <Label htmlFor="review-notes">Note (optional)</Label>
            <textarea id="review-notes" rows={2} maxLength={500} value={notes} disabled={busy}
              onChange={(e) => setNotes(e.target.value)}
              placeholder="What to change, or why you decided"
              className="w-full rounded-md border border-border bg-background px-3 py-2 text-sm" />
          </div>
          {canApprove && (
            <div className="space-y-1">
              <Label htmlFor="review-post-at">Post at (optional, {timeZoneName()})</Label>
              <input id="review-post-at" type="datetime-local" value={postAt} disabled={busy}
                min={toLocalInput(new Date().toISOString())} onChange={(e) => setPostAt(e.target.value)}
                className="block h-9 rounded-md border border-border bg-background px-2 text-sm" />
              <p className="text-xs text-muted-foreground">
                {postAt ? 'Every destination posts at this time. You can move each one later.' : 'Leave empty to post as soon as you approve.'}
                {!hasDestinations && ' No accounts are picked yet: it posts only to the creator’s usual accounts, if any are set.'}
              </p>
            </div>
          )}
          <div className="flex flex-wrap gap-2">
            {canApprove && (
              <Button size="sm" disabled={busy} onClick={() => void decide('APPROVED')}>
                {busy ? <Loader2 className="mr-1.5 h-3.5 w-3.5 animate-spin" /> : <CheckCircle2 className="mr-1.5 h-3.5 w-3.5" />} {postAt ? 'Approve and schedule' : 'Approve and post'}
              </Button>
            )}
            {canRequestChanges && (
              <Button size="sm" variant="outline" disabled={busy || !notes.trim()} onClick={() => void decide('CHANGES_REQUESTED')}
                title={notes.trim() ? undefined : 'Write what to change first'}>
                <MessageSquare className="mr-1.5 h-3.5 w-3.5" /> Ask for changes
              </Button>
            )}
            {canApprove && (!confirmReject ? (
              <Button size="sm" variant="outline" disabled={busy} onClick={() => setConfirmReject(true)}>
                <XCircle className="mr-1.5 h-3.5 w-3.5" /> Reject
              </Button>
            ) : (
              <Button size="sm" variant="destructive" disabled={busy} onClick={() => void decide('REJECTED')}>Confirm reject</Button>
            ))}
          </div>
          {canRequestChanges && !notes.trim() && (
            <p className="text-xs text-muted-foreground">To ask for changes, write what to change in the note.</p>
          )}
        </div>
      )}

      <div className="space-y-2 border-t border-border pt-3">
        <h3 className="text-xs font-medium text-muted-foreground">History</h3>
        {historyError && (
          <div role="alert" className="flex items-center gap-2 text-xs">
            <span>Could not load the review history.</span>
            <Button size="sm" variant="outline" className="h-7" onClick={() => void loadHistory()}>Retry</Button>
          </div>
        )}
        {!events && !historyError && <p className="text-xs text-muted-foreground">Loading…</p>}
        {events?.length === 0 && <p className="text-xs text-muted-foreground">No decisions or edits yet.</p>}
        <ol className="space-y-2">
          {events?.map((e) => (
            <li key={e.id} className="text-xs">
              <p>
                <span className="font-medium">{e.actorName}</span> {ACTION_TEXT[e.action]} version {e.clipVersion}
                <span className="text-muted-foreground"> · {new Date(e.createdAt).toLocaleString()}</span>
              </p>
              {e.notes && <p className="mt-0.5 rounded bg-muted px-2 py-1 text-muted-foreground">“{e.notes}”</p>}
            </li>
          ))}
        </ol>
      </div>
    </Panel>
  );
}
