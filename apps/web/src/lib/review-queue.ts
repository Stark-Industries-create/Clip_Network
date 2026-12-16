import type { ClipListItem } from '@/lib/saas-types';

/**
 * The review queue's rules as plain functions (docs/REVIEW_QUEUE_PLAN.md sections 6 and 8). The page keeps
 * its state in React, but every choice that decides which clip a key acts on, where the queue goes after a
 * decision and what is sent when lives here, so it can be tested without a browser. A wrong-clip decision on
 * a live queue is the worst thing this page can do, which is why the key handling is pure and covered.
 */

export type ReviewDecision = 'APPROVED' | 'REJECTED';

/** Clips in one batch: the ruler's slots and the "Next 20 clips" step. Matches the list's page size. */
export const BATCH_SIZE = 20;

/** Where the queue goes after a clip leaves it: the next clip in order, or the one before at the end. */
export function nextCurrentId(ids: readonly string[], removedId: string): string | null {
  const at = ids.indexOf(removedId);
  if (at === -1) return ids[0] ?? null;
  return ids[at + 1] ?? ids[at - 1] ?? null;
}

/** Which batch a position in the queue belongs to, counted from 0. */
export function batchOf(index: number, page: number = BATCH_SIZE): number {
  if (index < 0 || page <= 0) return 0;
  return Math.floor(index / page);
}

/**
 * The clips of the next batch. A batch is a fixed set of ids taken when it starts, so decisions (which take
 * clips out of the list) and reloads (which can add new clips) do not shift which clips it holds. The next batch
 * starts after the last clip of the previous one that is still waiting, so clips skipped with J are not shown
 * again straight away; once the end of the queue is reached it starts again from the top.
 */
export function nextBatchIds(waitingIds: readonly string[], previous: readonly string[], size: number = BATCH_SIZE): string[] {
  if (waitingIds.length === 0) return [];
  const old = new Set(previous);
  let last = -1;
  waitingIds.forEach((id, i) => { if (old.has(id)) last = i; });
  let start = last + 1;
  if (start >= waitingIds.length) start = 0;
  return waitingIds.slice(start, start + size);
}

/** One decision made in this sitting. `batch` is -1 for group decisions, which do not belong to a batch. */
export interface SessionDecision { id: string; decision: ReviewDecision; at: number; batch: number }

export type SlotState = 'approved' | 'rejected' | 'pending' | 'current' | 'left';

/**
 * The batch ruler: one slot per clip of the batch, in order, filled as each is decided. A clip that left the
 * queue some other way (decided by someone else, or made again) stays "left": nothing claims it was decided here.
 */
export function batchSlots(
  decisions: readonly SessionDecision[],
  batchIds: readonly string[],
  opts: { currentId: string | null; pendingId: string | null; size?: number },
): SlotState[] {
  const size = opts.size ?? BATCH_SIZE;
  const byId = new Map(decisions.map((d) => [d.id, d.decision] as const));
  const slots: SlotState[] = batchIds.slice(0, size).map((id) => {
    if (id === opts.pendingId) return 'pending';
    const decided = byId.get(id);
    if (decided) return decided === 'APPROVED' ? 'approved' : 'rejected';
    if (id === opts.currentId) return 'current';
    return 'left';
  });
  while (slots.length < size) slots.push('left');
  return slots;
}

/**
 * Minutes left at the reviewer's own pace: the median gap between decisions times the clips still waiting.
 * Not shown until there are 5 gaps, so a single slow or quick decision does not set a silly estimate.
 */
export function paceMinutes(gapsMs: readonly number[], waiting: number): number | null {
  if (gapsMs.length < 5 || waiting <= 0) return null;
  const sorted = [...gapsMs].sort((a, b) => a - b);
  const mid = Math.floor(sorted.length / 2);
  const median = sorted.length % 2 ? sorted[mid]! : (sorted[mid - 1]! + sorted[mid]!) / 2;
  return Math.max(1, Math.round((median / 1000) * waiting / 60));
}

export interface Notice {
  kind: 'noAccount' | 'noRule' | 'connectHint';
  text: string;
  linkLabel: string;
  href: string;
  /** Only the after-approve hint can be put away; the others stay true until fixed. */
  dismissable: boolean;
}

/** Names as "A", "A and B", "A, B and C", or "A, B, C and 2 more". */
function nameList(names: readonly string[]): string {
  if (names.length <= 1) return names[0] ?? '';
  if (names.length > 3) return `${names.slice(0, 3).join(', ')} and ${names.length - 3} more`;
  return `${names.slice(0, -1).join(', ')} and ${names[names.length - 1]}`;
}

