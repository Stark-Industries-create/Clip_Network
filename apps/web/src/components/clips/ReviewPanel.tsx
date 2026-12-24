'use client';

import { PlanOffer, useAutomationPlan } from '@/components/PlanOffer';
import React, { useCallback, useEffect, useState } from 'react';
import { ChevronDown } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Label } from '@/components/ui/label';
import { useAuth } from '@/components/providers/AuthProvider';
import { apiRequest } from '@/lib/saas-types';
import { timeZoneName, toLocalInput } from '@/components/publishing/PostEditor';
import { Input, Textarea } from '@/components/ui/input';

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

/**
 * The parts of a decision most people never need, behind one quiet line under the buttons: a posting time, a note for
 * the team, sending the clip back, and approving it without posting. The note and the time also go with the buttons
 * above, so the page holds them.
 */
export function ReviewOptions({ note, onNote, postAt, onPostAt, busy, onAskForChanges, onApproveOnly }: {
  note: string;
  onNote: (value: string) => void;
  postAt: string;
  /** Left out when an approval has nothing to post, or its accounts and time are chosen in the account window. */
  onPostAt?: ((value: string) => void) | undefined;
  busy: boolean;
  onAskForChanges: () => void;
  onApproveOnly?: (() => void) | undefined;
}) {
  const automation = useAutomationPlan();
  return (
    <details className="group/more border-t border-border pt-1">
      <summary className="flex min-h-10 cursor-pointer list-none items-center gap-1.5 rounded-sm text-sm text-muted-foreground outline-none hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring [&::-webkit-details-marker]:hidden">
        <ChevronDown aria-hidden className="h-4 w-4 -rotate-90 transition-transform group-open/more:rotate-0 motion-reduce:transition-none" /> More options
      </summary>
      <div className="space-y-4 pt-2">
        {onPostAt && !automation && <PlanOffer>Clips post as soon as you approve. Picking a time is part of Starter.</PlanOffer>}
        {onPostAt && automation && (
          <div className="space-y-1">
            <Label htmlFor="review-post-at">Post at a time</Label>
            <div className="flex flex-wrap items-center gap-2">
              <Input id="review-post-at" type="datetime-local" value={postAt} disabled={busy} aria-describedby="review-post-at-help"
                min={toLocalInput(new Date().toISOString())} onChange={(e) => onPostAt(e.target.value)}
                className="h-10 w-auto" />
              {postAt && <Button variant="ghost" className="h-10" disabled={busy} onClick={() => onPostAt('')}>Post right away</Button>}
            </div>
            <p id="review-post-at-help" className="text-xs text-muted-foreground">
              {postAt ? `Your time zone: ${timeZoneName()}. An account with its own time keeps it.` : 'Leave it empty to post as soon as you approve.'}
            </p>
          </div>
        )}
        <div className="space-y-1">
          <Label htmlFor="review-notes">Note for the team</Label>
          <Textarea id="review-notes" rows={2} maxLength={500} value={note} disabled={busy} onChange={(e) => onNote(e.target.value)}
            placeholder="What to change, or why you decided" />
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <Button variant="outline" className="h-10" disabled={busy || !note.trim()} onClick={onAskForChanges} aria-describedby={note.trim() ? undefined : 'ask-help'}>Ask for changes</Button>
          {onApproveOnly && <Button variant="outline" className="h-10" disabled={busy} onClick={onApproveOnly}>Approve without posting</Button>}
        </div>
        {!note.trim() && <p id="ask-help" className="text-xs text-muted-foreground">To ask for changes, write in the note what to change.</p>}
      </div>
    </details>
  );
}

/** Who approved, rejected, asked for changes or edited which version, and why. */
export function ReviewHistory({ clipId, refreshKey }: {
  clipId: string;
  /** Changes when something on the page may have added history (a decision or a new version). */
  refreshKey: string;
}) {
  const { token } = useAuth();
  const [events, setEvents] = useState<ReviewEventRow[] | null>(null);
  const [failed, setFailed] = useState(false);

  const load = useCallback(async () => {
    if (!token) return;
    const res = await apiRequest<ReviewEventRow[]>(`/api/v1/clips/${clipId}/reviews`, { token }).catch(() => null);
    if (res?.ok && res.json.data) setEvents(res.json.data);
    setFailed(!res?.ok || !res.json.data);
  }, [token, clipId]);

  useEffect(() => { void load(); }, [load, refreshKey]);

  return (
    <div className="space-y-2 p-5">
      {failed && (
        <div role="alert" className="flex items-center gap-2 text-sm">
          <span>Could not load the review history.</span>
          <Button size="sm" variant="outline" onClick={() => void load()}>Try again</Button>
        </div>
      )}
      {!events && !failed && <p role="status" className="text-xs text-muted-foreground">Loading…</p>}
      {events?.length === 0 && <p className="text-xs text-muted-foreground">No decisions or edits yet.</p>}
      <ol className="space-y-3">
        {events?.map((e) => (
          <li key={e.id} className="text-xs">
            <p>
              <span className="font-medium">{e.actorName}</span> {ACTION_TEXT[e.action]} version {e.clipVersion}
              <span className="text-muted-foreground"> · {new Date(e.createdAt).toLocaleString()}</span>
            </p>
            {e.notes && <p className="mt-1 rounded bg-muted px-2 py-1 text-sm [overflow-wrap:anywhere]">“{e.notes}”</p>}
          </li>
        ))}
      </ol>
    </div>
  );
}
