'use client';

import { useCallback, useRef, useState } from 'react';
import { useAuth } from '@/components/providers/AuthProvider';
import { approvalToast } from '@/lib/approval-toast';
import { getMediaUrl } from '@/lib/media-url-cache';
import { apiRequest, type ClipListItem } from '@/lib/saas-types';

/** Waiting for someone to approve it (and not archived). */
export const awaitingApproval = (clip: ClipListItem) =>
  clip.executionStatus === 'COMPLETED' && ['AWAITING_APPROVAL', 'NEEDS_REVIEW'].includes(clip.approvalStatus) && !clip.archivedAt;

/**
 * What a list of clip cards can do with one clip: play it inline, preview it on hover, download it and
 * approve it. Signed video links are fetched once per clip and reused while they are fresh.
 */
export function useClipActions(onChanged?: () => Promise<void> | void) {
  const { token, notify, permissions } = useAuth();
  const [busy, setBusy] = useState<string | null>(null);
  const [playing, setPlaying] = useState<{ id: string; url: string } | null>(null);
  const canReview = permissions.includes('clip.review');

  // The tab-wide cache (lib/media-url-cache.ts) keeps links fresh for 10 minutes and shares them with the
  // review queue, so a clip played in one place does not ask the server again in another.
  const mediaUrl = useCallback((clip: ClipListItem) => getMediaUrl(token, clip.id), [token]);

  async function download(clip: ClipListItem) {
    if (!token || busy) return;
    setBusy(`dl:${clip.id}`);
    const url = await mediaUrl(clip);
    setBusy(null);
    if (url) window.open(url, '_blank', 'noopener');
    else notify('This clip has no video to download yet.', 'error');
  }

  async function play(clip: ClipListItem) {
    if (!token || busy) return;
    setBusy(`play:${clip.id}`);
    const url = await mediaUrl(clip);
    setBusy(null);
    if (url) setPlaying({ id: clip.id, url });
    else notify('This clip has no video to play yet.', 'error');
  }

  async function approve(clip: ClipListItem) {
    if (!token || busy) return;
    setBusy(`ok:${clip.id}`);
    const res = await apiRequest<{ publishedPosts: unknown[]; tiktokInboxPosts?: unknown[]; heldPosts?: unknown[] }>(`/api/v1/clips/${clip.id}/decision`, {
      method: 'POST', token, body: { decision: 'APPROVED' },
    });
    setBusy(null);
    if (res.ok) {
      notify(approvalToast(res.json.data?.publishedPosts?.length ?? 0, res.json.data?.tiktokInboxPosts?.length ?? 0, res.json.data?.heldPosts?.length ?? 0), 'success');
      await onChanged?.();
    } else {
      notify(typeof res.json.error === 'string' ? res.json.error : 'Could not approve this clip. Try again.', 'error');
    }
  }

  // Ratings show at once and stay until the list is reloaded (which then carries the saved value). Only the newest
  // save for a clip may apply its result, so quick double clicks cannot leave the screen out of step.
  const [ratings, setRatings] = useState<Record<string, 'UP' | 'DOWN' | null>>({});
  const ratingSeq = useRef(new Map<string, number>());
  const ratingOf = (clip: ClipListItem) => (clip.id in ratings ? ratings[clip.id] : clip.rating ?? null);

  /** Thumbs up or down on a pick; pressing the same thumb again clears it. */
  async function rate(clip: ClipListItem, value: 'UP' | 'DOWN') {
    if (!token) return;
    const before = ratingOf(clip);
    const next = before === value ? null : value;
    const seq = (ratingSeq.current.get(clip.id) ?? 0) + 1;
    ratingSeq.current.set(clip.id, seq);
    setRatings((r) => ({ ...r, [clip.id]: next }));
    const res = await apiRequest(`/api/v1/clips/${clip.id}/rating`, { method: 'PUT', token, body: { rating: next } });
    if (!res.ok && ratingSeq.current.get(clip.id) === seq) {
      setRatings((r) => ({ ...r, [clip.id]: before }));
      notify('Could not save your rating. Try again.', 'error');
    }
  }

  /** Reload the list after a change made elsewhere (for example the post dialog). */
  const refresh = useCallback(async () => { await onChanged?.(); setRatings({}); }, [onChanged]);

  return { busy, playing, canReview, mediaUrl, download, play, approve, refresh, rate, ratingOf };
}

export type ClipActions = ReturnType<typeof useClipActions>;
