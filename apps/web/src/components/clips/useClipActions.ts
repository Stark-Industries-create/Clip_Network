'use client';

import { useCallback, useMemo, useRef, useState, type Dispatch, type SetStateAction } from 'react';
import { useAuth } from '@/components/providers/AuthProvider';
import { approvalToast } from '@/lib/approval-toast';
import { dropMediaUrl, getMediaUrl } from '@/lib/media-url-cache';
import { askDownloadQuality, type HdStanding } from './DownloadQuality';
import { apiRequest, type ClipListItem } from '@/lib/saas-types';
import type { ClipDislikeReason } from '@clip-network/shared';
import { recordClipEvent } from './ClipPreviewActions';
import { UNDO_WINDOW_MS, useUndoWindow } from './undo-window';
import { deleteMessage, archiveInChunks, archiveMessage, mergePending, toListItem, withArchived, type ArchiveAction } from './library/useBulkActions';

// The review queue's definition now lives with the other clip stages; it is re-exported here so the pages that
// already import it from this file (/approvals, Home, the clip cards) keep working unchanged.
export { awaitingApproval } from '@/lib/clip-stages';

/** What a page that owns the clip list hands in, so changes can be shown at once and one clip read back alone. */
export interface ClipListBinding {
  clips: ClipListItem[];
  setClips: Dispatch<SetStateAction<ClipListItem[]>>;
}

/**
 * What a list of clip cards can do with one clip: play it inline, preview it on hover, download it and
 * approve it. Signed video links are fetched once per clip and reused while they are fresh.
 *
 * With `list` (the new Clips library), a change reads back only that clip (refreshOne) instead of the whole list,
 * archive works on many clips at once with Undo, and clips with a change on its way are kept as they are on screen
 * when the list is read again (pendingIds and mergeFresh). Without it the hook behaves as before: the classic
 * library, a recording's clips and the replay page call `onChanged` to reload.
 */
