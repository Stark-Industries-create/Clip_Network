/**
 * The review stage's pure rules: what a ruler slot looks like, which button is the clip's main action, what goes in
 * the problems block, where a clip posts, which keys exist. Kept apart from the components (and free of runtime
 * imports through the `@/` alias) so vitest can check them without a browser or the Next build.
 */
import type { Brand } from '@/components/home/BrandLogo';
import type { ClipDestinations } from '@/components/clips/ReviewCard';
import type { ClipListItem } from '@/lib/saas-types';

/** What one slot of the batch ruler shows. */
export type RulerSlot = 'approved' | 'rejected' | 'pending' | 'current' | 'left';

/** Ruler length: a batch is 20 clips, so the ruler always has 20 slots and a short batch leaves the rest empty. */
export const RULER_SLOTS = 20;

/**
 * Foreground tones only: lime is kept for the one main action on screen, and the ruler is progress, not an action.
 * A pending slot pulses so the reviewer sees the decision has not gone out yet; the pulse stops when motion is
 * reduced, and the lighter tone still tells it apart.
 */
export function slotClass(slot: RulerSlot): string {
  switch (slot) {
    case 'approved': return 'bg-foreground';
    case 'rejected': return 'bg-foreground/30';
    case 'pending': return 'bg-foreground/60 animate-pulse motion-reduce:animate-none';
    case 'current': return 'bg-border outline outline-1 outline-foreground';
    default: return 'bg-border';
  }
}

/** Pads or trims the slots to the fixed ruler length, so every batch draws the same width. */
export function rulerSlots(slots: RulerSlot[]): RulerSlot[] {
  const filled = slots.slice(0, RULER_SLOTS);
  while (filled.length < RULER_SLOTS) filled.push('left');
  return filled;
}

/** A confirm that appears where the first click landed ignores clicks for this long (same as the old list). */
export const ARM_GUARD_MS = 600;

/** The words on each group button, armed or not (spec section 9.1). */
export function bulkLabels(n: number, all: number) {
  return {
    approveAll: `Approve all ${all}`,
    approveAllConfirm: `Approve ${all} clips and post? Confirm`,
    approve: `Approve ${n}`,
    approveConfirm: `Approve ${n} clips and post? Confirm`,
    reject: `Reject ${n}`,
    rejectConfirm: `Reject ${n} clips? Confirm`,
  };
}

/**
 * The single main action for this clip: approve when it can post, an automatic fix when its checks failed and the
 * reviewer may edit, otherwise none (a lime button that the server would refuse is worse than no lime button).
 * A clip still being made cannot be approved (the server refuses it), so it gets no primary either.
 */
export function primaryAction(clip: ClipListItem, canEdit: boolean): 'approve' | 'fix' | null {
  if (!clip.compliancePassed) return canEdit ? 'fix' : null;
  return clip.executionStatus === 'COMPLETED' ? 'approve' : null;
}

/** The problems block's lines, in the order a reviewer should read them. Silent when all is well. */
export function problemLines(clip: ClipListItem): { key: string; text: string; seeWhy?: boolean }[] {
  const lines: { key: string; text: string; seeWhy?: boolean }[] = [];
  if (clip.qualityIssue) lines.push({ key: 'quality', text: clip.qualityIssue });
  // The brand check score is only worth reading when it failed.
  if (!clip.compliancePassed) lines.push({ key: 'brand', text: `Brand check failed (${clip.complianceScore}/100).`, seeWhy: true });
  // Only when nothing above says why: next to a reason it repeats that reason.
  if (clip.approvalStatus === 'NEEDS_REVIEW' && lines.length === 0) lines.push({ key: 'flagged', text: 'Flagged for a second look' });
  if (clip.executionStatus !== 'COMPLETED') lines.push({ key: 'making', text: 'Still being made' });
  return lines;
}

export interface KeyRow { keys: string; action: string; review: boolean }

