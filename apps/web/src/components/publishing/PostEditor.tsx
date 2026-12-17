'use client';

import React, { useEffect, useState } from 'react';
import { Button } from '@/components/ui/button';
import { Label } from '@/components/ui/label';
import { useAuth } from '@/components/providers/AuthProvider';
import { apiRequest } from '@/lib/saas-types';

export interface EditablePost {
  id: string;
  status: string;
  captionText: string;
  scheduledFor?: string | null;
  errorMessage?: string | null;
  externalPostId?: string | null;
}

/** Statuses a person can still change (the API refuses the rest). */
export const EDITABLE_POST_STATUSES = ['AWAITING_APPROVAL', 'SCHEDULED', 'FAILED', 'BLOCKED'];

/** ISO time to the value a datetime-local input shows, in the viewer's time zone. */
export function toLocalInput(iso: string | null | undefined) {
  if (!iso) return '';
  const d = new Date(iso);
  const pad = (n: number) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}T${pad(d.getHours())}:${pad(d.getMinutes())}`;
}

/** A datetime-local value (viewer's time zone) to ISO, or null when empty or invalid. */
export function fromLocalInput(value: string) {
  if (!value) return null;
  const d = new Date(value);
  return Number.isNaN(d.getTime()) ? null : d.toISOString();
}

export const timeZoneName = () => Intl.DateTimeFormat().resolvedOptions().timeZone;

/**
 * Caption and posting time of one destination, editable until the post goes out, with "Cancel this post".
 * Times are entered in the viewer's own time zone.
 */
export function PostEditor({ post, canSchedule, onSaved }: {
  post: EditablePost;
  canSchedule: boolean;
  onSaved: () => Promise<void> | void;
}) {
  const { token, notify } = useAuth();
  const [caption, setCaption] = useState(post.captionText);
  const [when, setWhen] = useState(toLocalInput(post.scheduledFor));
  const [busy, setBusy] = useState(false);
  const [confirmCancel, setConfirmCancel] = useState(false);
  const [error, setError] = useState('');

  useEffect(() => {
    setCaption(post.captionText);
    setWhen(toLocalInput(post.scheduledFor));
    setConfirmCancel(false);
    setError('');
  }, [post.id, post.captionText, post.scheduledFor]);

  const editable = canSchedule && EDITABLE_POST_STATUSES.includes(post.status) && !post.externalPostId;
  const timeChanged = when !== toLocalInput(post.scheduledFor);
  const changed = caption.trim() !== post.captionText || timeChanged;

  async function save(body: Record<string, unknown>, done: string) {
    if (!token) return;
    setBusy(true);
    setError('');
    const res = await apiRequest(`/api/v1/publish-queue/${post.id}`, { method: 'PATCH', token, body });
    setBusy(false);
    if (!res.ok) {
      setError(typeof res.json.error === 'string' ? res.json.error : 'Could not save. Check the caption and time.');
      return;
    }
    notify(done, 'success');
    await onSaved();
  }

  async function cancelPost() {
    if (!token) return;
    setBusy(true);
    const res = await apiRequest(`/api/v1/publish-queue/${post.id}/cancel`, { method: 'POST', token });
    setBusy(false);
    setConfirmCancel(false);
    if (!res.ok) {
      setError(typeof res.json.error === 'string' ? res.json.error : 'Could not cancel this post.');
      return;
    }
    notify('Post cancelled. It will not go out.', 'success');
    await onSaved();
  }

  if (!editable) {
    return (
      <div className="space-y-1 text-xs">
        <p className="whitespace-pre-wrap text-muted-foreground">{post.captionText}</p>
        {post.scheduledFor && <p>Set for {new Date(post.scheduledFor).toLocaleString()}</p>}
      </div>
    );
  }

  return (
    <div className="space-y-3 text-xs">
      <div className="space-y-1">
        <Label htmlFor={`caption-${post.id}`}>Caption</Label>
        <textarea id={`caption-${post.id}`} rows={3} maxLength={5000} value={caption} disabled={busy}
          onChange={(e) => setCaption(e.target.value)}
          className="w-full rounded-md border border-border bg-background px-3 py-2 text-sm" />
      </div>
      <div className="space-y-1">
        <Label htmlFor={`when-${post.id}`}>Post at ({timeZoneName()})</Label>
        <div className="flex flex-wrap items-center gap-2">
          <input id={`when-${post.id}`} type="datetime-local" value={when} disabled={busy}
            min={toLocalInput(new Date().toISOString())}
            onChange={(e) => setWhen(e.target.value)}
            className="h-9 rounded-md border border-border bg-background px-2 text-sm" />
          {when && (
            <Button type="button" size="sm" variant="ghost" disabled={busy} onClick={() => setWhen('')}>
              Post when approved instead
            </Button>
          )}
        </div>
        {!when && <p className="text-muted-foreground">Posts as soon as the clip is approved.</p>}
      </div>
      {error && <p role="alert" className="text-destructive">{error}</p>}
      <div className="flex flex-wrap gap-2">
        {/* White, not lime: the page around this already has its one main button. */}
        <Button size="sm" variant="selected" disabled={busy || !changed || !caption.trim()} onClick={() => void save({
          ...(caption.trim() !== post.captionText ? { captionText: caption.trim() } : {}),
          ...(timeChanged ? { scheduledFor: fromLocalInput(when) } : {}),
        }, timeChanged && when ? `Set to post ${new Date(when).toLocaleString()}.` : 'Saved.')}>
          {busy ? 'Saving…' : 'Save'}
        </Button>
        {!confirmCancel ? (
          <Button size="sm" variant="ghost" disabled={busy} onClick={() => setConfirmCancel(true)}>Cancel this post</Button>
        ) : (
          <Button size="sm" variant="destructive" disabled={busy} onClick={() => void cancelPost()}>Confirm cancel</Button>
        )}
      </div>
    </div>
  );
}
