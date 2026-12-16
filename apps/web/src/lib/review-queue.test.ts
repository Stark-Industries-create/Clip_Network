import { describe, expect, it } from 'vitest';
import type { ClipListItem } from './saas-types';
import {
  batchOf, batchSlots, categoryLabel, editReturnUrl, keyAction, nextBatchIds, nextCurrentId, noticeFor, orderDestinationChunks,
  paceMinutes, pendingReducer, primaryProblems, rangeSelect, restoreAt, shouldIgnoreKey,
  type KeyContext, type KeyEventLike, type PendingSlot,
} from './review-queue';

/** A stand-in for a DOM element: `closest` answers for the tags and attributes it was given. */
function el(tag: string, opts: { contentEditable?: boolean; role?: string; parents?: string[] } = {}) {
  const chain = [tag, ...(opts.parents ?? [])];
  return {
    closest(selector: string) {
      for (const part of selector.split(',').map((s) => s.trim())) {
        if (part.startsWith('[contenteditable]') && opts.contentEditable) return this;
        if (opts.role && part === `[role="${opts.role}"]`) return this;
        const name = part.replace(/\[.*$/, '');
        if (name && chain.includes(name)) return this;
      }
      return null;
    },
  };
}

const key = (k: string, target: KeyEventLike['target'] = el('div'), extra: Partial<KeyEventLike> = {}): KeyEventLike => ({ key: k, target, ...extra });

function clip(id: string, over: Partial<ClipListItem> = {}): ClipListItem {
  return {
    id, title: `Clip ${id}`, durationSec: 30, executionStatus: 'COMPLETED', approvalStatus: 'AWAITING_APPROVAL',
    compliancePassed: true, complianceScore: 90, ...over,
  } as ClipListItem;
}

function ctx(over: Partial<KeyContext> = {}): KeyContext {
  const clips = [clip('a'), clip('b'), clip('c'), clip('d')];
  return {
    clips, currentId: 'a', shown: 20, batchIds: clips.map((c) => c.id), canReview: true, canEdit: true, bulkBusy: false,
    hasPending: false, slate: false, helpOpen: false, armed: false, selectMode: false, selectedCount: 0,
    focusInQueue: true, focusInPlayer: false, ...over,
  };
}

describe('nextCurrentId', () => {
  it('moves to the next clip, to the previous at the end, and to nothing when it was the only one', () => {
    expect(nextCurrentId(['a', 'b', 'c'], 'b')).toBe('c');
    expect(nextCurrentId(['a', 'b', 'c'], 'c')).toBe('b');
    expect(nextCurrentId(['a'], 'a')).toBeNull();
  });
});

describe('batches', () => {
  it('counts batches of 20 from 0', () => {
    expect(batchOf(0)).toBe(0);
    expect(batchOf(19)).toBe(0);
    expect(batchOf(20)).toBe(1);
  });

  it('starts the next batch after the last clip of the old one still waiting, and wraps at the end', () => {
    const waiting = ['s', 'x', 'y', 'z'];
    expect(nextBatchIds(waiting, ['s'], 2)).toEqual(['x', 'y']);
    expect(nextBatchIds(waiting, ['gone'], 2)).toEqual(['s', 'x']);
    expect(nextBatchIds(waiting, ['z'], 2)).toEqual(['s', 'x']);
  });

  it('fills the ruler from the decisions, the pending clip and the current clip', () => {
    const slots = batchSlots(
      [{ id: 'a', decision: 'APPROVED', at: 1, batch: 0 }, { id: 'b', decision: 'REJECTED', at: 2, batch: 0 }],
      ['a', 'b', 'c', 'd', 'e'],
      { currentId: 'd', pendingId: 'c', size: 6 },
    );
    expect(slots).toEqual(['approved', 'rejected', 'pending', 'current', 'left', 'left']);
  });
});

describe('shouldIgnoreKey', () => {
  it('ignores keys while typing or on a focused summary', () => {
    expect(shouldIgnoreKey(key('a', el('input')))).toBe(true);
    expect(shouldIgnoreKey(key('a', el('textarea')))).toBe(true);
    expect(shouldIgnoreKey(key('a', el('select')))).toBe(true);
    expect(shouldIgnoreKey(key('a', el('div', { contentEditable: true })))).toBe(true);
    expect(shouldIgnoreKey(key('j', el('summary')))).toBe(true);
  });

  it('acts on a focused video for the decision and move keys', () => {
    for (const k of ['a', 'r', 'j', 'k', 'e', 'z', 'x']) expect(shouldIgnoreKey(key(k, el('video')))).toBe(false);
  });

  it('leaves Space and the arrows to a focused video', () => {
    for (const k of [' ', 'ArrowLeft', 'ArrowRight', 'ArrowUp', 'ArrowDown']) expect(shouldIgnoreKey(key(k, el('video')))).toBe(true);
  });

  it('ignores keys with a modifier or already handled', () => {
    expect(shouldIgnoreKey(key('a', el('div'), { metaKey: true }))).toBe(true);
    expect(shouldIgnoreKey(key('a', el('div'), { ctrlKey: true }))).toBe(true);
    expect(shouldIgnoreKey(key('a', el('div'), { altKey: true }))).toBe(true);
    expect(shouldIgnoreKey(key('a', el('div'), { defaultPrevented: true }))).toBe(true);
    expect(shouldIgnoreKey(key('a', el('div')))).toBe(false);
  });

  it('leaves Space and Enter to a focused button', () => {
    expect(shouldIgnoreKey(key(' ', el('button')))).toBe(true);
    expect(shouldIgnoreKey(key('Enter', el('button')))).toBe(true);
    expect(shouldIgnoreKey(key('a', el('button')))).toBe(false);
  });

  it('keeps the queue keys on a focused scrub bar or checkbox, leaving only their own keys native', () => {
    for (const type of ['range', 'checkbox']) {
      const target = { ...el('input'), tagName: 'INPUT', type };
      for (const k of ['a', 'r', 'j', 'k', 'z', 'x']) expect(shouldIgnoreKey(key(k, target))).toBe(false);
      for (const k of [' ', 'ArrowLeft', 'ArrowRight', 'Home', 'End']) expect(shouldIgnoreKey(key(k, target))).toBe(true);
    }
    // A text input is still a place to type.
    expect(shouldIgnoreKey(key('a', { ...el('input'), tagName: 'INPUT', type: 'text' }))).toBe(true);
  });

  it('counts a held decision key once, but lets J, K and the arrows repeat', () => {
    for (const k of ['a', 'A', 'r', 'x', 'f', 'z', 'u', 'e', 'o', 'Enter']) expect(shouldIgnoreKey(key(k, el('div'), { repeat: true }))).toBe(true);
    for (const k of ['j', 'K', 'ArrowDown', 'ArrowUp', 'ArrowLeft', 'ArrowRight']) expect(shouldIgnoreKey(key(k, el('div'), { repeat: true }))).toBe(false);
    expect(shouldIgnoreKey(key('a', el('div'), { repeat: false }))).toBe(false);
  });

  it('leaves keys to an open menu or popover', () => {
    for (const k of ['a', 'r', 'x', 'e', 'o']) {
      expect(shouldIgnoreKey(key(k, el('a', { role: 'dialog' })))).toBe(true);
      expect(shouldIgnoreKey(key(k, el('button', { parents: ['dialog'] })))).toBe(true);
      expect(shouldIgnoreKey(key(k, el('a', { role: 'menu' })))).toBe(true);
    }
  });
});

describe('keyAction', () => {
  it('says why A does nothing on a failed clip and during a group decision', () => {
    const failed = ctx({ clips: [clip('a', { compliancePassed: false })] });
    expect(keyAction(key('a'), failed)).toEqual({ type: 'noop', reason: 'failed' });
    expect(keyAction(key('a'), ctx({ bulkBusy: true }))).toEqual({ type: 'noop', reason: 'busy' });
    expect(keyAction(key('r'), ctx({ bulkBusy: true }))).toEqual({ type: 'noop', reason: 'busy' });
  });

  it('approves the current clip, not the first one (wrong-clip regression)', () => {
    expect(keyAction(key('a'), ctx({ currentId: 'c' }))).toEqual({ type: 'approve', id: 'c' });
    expect(keyAction(key('A'), ctx({ currentId: 'b' }))).toEqual({ type: 'approve', id: 'b' });
    expect(keyAction(key('r'), ctx({ currentId: 'd' }))).toEqual({ type: 'reject', id: 'd' });
  });

  it('moves with J and K, grows the list past what is shown, and shows the slate at the batch end', () => {
    expect(keyAction(key('j'), ctx({ currentId: 'a' }))).toEqual({ type: 'move', id: 'b' });
    expect(keyAction(key('k'), ctx({ currentId: 'b' }))).toEqual({ type: 'move', id: 'a' });
    expect(keyAction(key('j'), ctx({ currentId: 'b', shown: 2 }))).toEqual({ type: 'grow', id: 'c' });
    expect(keyAction(key('j'), ctx({ currentId: 'b', batchIds: ['a', 'b'] }))).toEqual({ type: 'slate' });
    expect(keyAction(key('j'), ctx({ currentId: 'd' }))).toBeNull();
  });

  it('moves with the arrows only while focus is in the queue', () => {
    expect(keyAction(key('ArrowDown'), ctx({ focusInQueue: true }))).toEqual({ type: 'move', id: 'b' });
    expect(keyAction(key('ArrowDown'), ctx({ focusInQueue: false }))).toBeNull();
  });

  it('says there is nothing to undo when no decision is waiting', () => {
    expect(keyAction(key('z'), ctx())).toEqual({ type: 'noop', reason: 'nothingToUndo' });
    expect(keyAction(key('z'), ctx({ hasPending: true }))).toEqual({ type: 'undo' });
    expect(keyAction(key('u'), ctx({ hasPending: true }))).toEqual({ type: 'undo' });
  });

  it('closes help, disarms, clears the selection and leaves select mode with Esc, in that order', () => {
    const all = { helpOpen: true, armed: true, selectedCount: 2, selectMode: true };
    expect(keyAction(key('Escape'), ctx(all))).toEqual({ type: 'closeHelp' });
    expect(keyAction(key('Escape'), ctx({ ...all, helpOpen: false }))).toEqual({ type: 'disarm' });
    expect(keyAction(key('Escape'), ctx({ ...all, helpOpen: false, armed: false }))).toEqual({ type: 'clearSelection' });
    expect(keyAction(key('Escape'), ctx({ ...all, helpOpen: false, armed: false, selectedCount: 0 }))).toEqual({ type: 'leaveSelect' });
    expect(keyAction(key('Escape'), ctx())).toBeNull();
  });

  it('ignores every other key while help is open', () => {
    expect(keyAction(key('a'), ctx({ helpOpen: true }))).toBeNull();
  });

  it('only lets a person who can watch move, play and mute', () => {
    const readOnly = ctx({ canReview: false });
    expect(keyAction(key('j'), readOnly)).toEqual({ type: 'move', id: 'b' });
    expect(keyAction(key(' '), readOnly)).toEqual({ type: 'play' });
    expect(keyAction(key('m'), readOnly)).toEqual({ type: 'mute' });
    expect(keyAction(key('a'), readOnly)).toBeNull();
    expect(keyAction(key('r'), readOnly)).toBeNull();
    expect(keyAction(key('z'), readOnly)).toBeNull();
    // The keys table lists the watching keys for them, so ? opens it.
    expect(keyAction(key('?'), readOnly)).toEqual({ type: 'help' });
  });

  it('opens the editor with E for an editor without reviewer access, and for nobody without clip.edit', () => {
    expect(keyAction(key('e'), ctx({ canReview: false, canEdit: true, currentId: 'b' }))).toEqual({ type: 'edit', id: 'b' });
    expect(keyAction(key('e'), ctx({ canReview: true, canEdit: true, currentId: 'c' }))).toEqual({ type: 'edit', id: 'c' });
    expect(keyAction(key('e'), ctx({ canReview: true, canEdit: false }))).toBeNull();
    expect(keyAction(key('e'), ctx({ canReview: false, canEdit: false }))).toBeNull();
    // Fix automatically has no button without reviewer access, so F stays quiet there.
    expect(keyAction(key('f'), ctx({ canReview: false, clips: [clip('a', { compliancePassed: false })] }))).toBeNull();
  });

  it('fixes only a failed clip, and only for an editor', () => {
    expect(keyAction(key('f'), ctx())).toEqual({ type: 'noop', reason: 'nothingToFix' });
    const failed = [clip('a', { compliancePassed: false })];
    expect(keyAction(key('f'), ctx({ clips: failed }))).toEqual({ type: 'fix', id: 'a' });
    expect(keyAction(key('f'), ctx({ clips: failed, canEdit: false }))).toBeNull();
  });

  it('continues to the next batch with Enter on the slate', () => {
    expect(keyAction(key('Enter'), ctx({ slate: true }))).toEqual({ type: 'nextBatch' });
    expect(keyAction(key('a'), ctx({ slate: true }))).toBeNull();
  });

  it('selects the current clip with X and a range with Shift+X', () => {
    expect(keyAction(key('x'), ctx({ currentId: 'b' }))).toEqual({ type: 'select', id: 'b', range: false });
    expect(keyAction(key('X', el('div'), { shiftKey: true }), ctx({ currentId: 'b' }))).toEqual({ type: 'select', id: 'b', range: true });
    const failed = [clip('a', { compliancePassed: false })];
    expect(keyAction(key('x'), ctx({ clips: failed }))).toEqual({ type: 'select', id: null, range: false });
  });

  it('seeks only with focus in the player', () => {
    expect(keyAction(key('ArrowLeft'), ctx({ focusInPlayer: true }))).toEqual({ type: 'seek', delta: -3 });
    expect(keyAction(key('ArrowRight'), ctx())).toBeNull();
  });
});

describe('paceMinutes', () => {
  it('waits for 5 gaps, uses the median and never says less than a minute', () => {
    expect(paceMinutes([1000, 1000, 1000, 1000], 10)).toBeNull();
    // Median 10 s; 30 clips = 300 s = 5 min. The 600 s outlier does not move it.
    expect(paceMinutes([8000, 10_000, 600_000, 10_000, 12_000], 30)).toBe(5);
    expect(paceMinutes([1000, 1000, 1000, 1000, 1000], 2)).toBe(1);
  });
});

describe('noticeFor', () => {
  const noRule = { count: 2, creators: ['Ana', 'Ben', 'Cy', 'Dee', 'Eli'] };
  it('puts the after-approve hint first, then no account, then no rule', () => {
    expect(noticeFor({ accountCount: 0, noRule, connectHint: true })?.kind).toBe('connectHint');
    expect(noticeFor({ accountCount: 0, noRule, connectHint: false })?.kind).toBe('noAccount');
    const rule = noticeFor({ accountCount: 2, noRule, connectHint: false });
    expect(rule?.kind).toBe('noRule');
    expect(rule?.text).toBe('Ana, Ben, Cy and 2 more have no posting rule.');
    expect(noticeFor({ accountCount: 2, noRule: { count: 0, creators: [] }, connectHint: false })).toBeNull();
    expect(noticeFor({ accountCount: null, noRule, connectHint: false })).toBeNull();
  });

  it('names one, two or three creators in plain words', () => {
    expect(noticeFor({ accountCount: 1, noRule: { count: 1, creators: ['Ana'] }, connectHint: false })?.text).toBe('Ana has no posting rule.');
    expect(noticeFor({ accountCount: 1, noRule: { count: 2, creators: ['Ana', 'Ben', 'Cy'] }, connectHint: false })?.text).toBe('Ana, Ben and Cy have no posting rule.');
  });
});

describe('primaryProblems', () => {
  it('hides the brand check when it passed', () => {
    expect(primaryProblems(clip('a'))).toEqual([]);
  });

  it('lists the problems in rail order', () => {
    const kinds = primaryProblems(clip('a', {
      qualityIssue: 'Audio is quiet', compliancePassed: false, complianceScore: 41, approvalStatus: 'NEEDS_REVIEW', executionStatus: 'RENDERING',
    } as Partial<ClipListItem>)).map((p) => p.kind);
    expect(kinds).toEqual(['quality', 'brand', 'flagged', 'notReady']);
    expect(primaryProblems(clip('a', { compliancePassed: false, complianceScore: 41 }))[0]?.text).toBe('Brand check failed (41/100).');
  });
});

describe('categoryLabel', () => {
  it('names every kind of moment and says nothing for OTHER', () => {
    expect(categoryLabel('FUNNY')).toBe('Funny moment');
    expect(categoryLabel('REACTION')).toBe('Reaction');
    expect(categoryLabel('INSIGHT')).toBe('Insight');
    expect(categoryLabel('STORY')).toBe('Story');
    expect(categoryLabel('HOT_TAKE')).toBe('Hot take');
    expect(categoryLabel('EMOTIONAL')).toBe('Emotional moment');
    expect(categoryLabel('TUTORIAL')).toBe('How-to');
    expect(categoryLabel('GAMEPLAY')).toBe('Gameplay');
    expect(categoryLabel('ANNOUNCEMENT')).toBe('Announcement');
    expect(categoryLabel('OTHER')).toBeNull();
    expect(categoryLabel(undefined)).toBeNull();
  });
});

describe('rangeSelect', () => {
  it('takes the range in either direction and skips clips that cannot be selected', () => {
    const ids = ['a', 'b', 'c', 'd'];
    const ok = (id: string) => id !== 'c';
    expect(rangeSelect(ids, 'a', 'd', ok)).toEqual(['a', 'b', 'd']);
    expect(rangeSelect(ids, 'd', 'b', ok)).toEqual(['b', 'd']);
    expect(rangeSelect(ids, null, 'b', ok)).toEqual(['b']);
    expect(rangeSelect(ids, null, 'c', ok)).toEqual([]);
  });
});

describe('orderDestinationChunks', () => {
  it('checks the current clip and the ones after it first, in chunks of the given size', () => {
    const ids = Array.from({ length: 120 }, (_, i) => `c${i}`);
    const chunks = orderDestinationChunks(ids, 'c30', 50);
    expect(chunks[0]?.[0]).toBe('c30');
    expect(chunks.every((c) => c.length <= 50)).toBe(true);
    expect(chunks.flat().sort()).toEqual([...ids].sort());
    expect(orderDestinationChunks(ids, null, 50)[0]?.[0]).toBe('c0');
  });
});

describe('editReturnUrl', () => {
  it('carries the recording filter and the clip back to the queue', () => {
    const href = editReturnUrl('clip 1', 'rec&2');
    expect(href.startsWith('/clips/clip 1/edit?return=')).toBe(true);
    const back = decodeURIComponent(href.split('return=')[1]!);
    const qs = new URLSearchParams(back.split('?')[1]);
    expect(back.startsWith('/approvals?')).toBe(true);
    expect(qs.get('recording')).toBe('rec&2');
    expect(qs.get('at')).toBe('clip 1');
    expect(editReturnUrl('a', null)).toBe(`/clips/a/edit?return=${encodeURIComponent('/approvals?at=a')}`);
  });
});

describe('pendingReducer', () => {
  const slot = (id: string, index = 0): PendingSlot => ({ id, decision: 'APPROVED', clip: clip(id), index, sendAt: 5000 });
  const decide = (id: string, undoMs = 5000, index = 0) =>
    ({ type: 'decide', id, decision: 'REJECTED', clip: clip(id), index, now: 0, undoMs }) as const;

  it('holds a decision for the undo window without sending it', () => {
    const step = pendingReducer(null, decide('a'));
    expect(step.send).toEqual([]);
    expect(step.slot?.id).toBe('a');
    expect(step.slot?.sendAt).toBe(5000);
  });

  it('sends the older decision at once when a newer one is made', () => {
    const step = pendingReducer(slot('a'), decide('b'));
    expect(step.send.map((s) => s.id)).toEqual(['a']);
    expect(step.slot?.id).toBe('b');
  });

  it('puts the clip back at its old place on undo and sends nothing', () => {
    const step = pendingReducer(slot('b', 3), { type: 'undo' });
    expect(step.send).toEqual([]);
    expect(step.slot).toBeNull();
    expect(step.restore).toMatchObject({ id: 'b', index: 3 });
    expect(restoreAt([clip('a'), clip('c')], clip('b'), 1).map((c) => c.id)).toEqual(['a', 'b', 'c']);
    expect(restoreAt([clip('a'), clip('b')], clip('b'), 0).map((c) => c.id)).toEqual(['b', 'a']);
  });

  it('sends at once when the undo window is 0', () => {
    const step = pendingReducer(null, decide('a', 0));
    expect(step.slot).toBeNull();
    expect(step.send).toEqual([{ id: 'a', decision: 'REJECTED', clip: clip('a'), keepalive: false }]);
  });

  it('sends a flushed decision with keepalive, and a timed one without', () => {
    expect(pendingReducer(slot('a'), { type: 'flush', reason: 'pagehide' }).send[0]?.keepalive).toBe(true);
    expect(pendingReducer(slot('a'), decide('b')).send[0]?.keepalive).toBe(true);
    expect(pendingReducer(slot('a'), { type: 'timer' }).send[0]?.keepalive).toBe(false);
    expect(pendingReducer(null, { type: 'flush', reason: 'unmount' }).send).toEqual([]);
  });
});
