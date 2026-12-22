'use client';

import { useCallback, useRef } from 'react';
import type { ClipListItem } from '@/lib/saas-types';

/**
 * Work on many clips at once from the Clips library's selection bar: archive or unarchive in chunks, download a
 * batch one file at a time, and the list-merging rules that keep optimistic changes on screen.
 *
 * The pure helpers at the top have no React or app imports (type imports only), so useBulkActions.test.ts runs them
 * on their own: the web test setup has no `@/` alias at run time.
 */

/** The bulk route takes at most 100 clip ids per call (POST /api/v1/clips/bulk). */
export const BULK_CHUNK = 100;
/** Browsers start to block a page that saves many files in a row, so one run saves at most this many. */
export const MAX_BULK_DOWNLOADS = 20;
/** The pause between two saved files, so the browser treats them as separate downloads. */
export const BULK_DOWNLOAD_GAP_MS = 400;

export type ArchiveAction = 'ARCHIVE' | 'UNARCHIVE';

/** Splits ids into runs of at most `size`, in order. */
export function chunkIds<T>(ids: readonly T[], size: number = BULK_CHUNK): T[][] {
  const out: T[][] = [];
  for (let i = 0; i < ids.length; i += size) out.push(ids.slice(i, i + size));
  return out;
}

/** What one bulk call answered: the ids it changed, the ids it could not, and why (one reason per refused clip). */
export interface ChunkResult { ok: string[]; failed: string[]; reasons?: string[] }

/**
 * Sends ids in chunks of 100, one call after the other (the server works through each clip in turn, so parallel
 * calls would only queue). A chunk whose call fails as a whole counts every id in it as failed, so the caller can
 * put exactly those clips back.
 */
export async function archiveInChunks(
  ids: readonly string[],
  send: (chunk: string[]) => Promise<ChunkResult | null>,
): Promise<{ succeeded: string[]; failed: string[]; reasons: string[] }> {
  const succeeded: string[] = [];
  const failed: string[] = [];
  const reasons: string[] = [];
  for (const chunk of chunkIds([...new Set(ids)])) {
    let result: ChunkResult | null = null;
    try { result = await send(chunk); } catch { result = null; }
    if (!result) { failed.push(...chunk); continue; }
    const okSet = new Set(result.ok);
    for (const id of chunk) (okSet.has(id) ? succeeded : failed).push(id);
    reasons.push(...(result.reasons ?? []));
  }
  return { succeeded, failed, reasons };
}

/**
 * A fresh copy of the list from the server, with clips that have a change still on its way kept as they are on
 * screen. Without this, a list read that started before an archive landed would bring the archived clip back.
 */
export function mergePending<T extends { id: string }>(fresh: readonly T[], current: readonly T[], pendingIds: ReadonlySet<string>): T[] {
  if (!pendingIds.size) return [...fresh];
  const onScreen = new Map(current.map((clip) => [clip.id, clip]));
  return fresh.map((clip) => (pendingIds.has(clip.id) ? onScreen.get(clip.id) ?? clip : clip));
}

/** A clip's archive state after an action, with every other field kept. */
export function withArchived<T extends { archivedAt?: string | null }>(clip: T, action: ArchiveAction, now: string): T {
  return { ...clip, archivedAt: action === 'ARCHIVE' ? now : null };
}

/** The server words each refusal for one clip; these are the same reasons worded for several. */
const REASON_FOR_MANY: Record<string, string> = {
  'This clip is waiting for a decision. Approve or reject it first.': 'They are waiting for a decision. Approve or reject them first.',
  'This clip is still being made.': 'They are still being made.',
  'A new version of this clip is still being made.': 'New versions of them are still being made.',
  'This clip still has posts waiting to go out. Cancel them first.': 'They still have posts waiting to go out. Cancel those first.',
  'That clip no longer exists.': 'They no longer exist.',
};

/** Why clips were refused, or null when a call failed without an answer and trying again can help. */
function refusal(failed: number, reasons: readonly string[]): string | null {
  if (!failed || reasons.length < failed) return null;
  const [first, ...others] = [...new Set(reasons)];
  if (!first) return null;
  if (others.length) return 'Some are waiting for a decision, still being made or have posts waiting to go out.';
  return failed === 1 ? first : REASON_FOR_MANY[first] ?? null;
}

/**
 * The toast after an archive or unarchive, from what the server changed. When the server said why it refused, the
 * toast says so: "Try again" would send people round in circles on a clip that needs a decision first.
 */
export function archiveMessage(
  action: ArchiveAction, succeeded: number, failed: number, reasons: readonly string[] = [],
): { text: string; tone: 'success' | 'error' } {
  const verb = action === 'ARCHIVE' ? 'archived' : 'unarchived';
  const bare = action === 'ARCHIVE' ? 'archive' : 'unarchive';
  const why = refusal(failed, reasons);
  if (succeeded === 0) {
    return { text: `Could not ${bare} ${failed === 1 ? 'this clip' : `these ${failed} clips`}. ${why ?? 'Try again.'}`, tone: 'error' };
  }
  if (failed > 0) return { text: `${succeeded} ${verb}. ${failed} could not be ${verb}.${why ? ` ${why}` : ''}`, tone: 'error' };
  return { text: succeeded === 1 ? `Clip ${verb}.` : `${succeeded} clips ${verb}.`, tone: 'success' };
}