export function useClipActions(onChanged?: () => Promise<void> | void, list?: ClipListBinding) {
  const { token, notify, permissions, refreshSession } = useAuth();
  // Busy work is tracked per clip (keys such as `dl:<id>`), so one slow download never blocks the other tiles.
  const [busyIds, setBusyIds] = useState<ReadonlySet<string>>(() => new Set());
  const busyRef = useRef(new Set<string>());
  const [playing, setPlaying] = useState<{ id: string; url: string } | null>(null);
  const canReview = permissions.includes('clip.review');
  const canDelete = canReview && permissions.includes('clip.edit');
  const pendingIds = useRef(new Set<string>());
  // The clips as last rendered, so archive can remember each clip's state before it changes it.
  const clipsRef = useRef<ClipListItem[]>(list?.clips ?? []);
  if (list) clipsRef.current = list.clips;
  const setClips = list?.setClips;

  const startBusy = useCallback((key: string) => {
    if (busyRef.current.has(key)) return false;
    busyRef.current.add(key);
    setBusyIds(new Set(busyRef.current));
    return true;
  }, []);
  const endBusy = useCallback((key: string) => {
    busyRef.current.delete(key);
    setBusyIds(new Set(busyRef.current));
  }, []);
  /**
   * One busy key, or null, for the cards that still read a single value (the classic copies, ClipCard, ClipRow):
   * they disable every action while anything is busy, as they did before.
   */
  const busy = useMemo(() => {
    let last: string | null = null;
    for (const key of busyIds) last = key;
    return last;
  }, [busyIds]);

  // The tab-wide cache (lib/media-url-cache.ts) keeps links fresh for 10 minutes and shares them with the
  // review queue, so a clip played in one place does not ask the server again in another.
  const mediaUrl = useCallback((clip: Pick<ClipListItem, 'id'>) => getMediaUrl(token, clip.id), [token]);

  /**
   * Saves the clip's file. The link is signed with `download=1`, so the server's answer tells the browser to save
   * it rather than play it, and following it from a plain link keeps this page open (no new tab). That link is not
   * the playback link the cache keeps, so it is always asked for fresh. Returns whether the save started.
   *
   * On Free a clip that is not in HD yet asks which quality to save it in; saving several at once (`quiet`) takes
   * standard quality without asking.
   */
  const download = useCallback(async (clip: Pick<ClipListItem, 'id'>, options?: { quiet?: boolean }): Promise<boolean> => {
    const key = `dl:${clip.id}`;
    if (!token || !startBusy(key)) return false;
    const path = `/api/v1/clips/${encodeURIComponent(clip.id)}`;
    const link = async () => {
      const res = await apiRequest<{ signedUrl: string | null; hd?: HdStanding }>(`${path}/media-url?download=1`, { token });
      return res.ok ? res.json.data ?? null : null;
    };
    let url: string | null = null;
    try {
      const file = await link();
      url = file?.signedUrl ?? null;
      if (url && file?.hd && !options?.quiet) {
        const choice = await askDownloadQuality(file.hd);
        if (!choice) return false;
        if (choice === 'HD') {
          const unlocked = await apiRequest(`${path}/hd`, { token, method: 'POST' });
          if (!unlocked.ok) {
            notify(typeof unlocked.json.error === 'string' ? unlocked.json.error : 'Could not save this clip in HD. Try again.', 'error');
            return false;
          }
          // The kept playback link is the standard file; the next play asks again and gets the HD one.
          dropMediaUrl(clip.id);
          void refreshSession();
        }
        // Signed again either way: the question can stay open longer than a link lasts.
        url = (await link())?.signedUrl ?? null;
      }
    } catch {
      url = null;
    } finally {
      endBusy(key);
    }
    if (!url) {
      if (!options?.quiet) notify('Could not download this clip. Try again.', 'error');
      return false;
    }
    recordClipEvent(token, clip.id, 'DOWNLOADED');
    const anchor = document.createElement('a');
    anchor.href = url;
    anchor.rel = 'noopener';
    document.body.appendChild(anchor);
    anchor.click();
    anchor.remove();
    return true;
  }, [token, notify, refreshSession, startBusy, endBusy]);

  const play = useCallback(async (clip: Pick<ClipListItem, 'id'>) => {
    const key = `play:${clip.id}`;
    if (!token || !startBusy(key)) return;
    const url = await mediaUrl(clip);
    endBusy(key);
    if (url) setPlaying({ id: clip.id, url });
    else notify('This clip has no video to play yet.', 'error');
  }, [token, mediaUrl, notify, startBusy, endBusy]);

  /** Stops inline playback (Esc in the library). */
  const stop = useCallback(() => setPlaying(null), []);

  /**
   * Reads one clip back from the server and puts it in place in the list, for after a change to that clip
   * (approve, a new post). The library then never reads the whole list again after an action.
   */
  const refreshOne = useCallback(async (id: string) => {
    if (!token || !setClips) return;
    const res = await apiRequest<Record<string, unknown> & { id: string }>(`/api/v1/clips/${encodeURIComponent(id)}`, { token }).catch(() => null);
    if (!res) return;
    if (res.status === 404) {
      setClips((prev) => prev.filter((clip) => clip.id !== id));
      return;
    }
    const full = res.ok ? res.json.data : null;
    if (!full) return;
    setClips((prev) => prev.map((clip) => (clip.id === id ? toListItem(full, clip) : clip)));
  }, [token, setClips]);

  /** After a change to one clip: read back just that clip when the page owns the list, else reload as before. */
  const afterChange = useCallback(async (id: string) => {
    if (setClips) await refreshOne(id);
    else await onChanged?.();
  }, [setClips, refreshOne, onChanged]);

  // "Approve & post" waits a few seconds with Undo before it is sent, the same as in the review queue.
  const { hold: holdApproval, undo: undoApproval } = useUndoWindow();

  const approve = useCallback(async (clip: Pick<ClipListItem, 'id'>) => {
    const key = `ok:${clip.id}`;
    if (!token || !startBusy(key)) return;
    const send = async (leaving: boolean) => {
      const res = await apiRequest<{ publishedPosts: unknown[]; tiktokInboxPosts?: unknown[]; heldPosts?: unknown[] }>(`/api/v1/clips/${clip.id}/decision`, {
        method: 'POST', token, body: { decision: 'APPROVED' }, keepalive: leaving,
      }).catch(() => null);
      endBusy(key);
      if (leaving) return;
      if (res?.ok) {
        notify(approvalToast(res.json.data?.publishedPosts?.length ?? 0, res.json.data?.tiktokInboxPosts?.length ?? 0, res.json.data?.heldPosts?.length ?? 0), 'success');
        await afterChange(clip.id);
      } else {
        notify(typeof res?.json.error === 'string' ? res.json.error : 'Could not approve this clip. Try again.', 'error');
      }
    };
    holdApproval(key, send);
    notify(`Approved. It posts in ${UNDO_WINDOW_MS / 1000} seconds.`, 'info', {
      label: 'Undo',
      onClick: () => {
        if (undoApproval(key)) {
          endBusy(key);
          notify('Undone. The clip still waits for review.', 'info');
        } else {
          notify('Too late to undo: it is already posting.', 'info');
        }
      },
    });
  }, [token, notify, startBusy, endBusy, afterChange, holdApproval, undoApproval]);

  // Ratings show at once and stay until the list is reloaded (which then carries the saved value). Only the newest
  // save for a clip may apply its result, so quick double clicks cannot leave the screen out of step.
  const [ratings, setRatings] = useState<Record<string, 'UP' | 'DOWN' | null>>({});
  const ratingSeq = useRef(new Map<string, number>());
  /** Each clip's rating save in flight, so a reason waits for it instead of racing it. */
  const ratingSave = useRef(new Map<string, Promise<boolean>>());
  const ratingOf = useCallback(
    (clip: Pick<ClipListItem, 'id' | 'rating'>) => (clip.id in ratings ? ratings[clip.id] ?? null : clip.rating ?? null),
    [ratings],
  );

  /** Thumbs up or down on a pick; pressing the same thumb again clears it. */
  const rate = useCallback(async (clip: Pick<ClipListItem, 'id' | 'rating'>, value: 'UP' | 'DOWN') => {
    if (!token) return;
    const before = ratingOf(clip);
    const next = before === value ? null : value;
    const seq = (ratingSeq.current.get(clip.id) ?? 0) + 1;
    ratingSeq.current.set(clip.id, seq);
    setRatings((r) => ({ ...r, [clip.id]: next }));
    // A new thumbs down asks why (DislikeReasonBar); anything else puts the question away.
    setAskingWhy(next === 'DOWN' ? { id: clip.id, title: (clip as { title?: string }).title ?? '' } : null);
    const save = apiRequest(`/api/v1/clips/${clip.id}/rating`, { method: 'PUT', token, body: { rating: next } });
    ratingSave.current.set(clip.id, save.then((r) => r.ok, () => false));
    const res = await save.catch(() => ({ ok: false }));
    if (!res.ok && ratingSeq.current.get(clip.id) === seq) {
      setAskingWhy((asked) => (asked?.id === clip.id ? null : asked));
      setRatings((r) => ({ ...r, [clip.id]: before }));
      notify('Could not save your rating. Try again.', 'error');
    }
  }, [token, ratingOf, notify]);

  /** The clip just marked as a bad pick, while the page asks why; null otherwise. */
  const [askingWhy, setAskingWhy] = useState<{ id: string; title: string } | null>(null);
  /** Saves why the asked-about clip was a bad pick. The thumbs down itself is already saved. */
  const explain = useCallback(async (reason: ClipDislikeReason) => {
    const asked = askingWhy;
    if (!token || !asked) return;
    setAskingWhy(null);
    // Only after the thumbs down itself is saved, and only if it still stands (no newer rating since).
    const seq = ratingSeq.current.get(asked.id);
    const saved = await (ratingSave.current.get(asked.id) ?? Promise.resolve(true));
    if (!saved || ratingSeq.current.get(asked.id) !== seq) return;
    const res = await apiRequest(`/api/v1/clips/${asked.id}/rating`, { method: 'PUT', token, body: { rating: 'DOWN', reason } });
    notify(res.ok ? 'Thanks. Saved with the clip.' : 'Could not save the reason. Try again.', res.ok ? 'success' : 'error');
  }, [token, askingWhy, notify]);
  const skipWhy = useCallback(() => setAskingWhy(null), []);

  /** Reload the list after a change made elsewhere (for example the post dialog). */
  const refresh = useCallback(async () => { await onChanged?.(); setRatings({}); }, [onChanged]);

  /**
   * Archives or unarchives clips: they move at once on screen, the server is asked in chunks of 100, clips it could
   * not change come back, and the toast offers Undo for the ones it did. Needs `list` and `clip.review`.
   * `quiet` is for Undo itself, which only speaks up when it fails.
   */
  const archive = useCallback(async (ids: string[], action: ArchiveAction, options?: { quiet?: boolean }) => {
    if (!token || !setClips || !canReview || !ids.length) return;
    const idSet = new Set(ids);
    const before = new Map(clipsRef.current.filter((clip) => idSet.has(clip.id)).map((clip) => [clip.id, clip.archivedAt ?? null]));
    const now = new Date().toISOString();
    for (const id of ids) pendingIds.current.add(id);
    setClips((prev) => prev.map((clip) => (idSet.has(clip.id) ? withArchived(clip, action, now) : clip)));

    const { succeeded, failed, reasons } = await archiveInChunks(ids, async (chunk) => {
      const res = await apiRequest<{ results: { clipId: string; ok: boolean; error?: string }[] }>('/api/v1/clips/bulk', {
        method: 'POST', token, body: { clipIds: chunk, action },
      });
      if (!res.ok || !res.json.data) return null;
      const results = res.json.data.results ?? [];
      const refused = results.filter((r) => !r.ok);
      return {
        ok: results.filter((r) => r.ok).map((r) => r.clipId),
        failed: refused.map((r) => r.clipId),
        reasons: refused.flatMap((r) => (r.error ? [r.error] : [])),
      };
    });

    if (failed.length) {
      const failedSet = new Set(failed);
      setClips((prev) => prev.map((clip) => (failedSet.has(clip.id) ? { ...clip, archivedAt: before.get(clip.id) ?? null } : clip)));
    }
    for (const id of ids) pendingIds.current.delete(id);

    if (options?.quiet) {
      if (failed.length) notify(archiveMessage(action, succeeded.length, failed.length, reasons).text, 'error');
      return;
    }
    const message = archiveMessage(action, succeeded.length, failed.length, reasons);
    const undoAction: ArchiveAction = action === 'ARCHIVE' ? 'UNARCHIVE' : 'ARCHIVE';
    notify(message.text, message.tone, succeeded.length
      ? { label: 'Undo', onClick: () => { void archiveRef.current(succeeded, undoAction, { quiet: true }); } }
      : undefined);
  }, [token, setClips, canReview, notify]);
  const archiveRef = useRef(archive);
  archiveRef.current = archive;

  /** Deletes clips for good (the page asks first). They leave the screen when the server says they are gone. */
  const remove = useCallback(async (ids: string[]) => {
    if (!token || !setClips || !canDelete || !ids.length) return;
    const { succeeded, failed, reasons } = await archiveInChunks(ids, async (chunk) => {
      const res = await apiRequest<{ results: { clipId: string; ok: boolean; error?: string }[] }>('/api/v1/clips/bulk', {
        method: 'POST', token, body: { clipIds: chunk, action: 'DELETE' },
      });
      if (!res.ok || !res.json.data) return null;
      const refused = res.json.data.results.filter((r) => !r.ok);
      return {
        ok: res.json.data.results.filter((r) => r.ok).map((r) => r.clipId),
        failed: refused.map((r) => r.clipId), reasons: refused.flatMap((r) => (r.error ? [r.error] : [])),
      };
    });
    const gone = new Set(succeeded);
    setClips((prev) => prev.filter((clip) => !gone.has(clip.id)));
    const message = deleteMessage(succeeded.length, failed.length, reasons);
    notify(message.text, message.tone);
  }, [token, setClips, canDelete, notify]);

  /** The list from the server with clips that have a change on its way kept as they are on screen. */
  const mergeFresh = useCallback((fresh: ClipListItem[], current: ClipListItem[]) => mergePending(fresh, current, pendingIds.current), []);

  return {
    busy, busyIds, playing, canReview, mediaUrl, download, play, stop, approve, refresh, refreshOne, afterChange,
    rate, ratingOf, archive, remove, canDelete, mergeFresh, pendingIds, askingWhy, explain, skipWhy,
  };
}

export type ClipActions = ReturnType<typeof useClipActions>;