/**
 * The one notice line above the stage, by priority, so the page never stacks warning banners. The after-approve
 * hint is the more pointed form of "no account": it takes that notice's place while it is showing, and dismissing
 * it brings the plain notice back, as before.
 */
export function noticeFor(input: {
  accountCount: number | null;
  noRule: { count: number; creators: readonly string[] };
  connectHint: boolean;
  /** No notice while the queue is empty: there is nothing for it to warn about. */
  hasClips?: boolean;
}): Notice | null {
  const connect = { linkLabel: 'Connect an account', href: '/social-accounts' };
  if (input.connectHint) {
    return { kind: 'connectHint', text: 'Approved. Connect an account so it can post.', ...connect, dismissable: true };
  }
  if (input.hasClips === false) return null;
  if (input.accountCount === 0) {
    return { kind: 'noAccount', text: 'No accounts are connected, so approved clips cannot post yet.', ...connect, dismissable: false };
  }
  if (input.accountCount !== null && input.accountCount > 0 && input.noRule.count > 0) {
    const names = input.noRule.creators;
    const text = names.length === 0
      ? `${input.noRule.count === 1 ? '1 clip has' : `${input.noRule.count} clips have`} no posting rule.`
      : `${nameList(names)} ${names.length === 1 ? 'has' : 'have'} no posting rule.`;
    return { kind: 'noRule', text, linkLabel: 'Set posting rules', href: '/social-accounts', dismissable: false };
  }
  return null;
}

export interface Problem {
  kind: 'quality' | 'brand' | 'flagged' | 'notReady';
  text: string;
  /** The link after the text ("See why"), when there is one. */
  link?: { label: string; href: string };
}

/**
 * What to check before deciding, in the order the rail lists them. Only what is wrong is listed: the brand check
 * score is hidden when the clip passed it.
 */
export function primaryProblems(clip: ClipListItem, _dest?: unknown): Problem[] {
  const out: Problem[] = [];
  if (clip.qualityIssue) out.push({ kind: 'quality', text: `Check before approving: ${clip.qualityIssue}` });
  if (!clip.compliancePassed) {
    out.push({ kind: 'brand', text: `Brand check failed (${clip.complianceScore}/100).`, link: { label: 'See why', href: `/clips/${clip.id}` } });
  }
  if (clip.approvalStatus === 'NEEDS_REVIEW') out.push({ kind: 'flagged', text: 'Flagged for a second look' });
  if (clip.executionStatus !== 'COMPLETED') out.push({ kind: 'notReady', text: 'Still being made' });
  return out;
}

const CATEGORY_LABELS: Record<string, string> = {
  FUNNY: 'Funny moment',
  REACTION: 'Reaction',
  INSIGHT: 'Insight',
  STORY: 'Story',
  HOT_TAKE: 'Hot take',
  EMOTIONAL: 'Emotional moment',
  TUTORIAL: 'How-to',
  GAMEPLAY: 'Gameplay',
  ANNOUNCEMENT: 'Announcement',
};

/** The kind of moment in plain words; nothing for OTHER or an unknown code, since "Other" tells a reviewer nothing. */
export function categoryLabel(code: string | null | undefined): string | null {
  if (!code) return null;
  return CATEGORY_LABELS[code] ?? null;
}

/** The parts of a keyboard event the queue reads, so tests can build one without a browser. */
export interface KeyEventLike {
  key: string;
  shiftKey?: boolean;
  metaKey?: boolean;
  ctrlKey?: boolean;
  altKey?: boolean;
  defaultPrevented?: boolean;
  /** True for the copies the browser sends while a key is held down. */
  repeat?: boolean;
  /** A DOM element in the browser; anything with `closest` in tests. */
  target: EventTarget | { closest?: (selector: string) => unknown; tagName?: string; type?: string } | null;
}

const TYPING = 'input, textarea, select, [contenteditable]:not([contenteditable="false"])';
/** Keys a focused button or link already answers natively (activate it); the queue leaves them alone there. */
const NATIVE_ON_CONTROLS = new Set([' ', 'Enter']);
/** Keys a focused video answers natively: play or pause and seek. */
const NATIVE_IN_VIDEO = new Set([' ', 'ArrowLeft', 'ArrowRight', 'ArrowUp', 'ArrowDown']);

/**
 * Keys that may repeat while held: moving between clips and seeking. Every other key decides, opens or toggles
 * something, so a held A must count once; otherwise each repeat would approve the clip that just moved onto the
 * stage, and only the last of them could be undone.
 */
