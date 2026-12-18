import { describe, expect, it } from 'vitest';
import { allSelected, selectAll, selectRange, toggleId } from './useClipSelection';

// Twenty clips in the filtered order; the page may only have rendered the first few of them.
const ids = Array.from({ length: 20 }, (_, i) => `c${i}`);

describe('clip selection', () => {
  it('toggles one id on and off', () => {
    const once = toggleId(new Set(), 'c1');
    expect([...once]).toEqual(['c1']);
    expect([...toggleId(once, 'c1')]).toEqual([]);
  });

  it('selects a range by filtered order, including clips that are not rendered', () => {
    // Anchor on c2 (rendered), Shift on c17 (past a 10-clip page): every id between is picked.
    const picked = selectRange(new Set(['c2']), ids, 'c2', 'c17');
    expect(picked.size).toBe(16);
    expect(picked.has('c10')).toBe(true);
    expect(picked.has('c18')).toBe(false);
  });

  it('selects a range backwards and keeps what was already picked', () => {
    const picked = selectRange(new Set(['c19']), ids, 'c9', 'c5');
    expect([...picked].sort()).toEqual(['c19', 'c5', 'c6', 'c7', 'c8', 'c9'].sort());
  });

  it('selects just the clip when there is no anchor, or the anchor left the list', () => {
    expect([...selectRange(new Set(), ids, null, 'c4')]).toEqual(['c4']);
    expect([...selectRange(new Set(), ids, 'gone', 'c4')]).toEqual(['c4']);
  });

  it('selects every clip that matches, and knows when all are picked', () => {
    const all = selectAll(new Set(['elsewhere']), ids);
    expect(all.size).toBe(21);
    expect(allSelected(all, ids)).toBe(true);
    expect(allSelected(new Set(['c1']), ids)).toBe(false);
    expect(allSelected(new Set(), [])).toBe(false);
  });
});

describe('setMany', () => {
  it('adds or removes a whole section', async () => {
    const { setMany } = await import('./useClipSelection');
    expect([...setMany(new Set(['a']), ['b', 'c'], true)]).toEqual(['a', 'b', 'c']);
    expect([...setMany(new Set(['a', 'b', 'c']), ['b', 'c'], false)]).toEqual(['a']);
  });
});
