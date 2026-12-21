'use client';

import React, { useState } from 'react';
import { Loader2, PauseCircle, PlayCircle } from 'lucide-react';
import { Alert } from '@/components/ui/alert';
import { Button } from '@/components/ui/button';
import { useConfirm } from '@/components/ui/dialog';
import { Input } from '@/components/ui/input';
import { useAuth } from '@/components/providers/AuthProvider';
import { apiRequest } from '@/lib/saas-types';
import { cn } from '@/lib/utils';
import { timeAgo } from './format';
import { useAdminData } from './kit';

// Shape from GET/PUT /api/v1/admin/posting-pause (apps/api/src/admin-console-routes.ts).
interface PauseData {
  paused: boolean;
  reason: string | null;
  changedAt: string | null;
  waiting: number;
  uploading: number;
  platformScheduled: number;
  instagramWaiting: number;
}

const plural = (n: number, one: string, many: string) => `${n} ${n === 1 ? one : many}`;

/**
 * One switch that holds every post on every platform, for a deploy or when something looks wrong. Held posts
 * are kept, never failed: they go out when posting resumes.
 */
export function PostingPausePanel() {
  const { token, notify } = useAuth();
  const state = useAdminData<PauseData>('/api/v1/admin/posting-pause', { refreshMs: 30_000 });
  const [reason, setReason] = useState('');
  const [busy, setBusy] = useState(false);
  const { confirm, dialog } = useConfirm();
  const data = state.data;
  if (!data) {
    if (state.status === 'loading') return null;
    // Posting holds itself when the switch cannot be read, so say so rather than hiding the only control.
    return (
      <Alert variant="warning" action={<Button variant="outline" onClick={() => void state.reload()}>Try again</Button>}>
        <span className="font-medium">Could not read the posting switch.</span>{' '}
        <span className="text-muted-foreground">While it cannot be read, nothing posts. {state.error}</span>
      </Alert>
    );
  }

  async function change(paused: boolean) {
    if (!token || busy) return;
    if (!paused && data && data.waiting > 0 &&
      !await confirm({
        title: 'Resume posting?',
        description: `${plural(data.waiting, 'post goes', 'posts go')} out as soon as posting resumes.`,
        confirmLabel: 'Resume',
      })) return;
    setBusy(true);
    const res = await apiRequest('/api/v1/admin/posting-pause', { method: 'PUT', token, body: { paused, reason: reason.trim() || null } });
    setBusy(false);
    if (res.ok) {
      notify(paused
        ? 'Posting paused. Within a few seconds nothing new goes out; uploads already running finish.'
        : 'Posting resumed.', 'success');
      setReason('');
      await state.reload();
    } else {
      notify(typeof res.json.error === 'string' && res.json.error ? res.json.error : 'That did not work. Try again.', 'error');
    }
  }

  return (
    <div
      className={cn(
        'flex flex-wrap items-center gap-x-4 gap-y-3 rounded-md border px-4 py-3',
        data.paused ? 'border-warning/40 bg-warning/10' : 'border-border surface',
      )}
    >
      <div className="min-w-0 flex-1 space-y-0.5">
        <p className="flex items-center gap-2 text-sm font-medium">
          {data.paused
            ? <PauseCircle aria-hidden className="h-4 w-4 shrink-0 text-warning" />
            : <PlayCircle aria-hidden className="h-4 w-4 shrink-0 text-success" />}
          {data.paused ? 'Posting is paused' : 'Posting is on'}
        </p>
        <p className="text-xs text-muted-foreground">
          {data.paused
            ? `${data.reason ? `${data.reason}. ` : ''}Paused ${data.changedAt ? timeAgo(data.changedAt) : ''}. ${plural(data.waiting, 'post is', 'posts are')} waiting to go out.`
            : 'Pause before a deploy or when something looks wrong. Posts wait and go out when you resume.'}
          {data.paused && data.uploading > 0 && ` ${plural(data.uploading, 'upload', 'uploads')} started before the pause ${data.uploading === 1 ? 'is' : 'are'} finishing.`}
          {data.platformScheduled > 0 && ` ${plural(data.platformScheduled, 'post was', 'posts were')} already uploaded with a set time; the platform publishes ${data.platformScheduled === 1 ? 'it' : 'them'} even while paused.`}
          {data.paused && data.instagramWaiting > 0 && ` ${plural(data.instagramWaiting, 'Instagram post is', 'Instagram posts are')} uploaded and waiting to go live; Instagram drops uploads after about a day, so keep the pause short.`}
        </p>
      </div>
      {!data.paused && (
        <Input
          aria-label="Reason for pausing"
          placeholder="Reason (optional)"
          value={reason}
          maxLength={200}
          onChange={(event) => setReason(event.target.value)}
          className="h-9 w-56"
        />
      )}
      <Button
        variant={data.paused ? 'outline' : 'destructive'}
        disabled={busy}
        onClick={() => void change(!data.paused)}
      >
        {busy && <Loader2 aria-hidden className="h-4 w-4 animate-spin" />}
        {data.paused ? 'Resume posting' : 'Pause all posting'}
      </Button>
      {dialog}
    </div>
  );
}