const REPEATABLE = new Set(['j', 'k', 'ArrowDown', 'ArrowUp', 'ArrowLeft', 'ArrowRight']);
/**
 * Any open dialog or menu other than the page's own keys table: the account menu, the clipping progress popover,
 * the notifications panel. While focus is in one of them the keys belong to it, not to the clip behind it. The
 * keys table (a native dialog) needs no exception: with help open keyAction only answers Esc, and the native
 * dialog closes itself on Esc.
 */
const DIALOG = 'dialog, [role="dialog"], [role="alertdialog"], [role="menu"]';

function inside(target: KeyEventLike['target'], selector: string): boolean {
  const closest = (target as { closest?: unknown } | null)?.closest;
  return typeof closest === 'function' && !!(closest as (s: string) => unknown).call(target, selector);
}

/** A range or checkbox input: a control set with a pointer or one key, not a text field. */
function isPointControl(target: KeyEventLike['target']): boolean {
  const t = target as { tagName?: unknown; type?: unknown } | null;
  return String(t?.tagName ?? '').toLowerCase() === 'input' && ['range', 'checkbox'].includes(String(t?.type ?? '').toLowerCase());
}

/**
 * Whether the queue should leave a key alone: a modifier is held, something already handled it, the person is
 * typing, a disclosure summary has focus, or the key is one a focused video or button answers itself. A/R/J/K
 * still act on a focused video, so pressing play with the mouse never makes the keys go quiet.
 */
export function shouldIgnoreKey(event: KeyEventLike): boolean {
  if (event.metaKey || event.ctrlKey || event.altKey || event.defaultPrevented) return true;
  if (event.repeat && !REPEATABLE.has(event.key.length === 1 ? event.key.toLowerCase() : event.key)) return true;
  const t = event.target;
  if (inside(t, DIALOG)) return true;
  // The player's scrub bar and the select checkboxes are inputs, but nobody types in them. After dragging the scrub
  // or ticking a row, A/R/J/K must still act (no silent keys); only the keys those controls answer stay native.
  if (isPointControl(t)) return NATIVE_IN_VIDEO.has(event.key) || NATIVE_ON_CONTROLS.has(event.key) || event.key === 'Home' || event.key === 'End';
  if (inside(t, TYPING)) return true;
  if (inside(t, 'summary')) return true;
  if (NATIVE_IN_VIDEO.has(event.key) && inside(t, 'video')) return true;
  if (NATIVE_ON_CONTROLS.has(event.key) && inside(t, 'button, a[href], [role="button"]')) return true;
  return false;
}

export type KeyAction =
  | { type: 'move'; id: string }
  | { type: 'grow'; id: string }
  | { type: 'slate' }
  | { type: 'nextBatch' }
  | { type: 'approve'; id: string }
  | { type: 'reject'; id: string }
  | { type: 'edit'; id: string }
  | { type: 'fix'; id: string }
  | { type: 'undo' }
  | { type: 'select'; id: string | null; range: boolean }
  | { type: 'open'; id: string }
  | { type: 'reasons' }
  | { type: 'help' }
  | { type: 'play' }
  | { type: 'mute' }
  | { type: 'seek'; delta: number }
  | { type: 'closeHelp' }
  | { type: 'disarm' }
  | { type: 'clearSelection' }
  | { type: 'leaveSelect' }
  | { type: 'noop'; reason: 'failed' | 'busy' | 'nothingToFix' | 'nothingToUndo' | 'notReady' };

/** What the key handler knows about the queue at the moment a key is pressed. */
export interface KeyContext {
  /** Waiting clips in order, as shown (clips saving in a group decision left out). */
  clips: readonly Pick<ClipListItem, 'id' | 'compliancePassed' | 'executionStatus'>[];
  currentId: string | null;
  /** How many clips the Up next list renders. */
  shown: number;
  /** The current batch's clip ids; J past its last clip shows the batch slate. Null in the list layout. */
  batchIds: readonly string[] | null;
  canReview: boolean;
  canEdit: boolean;
  bulkBusy: boolean;
  hasPending: boolean;
  slate: boolean;
  helpOpen: boolean;
  armed: boolean;
  selectMode: boolean;
  selectedCount: number;
  /** Focus is in the stage or the Up next list (the arrow keys move between clips only there). */
  focusInQueue: boolean;
  /** Focus is in the player (left and right seek only there). */
  focusInPlayer: boolean;
}

/**
 * The single place that turns a key into what it does, always on `currentId` (never on the focused element or the
 * first clip), so a key acts on the clip the reviewer is looking at. Returns null for a key the queue does not use,
 * which the caller leaves to the browser.
 */
