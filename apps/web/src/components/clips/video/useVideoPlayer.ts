'use client';

import { useCallback, useEffect, useRef, useState } from 'react';
import { useAuth } from '@/components/providers/AuthProvider';
import { dropMediaUrl, getMediaUrl } from '@/lib/media-url-cache';
import { apiRequest } from '@/lib/saas-types';
import { openPosts, type VideoClip } from '@/lib/video-flow';

const errorText = (error: unknown, fallback: string) => (typeof error === 'string' ? error : fallback);

/** The playable link of the clip in the player, shared by the two recording pages. `url` is null when it has none. */
export function useClipUrl(token: string | null, playableId: string | null) {
  const [clipUrl, setClipUrl] = useState<{ id: string; url: string | null } | null>(null);
  // The clip whose link was already fetched again after it failed, so a broken video is not asked for forever.
  const retried = useRef<string | null>(null);

  useEffect(() => {
    if (!playableId) return;
    let live = true;
    void getMediaUrl(token, playableId).then((url) => { if (live) setClipUrl({ id: playableId, url }); });
    return () => { live = false; };
  }, [playableId, token]);

  /** A link can expire while a clip sits paused in the player: fetch a new one, once. */
  const refresh = useCallback((clipId: string) => {
    if (retried.current === clipId) return;
    retried.current = clipId;
    dropMediaUrl(clipId);
    void getMediaUrl(token, clipId).then((url) => setClipUrl({ id: clipId, url }));
  }, [token]);

  /** Someone picked this clip: its link may be fetched again, and one that would not load is tried again now. */
  const picked = (clipId: string) => {
    retried.current = null;
    if (clipUrl?.id === clipId && !clipUrl.url) refresh(clipId);
  };

  return { clipUrl, refresh, picked };
}

/** On a phone the lists are below the player, so bring it back into view; on a wide screen it rarely left. */
export function bringIntoView(player: HTMLElement | null) {
  const box = player?.getBoundingClientRect();
  if (!player || !box || (box.top >= 0 && box.top <= window.innerHeight / 2)) return;
  const still = window.matchMedia('(prefers-reduced-motion: reduce)').matches;
  player.scrollIntoView({ block: 'start', behavior: still ? 'auto' : 'smooth' });
}

/** Stop, Cancel and Cancel posts in a recording's queue. `busy` holds the clip and post ids with a request on its way. */
export function useQueueActions({ token, load, onStopping }: {
  token: string | null; load: () => Promise<void>; onStopping: (clip: VideoClip) => void;
}) {
  const { notify } = useAuth();
  const [busy, setBusy] = useState<ReadonlySet<string>>(new Set());
  const setWorking = (ids: string[], on: boolean) => setBusy((now) => {
    const next = new Set(now);
    for (const value of ids) { if (on) next.add(value); else next.delete(value); }
    return next;
  });

  async function stopClip(target: VideoClip) {
    if (!token || busy.has(target.id)) return;
    setWorking([target.id], true);
    onStopping(target);
    const res = await apiRequest<{ backToMoments: boolean }>(`/api/v1/clips/${target.id}/cancel`, { method: 'POST', token, body: { onlyIfMaking: true } }).catch(() => null);
    if (res?.ok) {
      notify(res.json.data?.backToMoments ? 'Stopped. The moment is back on the list and does not count against your plan.' : 'Stopped. Nothing will be posted.', 'success');
    } else notify(errorText(res?.json.error, 'Could not stop this clip. Try again.'), 'error');
    await load().catch(() => undefined);
    setWorking([target.id], false);
  }

  async function cancelPosts(target: VideoClip, asked: string[]) {
    // One of them may be on its way out already: the rest are still cancelled.
    const postIds = asked.filter((postId) => !busy.has(postId));
    if (!token || busy.has(target.id) || !postIds.length) return;
    // The row's own button too, when nothing is left after this.
    const keys = openPosts(target).every((post) => postIds.includes(post.id) || busy.has(post.id)) ? [target.id, ...postIds] : postIds;
    setWorking(keys, true);
    const results = await Promise.all(postIds.map((postId) =>
      apiRequest(`/api/v1/publish-queue/${postId}/cancel`, { method: 'POST', token, body: {} }).catch(() => null)));
    const failed = results.filter((res) => !res?.ok);
    if (failed.length) {
      notify(`${failed.length < postIds.length ? `${postIds.length - failed.length} of ${postIds.length} posts cancelled. ` : ''}${errorText(failed[0]?.json.error, 'Could not cancel. Try again.')}`, 'error');
    } else notify(`${postIds.length === 1 ? 'Post' : `${postIds.length} posts`} cancelled. The clip is kept, so you can post it later.`, 'success');
    await load().catch(() => undefined);
    setWorking(keys, false);
  }

  return { busy, stopClip, cancelPosts };
}