/** The keys the review page answers to, in plain words (spec section 8). `review` rows need reviewer access. */
export const KEY_ROWS: KeyRow[] = [
  { keys: 'J or Down', action: 'Next clip', review: false },
  { keys: 'K or Up', action: 'Previous clip', review: false },
  { keys: 'Space', action: 'Play or pause', review: false },
  { keys: 'M', action: 'Sound on or off', review: false },
  { keys: 'Left or Right', action: 'Back or forward 3 s', review: false },
  { keys: 'A', action: 'Approve & post', review: true },
  { keys: 'R', action: 'Reject', review: true },
  { keys: 'E', action: 'Edit, or fix in editor', review: true },
  { keys: 'F', action: 'Fix automatically', review: true },
  { keys: 'Z or U', action: 'Undo the last decision', review: true },
  { keys: 'X', action: 'Select the current clip', review: true },
  { keys: 'Shift X', action: 'Select the range to the current clip', review: true },
  { keys: 'O or Enter', action: 'Open the clip page', review: true },
  { keys: 'T', action: 'Show or hide the grade reasons', review: true },
  { keys: '?', action: 'Keys help', review: false },
  { keys: 'Esc', action: 'Close help, cancel a confirm, clear the selection, leave select mode', review: false },
];

/** The platform's mark, from the account's platform code (TIKTOK, YOUTUBE_SHORTS, INSTAGRAM_REELS ...). */
export function brandOf(platform: string): Brand | null {
  const code = platform.toUpperCase();
  if (code.startsWith('TIKTOK')) return 'tiktok';
  if (code.startsWith('YOUTUBE')) return 'youtube';
  if (code.startsWith('INSTAGRAM')) return 'instagram';
  if (code.startsWith('FACEBOOK')) return 'facebook';
  if (code === 'X' || code.startsWith('TWITTER')) return 'x';
  return null;
}

/** "@name", without doubling an @ the platform already sent. */
export function atHandle(handle: string): string {
  const h = handle.trim();
  if (!h) return '';
  return h.startsWith('@') ? h : `@${h}`;
}

/**
 * The destinations split the way the rail shows them: marks for accounts it will post to and ones already
 * scheduled, a warning line for each account that cannot take it, and a muted line for each softer warning.
 * Unknown states never count as safe: only CAN_POST adds to the account count.
 */
export function splitDestinations(dest: ClipDestinations) {
  const canPost = dest.destinations.filter((d) => d.state === 'CAN_POST');
  const scheduled = dest.destinations.filter((d) => d.state === 'SCHEDULED');
  const blocked = dest.destinations.filter((d) => d.state === 'BLOCKED' || d.state === 'FAILED');
  const warnings = dest.destinations.filter((d) => d.warning && !blocked.includes(d));
  return { canPost, scheduled, blocked, warnings };
}

/** What the approve button says: it promises a post only while some account can still get the clip. */
export function approveLabel(dest: ClipDestinations | undefined) {
  return dest && dest.destinations.length > 0 && dest.destinations.every((d) => d.state === 'POSTED') ? 'Approve' : 'Approve & post';
}

/** The words on the plate over the still frame when there is nothing to play. */
export function plateText(clip: ClipListItem, urlState: 'loading' | 'ready' | 'none'): string | null {
  if (clip.executionStatus !== 'COMPLETED') return 'Still being made';
  if (urlState !== 'none') return null;
  // Media retention clears the video and says so in errorMessage.
  return clip.errorMessage?.startsWith('Media removed') ? 'Media removed' : 'No video yet';
}

/** True when a row should carry the warning mark: anything the rail would list under its problems. */
export function hasProblem(clip: ClipListItem): boolean {
  return !clip.compliancePassed || Boolean(clip.qualityIssue) || clip.approvalStatus === 'NEEDS_REVIEW' || clip.executionStatus !== 'COMPLETED';
}