export function keyAction(event: KeyEventLike, ctx: KeyContext): KeyAction | null {
  const { key } = event;
  // Help open: only Esc (to close it) does anything, so a key pressed to read the table cannot decide a clip.
  if (ctx.helpOpen) return key === 'Escape' ? { type: 'closeHelp' } : null;
  if (key === 'Escape') {
    if (ctx.armed) return { type: 'disarm' };
    if (ctx.selectedCount > 0) return { type: 'clearSelection' };
    if (ctx.selectMode) return { type: 'leaveSelect' };
    return null;
  }

  const lower = key.length === 1 ? key.toLowerCase() : key;
  // The batch slate replaces the stage: Enter continues, Z can still take back the last decision.
  if (ctx.slate) {
    if (key === 'Enter') return { type: 'nextBatch' };
    if (ctx.canReview && (lower === 'z' || lower === 'u')) return ctx.hasPending ? { type: 'undo' } : { type: 'noop', reason: 'nothingToUndo' };
    if (key === '?') return { type: 'help' };
    return null;
  }

  const ids = ctx.clips.map((c) => c.id);
  const at = ctx.currentId ? ids.indexOf(ctx.currentId) : -1;
  const index = at === -1 ? 0 : at;
  const current = ctx.clips[index] ?? null;

  const isArrowMove = key === 'ArrowDown' || key === 'ArrowUp';
  if (isArrowMove && !ctx.focusInQueue) return null;
  if (lower === 'j' || key === 'ArrowDown') {
    if (!current) return null;
    // With no current clip yet, J starts at the first one.
    if (at === -1) return { type: 'move', id: current.id };
    const next = ctx.clips[index + 1];
    if (!next) return null;
    if (ctx.batchIds && !ctx.batchIds.includes(next.id)) return { type: 'slate' };
    if (index + 1 >= ctx.shown) return { type: 'grow', id: next.id };
    return { type: 'move', id: next.id };
  }
  if (lower === 'k' || key === 'ArrowUp') {
    if (!current) return null;
    const prev = ctx.clips[index - 1];
    if (!prev) return null;
    // Moving back stays inside the batch, so the ruler and the count keep describing what is on screen.
    if (ctx.batchIds && !ctx.batchIds.includes(prev.id)) return null;
    return { type: 'move', id: prev.id };
  }
  if (key === ' ') return current ? { type: 'play' } : null;
  if (lower === 'm') return { type: 'mute' };
  if (key === 'ArrowLeft' || key === 'ArrowRight') {
    if (!ctx.focusInPlayer) return null;
    return { type: 'seek', delta: key === 'ArrowLeft' ? -3 : 3 };
  }

  // The keys table is useful to someone who can only watch too (it lists the watching keys for them).
  if (key === '?') return { type: 'help' };

  // E only opens the editor, so it follows clip.edit alone: an editor without reviewer access still has the Edit
  // button, and its key cap must work.
  if (lower === 'e') return ctx.canEdit && current ? { type: 'edit', id: current.id } : null;

  // Everything below changes or opens a clip, so a person who can only watch gets none of it.
  if (!ctx.canReview) return null;

  if (lower === 'z' || lower === 'u') return ctx.hasPending ? { type: 'undo' } : { type: 'noop', reason: 'nothingToUndo' };
  if (lower === 't') return current ? { type: 'reasons' } : null;
  if (!current) return null;

  if (lower === 'a') {
    if (ctx.bulkBusy) return { type: 'noop', reason: 'busy' };
    if (current.executionStatus !== 'COMPLETED') return { type: 'noop', reason: 'notReady' };
    if (!current.compliancePassed) return { type: 'noop', reason: 'failed' };
    return { type: 'approve', id: current.id };
  }
  if (lower === 'r') {
    if (ctx.bulkBusy) return { type: 'noop', reason: 'busy' };
    return { type: 'reject', id: current.id };
  }
  if (lower === 'f') {
    if (current.compliancePassed) return { type: 'noop', reason: 'nothingToFix' };
    return ctx.canEdit ? { type: 'fix', id: current.id } : null;
  }
  if (lower === 'x') {
    // X turns select mode on; it ticks the current clip only when that clip may be approved in a group.
    const ok = current.compliancePassed && !ctx.bulkBusy;
    return { type: 'select', id: ok ? current.id : null, range: !!event.shiftKey };
  }
  if (lower === 'o' || key === 'Enter') return { type: 'open', id: current.id };
  return null;
}

/**
 * The clips between the last one ticked and this one, both included, that may be selected. Shift-click and
 * Shift+X use it. Without a last ticked clip it is just this one.
 */
