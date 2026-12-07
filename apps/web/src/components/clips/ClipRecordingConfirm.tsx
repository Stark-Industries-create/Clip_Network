'use client';

import React, { useEffect, useState } from 'react';
import Link from 'next/link';
import { Loader2 } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { useAuth } from '@/components/providers/AuthProvider';
import { apiRequest } from '@/lib/saas-types';
import { upgradeHref } from '@/lib/upgrade';
import { cn } from '@/lib/utils';

/** What clipping a recording uses (`GET /api/v1/monitor/videos/:id/clip-estimate`). */
interface Estimate {
  title: string;
  durationSec: number | null;
  hoursNeeded: number | null;
  hoursLeft: number;
  monthlyHours: number;
  maxRecordingHours: number;
  clipsLeft: number;
  clipMode?: 'MOMENTS' | 'AUTOPILOT';
  verdict: 'OK' | 'UNKNOWN_LENGTH' | 'TOO_LONG' | 'NOT_ENOUGH_HOURS' | 'NO_CLIPS_LEFT';
  message: string;
}

const length = (sec: number) => {
  const h = Math.floor(sec / 3600);
  const m = Math.round((sec % 3600) / 60);
  return h ? `${h} h ${m} min` : `${m} min`;
};

/**
 * Asked before a recording is clipped by hand: which recording it is, how long it is, what it uses from
 * this month's plan and whether it can start now. Clip length, style and posting come from the creator's
 * settings, linked for anyone who wants to change them first; nothing else needs deciding here.
 */
export function ClipRecordingConfirm({ videoId, creatorId, onDone, onCancel, className }: {
  videoId: string; creatorId: string; onDone: () => void | Promise<void>; onCancel: () => void; className?: string;
}) {
  const { token, notify, workspace } = useAuth();
  const [estimate, setEstimate] = useState<Estimate | null>(null);
  const [failed, setFailed] = useState(false);
  const [queueing, setQueueing] = useState(false);

  useEffect(() => {
    if (!token) return;
    void apiRequest<Estimate>(`/api/v1/monitor/videos/${encodeURIComponent(videoId)}/clip-estimate`, { token }).then((res) => {
      if (res.ok && res.json.data) setEstimate(res.json.data); else setFailed(true);
    });
  }, [token, videoId]);

  async function queue() {
    if (!token || queueing) return;
    setQueueing(true);
    const res = await apiRequest(`/api/v1/monitor/videos/${encodeURIComponent(videoId)}/clip`, { method: 'POST', token });
    setQueueing(false);
    if (res.ok) {
      notify(moments ? 'Added. Its best moments appear on the video page as soon as they are found.'
        : 'Added. Its first clips appear in the Approval queue as soon as they are ready.', 'success');
      await onDone();
    } else {
      notify(typeof res.json.error === 'string' ? res.json.error : 'Could not start clipping this recording. Try again.', 'error');
    }
  }

  // Moments first: finding moments uses no clips, so only the recording's length and hours can make it wait.
  const moments = estimate?.clipMode !== 'AUTOPILOT';
  const waits = estimate && (moments ? ['TOO_LONG', 'NOT_ENOUGH_HOURS'] : ['TOO_LONG', 'NOT_ENOUGH_HOURS', 'NO_CLIPS_LEFT']).includes(estimate.verdict);
  return (
    <div role="region" aria-label="Clip this recording" className={cn('space-y-2 rounded-md border border-border bg-background p-3 text-xs', className)}>
      {!estimate && !failed && <p role="status" className="flex items-center gap-2 text-muted-foreground"><Loader2 className="h-3.5 w-3.5 animate-spin" /> Checking your plan…</p>}
      {failed && <p className="text-muted-foreground">Could not check your plan right now. You can still add it; plan limits apply when it is clipped.</p>}
      {estimate && (
        <>
          <p className="font-medium">{estimate.title}</p>
          <p className="text-muted-foreground">
            {estimate.durationSec !== null ? `${length(estimate.durationSec)} · ` : ''}The whole recording is checked for moments.
          </p>
          <p className={waits ? 'text-warning' : 'text-foreground'}>
            {estimate.message}
            {waits && <> <Link href={upgradeHref(workspace?.planTier)} className="whitespace-nowrap font-medium text-primary underline underline-offset-2">Upgrade to clip it now</Link></>}
          </p>
          <p className="text-muted-foreground">
            {estimate.clipsLeft} clips left this month. Clip length, style and where clips post come from{' '}
            <Link href={`/creators/${encodeURIComponent(creatorId)}`} className="underline">the creator&apos;s settings</Link>.
          </p>
        </>
      )}
      <div className="flex gap-2 pt-1">
        <Button size="sm" disabled={queueing || (!estimate && !failed)} onClick={() => void queue()}>
          {queueing ? 'Adding…' : waits ? 'Add it and wait' : moments ? 'Find moments' : 'Clip it'}
        </Button>
        <Button size="sm" variant="ghost" disabled={queueing} onClick={onCancel}>Cancel</Button>
      </div>
    </div>
  );
}