/** The question before clips are deleted, for one clip or many. */
export function deleteQuestion(count: number, title?: string) {
  return {
    title: count === 1 ? 'Delete this clip?' : `Delete ${count} clips?`,
    description: `${count === 1 && title ? `"${title}" and its video are` : 'The videos are'} removed for good. Posts already published stay on your accounts.`,
    confirmLabel: 'Delete', destructive: true,
  };
}

/** The toast after deleting, from what the server deleted and why it refused the rest. */
export function deleteMessage(succeeded: number, failed: number, reasons: readonly string[] = []): { text: string; tone: 'success' | 'error' } {
  const why = refusal(failed, reasons);
  if (succeeded === 0) return { text: `Could not delete ${failed === 1 ? 'this clip' : `these ${failed} clips`}. ${why ?? 'Try again.'}`, tone: 'error' };
  if (failed > 0) return { text: `${succeeded} deleted. ${failed} could not be deleted.${why ? ` ${why}` : ''}`, tone: 'error' };
  return { text: succeeded === 1 ? 'Clip deleted.' : `${succeeded} clips deleted.`, tone: 'success' };
}

/**
 * The shape the library keeps for one clip, from the full clip GET /api/v1/clips/:id sends. Only the list's fields
 * are kept, so a refreshed clip weighs the same as the others; the thumbnail link, which only the list signs, is
 * carried over from the clip already on screen.
 */
export function toListItem(full: Record<string, unknown> & { id: string }, previous?: ClipListItem): ClipListItem {
  const keys = [
    'id', 'title', 'durationSec', 'startSec', 'endSec', 'executionStatus', 'approvalStatus', 'approvedAt', 'archivedAt',
    'createdAt', 'compliancePassed', 'complianceScore', 'outputFormat', 'rating', 'qualityIssue', 'campaignStatus',
    'currentVersion', 'transcript', 'sourceVideo', 'highlight', 'creatorId', 'sourceVideoId', 'updatedAt', 'errorMessage',
  ] as const;
  const item: Record<string, unknown> = {};
  for (const key of keys) if (key in full) item[key] = full[key];
  const posts = Array.isArray(full.publishPosts) ? full.publishPosts as Record<string, unknown>[] : null;
  if (posts) {
    item.publishPosts = posts.map((post) => ({
      id: post.id, platform: post.platform, status: post.status, publishedAt: post.publishedAt ?? null,
      scheduledFor: post.scheduledFor ?? null, errorMessage: post.errorMessage ?? null,
    }));
  }
  const creator = full.creator as { id?: string; displayName?: string; avatarUrl?: string | null } | null | undefined;
  if (creator && creator.id) item.creator = { id: creator.id, displayName: creator.displayName ?? '', avatarUrl: creator.avatarUrl ?? null };
  item.thumbnailUrl = typeof full.thumbnailUrl === 'string' ? full.thumbnailUrl : previous?.thumbnailUrl ?? null;
  return item as unknown as ClipListItem;
}

/** Waits between saved files; swapped out in tests. */
const pause = (ms: number) => new Promise<void>((resolve) => { setTimeout(resolve, ms); });

/**
 * Saves up to 20 clips one after the other, 400 ms apart, telling the person how far it got. Clips that are not
 * finished have no file and are skipped. Returns how many were saved.
 */
export async function downloadInTurn(
  clips: readonly { id: string; executionStatus: string }[],
  save: (index: number) => Promise<boolean>,
  progress: (message: string) => void,
  wait: (ms: number) => Promise<void> = pause,
): Promise<number> {
  const ready = clips.map((clip, index) => ({ clip, index })).filter(({ clip }) => clip.executionStatus === 'COMPLETED');
  const batch = ready.slice(0, MAX_BULK_DOWNLOADS);
  if (ready.length > MAX_BULK_DOWNLOADS) progress('Download up to 20 at a time. The first 20 are downloading.');
  let saved = 0;
  for (let i = 0; i < batch.length; i += 1) {
    if (i > 0) await wait(BULK_DOWNLOAD_GAP_MS);
    if (batch.length > 1 && ready.length <= MAX_BULK_DOWNLOADS) progress(`Downloading ${i + 1} of ${batch.length}`);
    if (await save(batch[i]!.index)) saved += 1;
  }
  return saved;
}

/**
 * The selection bar's batch work. Archive and unarchive go through `archive` (useClipActions, which owns the
 * optimistic change, the pending set and the Undo toast); downloads are saved in turn with one progress toast each.
 */
export function useBulkActions({ archive, download, notify }: {
  archive: (ids: string[], action: ArchiveAction) => Promise<void>;
  download: (clip: ClipListItem, options?: { quiet?: boolean }) => Promise<boolean>;
  notify: (message: string, tone?: 'info' | 'success' | 'error') => void;
}) {
  const running = useRef(false);

  const downloadMany = useCallback(async (clips: ClipListItem[]) => {
    if (running.current || !clips.length) return;
    running.current = true;
    try {
      let failed = 0;
      const saved = await downloadInTurn(clips, async (index) => {
        const ok = await download(clips[index]!, { quiet: true });
        if (!ok) failed += 1;
        return ok;
      }, (message) => notify(message, 'info'));
      if (failed > 0) notify(saved === 0 ? 'Could not download these clips. Try again.' : `${failed} could not be downloaded. Try again.`, 'error');
      else if (saved === 0) notify('These clips are not ready to download yet.', 'info');
    } finally {
      running.current = false;
    }
  }, [download, notify]);

  const archiveMany = useCallback((ids: string[], action: ArchiveAction) => archive(ids, action), [archive]);

  return { downloadMany, archiveMany };
}