export function rangeSelect(ids: readonly string[], from: string | null, to: string, selectable: (id: string) => boolean): string[] {
  const end = ids.indexOf(to);
  if (end === -1) return [];
  const start = from ? ids.indexOf(from) : -1;
  if (start === -1) return selectable(to) ? [to] : [];
  const [lo, hi] = start <= end ? [start, end] : [end, start];
  return ids.slice(lo, hi + 1).filter(selectable);
}

/**
 * Destination checks in request-sized groups, the current clip and the ones after it first, so the rail fills in
 * before the rest of a long queue is checked. Each id appears once.
 */
export function orderDestinationChunks(ids: readonly string[], currentId: string | null, size: number): string[][] {
  if (size <= 0 || ids.length === 0) return [];
  const at = currentId ? ids.indexOf(currentId) : -1;
  const start = at === -1 ? 0 : at;
  const ordered = [...ids.slice(start), ...ids.slice(0, start)];
  const chunks: string[][] = [];
  for (let i = 0; i < ordered.length; i += size) chunks.push(ordered.slice(i, i + size));
  return chunks;
}

/**
 * The editor link for a clip, with a way back to this exact place in the queue: the same recording filter, the
 * same clip (`at`), and the list layout when that is what the reviewer uses.
 */
export function editReturnUrl(id: string, recording: string | null, layout?: 'list' | null): string {
  const qs = new URLSearchParams();
  if (recording) qs.set('recording', recording);
  if (layout === 'list') qs.set('layout', 'list');
  qs.set('at', id);
  return `/clips/${id}/edit?return=${encodeURIComponent(`/approvals?${qs.toString()}`)}`;
}

/* ------------------------------------------------------------------------------------------------------------ */
/* The single undo slot (usePendingDecision runs it; the rules are here so they can be tested).                    */
/* ------------------------------------------------------------------------------------------------------------ */

/** A decision made but not sent yet, kept for the undo window. Never written to storage (crash rule). */
export interface PendingSlot {
  id: string;
  decision: ReviewDecision;
  clip: ClipListItem;
  /** Where the clip was in the list, so undo can put it back in the same place. */
  index: number;
  sendAt: number;
}

/** One decision request to make. `keepalive` lets it finish when the page is being left. */
export interface SendRequest { id: string; decision: ReviewDecision; clip: ClipListItem; keepalive: boolean }

export type FlushReason = 'newer' | 'pagehide' | 'hidden' | 'navigate' | 'unmount' | 'bulk';

export type PendingEvent =
  | { type: 'decide'; id: string; decision: ReviewDecision; clip: ClipListItem; index: number; now: number; undoMs: number }
  | { type: 'timer' }
  | { type: 'flush'; reason: FlushReason }
  | { type: 'undo' };

export interface PendingStep {
  slot: PendingSlot | null;
  /** Requests to send now, in order. */
  send: SendRequest[];
  /** Set by undo: the clip to put back and where. Nothing is sent. */
  restore: { clip: ClipListItem; index: number; id: string } | null;
}

const toSend = (slot: PendingSlot, keepalive: boolean): SendRequest => ({ id: slot.id, decision: slot.decision, clip: slot.clip, keepalive });

/**
 * One step of the undo slot. There is only ever one pending decision: a newer one sends the older at once. When
 * the window is 0 the decision is sent straight away, which is how the page behaved before undo.
 */
export function pendingReducer(slot: PendingSlot | null, event: PendingEvent): PendingStep {
  switch (event.type) {
    case 'decide': {
      const send: SendRequest[] = slot ? [toSend(slot, true)] : [];
      const next: PendingSlot = { id: event.id, decision: event.decision, clip: event.clip, index: event.index, sendAt: event.now + event.undoMs };
      if (event.undoMs <= 0) return { slot: null, send: [...send, toSend(next, false)], restore: null };
      return { slot: next, send, restore: null };
    }
    case 'timer':
      return slot ? { slot: null, send: [toSend(slot, false)], restore: null } : { slot: null, send: [], restore: null };
    case 'flush':
      // Sent with keepalive: the page may be on its way out and the request must still arrive.
      return slot ? { slot: null, send: [toSend(slot, true)], restore: null } : { slot: null, send: [], restore: null };
    case 'undo':
      return slot
        ? { slot: null, send: [], restore: { clip: slot.clip, index: slot.index, id: slot.id } }
        : { slot: null, send: [], restore: null };
  }
}

/** Puts a clip back at its old place in the list (undo), without doubling it if a reload already returned it. */
export function restoreAt<T extends { id: string }>(list: readonly T[], item: T, index: number): T[] {
  const without = list.filter((c) => c.id !== item.id);
  const at = Math.max(0, Math.min(index, without.length));
  return [...without.slice(0, at), item, ...without.slice(at)];
}
