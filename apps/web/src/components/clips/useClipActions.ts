'use client';

import { useCallback, useRef, useState } from 'react';
import { useAuth } from '@/components/providers/AuthProvider';
import { approvalToast } from '@/lib/approval-toast';
import { apiRequest, type ClipJob } from '@/lib/saas-types';

/** Waiting for someone to approve it (and not archived). */
export const awaitingApproval = (clip: ClipJob) =>
  clip.executionStatus === 'COMPLETED' && ['AWAITING_APPROVAL', 'NEEDS_REVIEW'].includes(clip.approvalStatus) && !clip.archivedAt;

/**
 * What a list of clip cards can do with one clip: play it inline, preview it on hover, download it and
 * approve it. Signed video links are fetched once per clip and reused while they are fresh.
 */
export function useClipActions(onChanged?: () => Promise<void> | void) {
  const { token, notify, permissions } = useAuth();
  const [busy, setBusy] = useState<string | null>(null);
  const [playing, setPlaying] = useState<{ id: string; url: string } | null>(null);
  const urls = useRef(new Map<string, { url: string; at: number }>());
  const canReview = permissions.includes('clip.review');

  const mediaUrl = useCallback(async (clip: ClipJob) => {
    const cached = urls.current.get(clip.id);
    // Signed links last 15 minutes; refresh after 10.
    if (cached && Date.now() - cached.at < 10 * 60_000) return cached.url;
    if (!token) return null;
    const res = await apiRequest<{ signedUrl: string | null }>(`/api/v1/clips/${clip.id}/media-url`, { token });
    const url = res.ok ? res.json.data?.signedUrl ?? null : null;
    if (url) urls.current.set(clip.id, { url, at: Date.now() });
    return url;
  }, [token]);

  async function download(clip: ClipJob) {
    if (!token || busy) return;
    setBusy(`dl:${clip.id}`);
    const url = await mediaUrl(clip);
    setBusy(null);
    if (url) window.open(url, '_blank', 'noopener');
    else notify('This clip has no video to download yet.', 'error');
  }

  async function play(clip: ClipJob) {
    if (!token || busy) return;
    setBusy(`play:${clip.id}`);
    const url = await mediaUrl(clip);
    setBusy(null);
    if (url) setPlaying({ id: clip.id, url });
    else notify('This clip has no video to play yet.', 'error');
  }

  async function approve(clip: ClipJob) {
    if (!token || busy) return;
    setBusy(`ok:${clip.id}`);
    const res = await apiRequest<{ publishedPosts: unknown[]; tiktokInboxPosts?: unknown[] }>(`/api/v1/clips/${clip.id}/decision`, {
      method: 'POST', token, body: { decision: 'APPROVED' },
    });
    setBusy(null);
    if (res.ok) {
      notify(approvalToast(res.json.data?.publishedPosts?.length ?? 0, res.json.data?.tiktokInboxPosts?.length ?? 0), 'success');
      await onChanged?.();
    } else {
      notify(typeof res.json.error === 'string' ? res.json.error : 'Could not approve this clip. Try again.', 'error');
    }
  }

  /** Reload the list after a change made elsewhere (for example the post dialog). */
  const refresh = useCallback(async () => { await onChanged?.(); }, [onChanged]);

  return { busy, playing, canReview, mediaUrl, download, play, approve, refresh };
}

export type ClipActions = ReturnType<typeof useClipActions>;
