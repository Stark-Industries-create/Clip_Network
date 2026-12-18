'use client';

import { useCallback, useMemo, useRef, useState } from 'react';

/**
 * Which clips are picked for the Clips library's selection bar. Selection is a set of clip ids plus the order the
 * filtered list is in, never the page: a Shift range or "Select all that match" also covers clips that are not
 * rendered yet (paging shows 48 at a time).
 *
 * The rules are plain functions so useClipSelection.test.ts checks them without React.
 */

/** The set with one id added or taken away. */
export function toggleId(selected: ReadonlySet<string>, id: string): Set<string> {
  const next = new Set(selected);
  if (next.has(id)) next.delete(id); else next.add(id);
  return next;
}

/**
 * Selects every id between the last toggled clip (the anchor) and this one, by their place in the filtered order,
 * whatever is on screen. With no anchor (or one no longer in the list) it selects just this clip. A range always
 * adds; it never takes clips away, as in a file manager.
 */
export function selectRange(selected: ReadonlySet<string>, orderedIds: readonly string[], anchorId: string | null, id: string): Set<string> {
  const next = new Set(selected);
  const to = orderedIds.indexOf(id);
  const from = anchorId ? orderedIds.indexOf(anchorId) : -1;
  if (to === -1) return next;
  if (from === -1) { next.add(id); return next; }
  const [lo, hi] = from <= to ? [from, to] : [to, from];
  for (let i = lo; i <= hi; i += 1) next.add(orderedIds[i]!);
  return next;
}

/** Adds every id that matches the current filters. */
export function selectAll(selected: ReadonlySet<string>, orderedIds: readonly string[]): Set<string> {
  const next = new Set(selected);
  for (const id of orderedIds) next.add(id);
  return next;
}

/** Adds every id given, or takes every one away (a section's "Select all" in the library). */
export function setMany(selected: ReadonlySet<string>, ids: readonly string[], on: boolean): Set<string> {
  const next = new Set(selected);
  for (const id of ids) { if (on) next.add(id); else next.delete(id); }
  return next;
}

/** True when every id in the filtered list is picked (and there is at least one). */
export function allSelected(selected: ReadonlySet<string>, orderedIds: readonly string[]): boolean {
  return orderedIds.length > 0 && orderedIds.every((id) => selected.has(id));
}

export function useClipSelection(orderedIds: readonly string[]) {
  const [selected, setSelected] = useState<ReadonlySet<string>>(() => new Set());
  const anchor = useRef<string | null>(null);
  // The order as last rendered, so the callbacks stay the same objects (the tiles are memoised).
  const order = useRef(orderedIds);
  order.current = orderedIds;

  const toggle = useCallback((id: string) => {
    anchor.current = id;
    setSelected((current) => toggleId(current, id));
  }, []);
  const range = useCallback((id: string) => {
    const from = anchor.current;
    anchor.current = id;
    setSelected((current) => selectRange(current, order.current, from, id));
  }, []);
  const selectAllMatching = useCallback(() => setSelected((current) => selectAll(current, order.current)), []);
  const setGroup = useCallback((ids: readonly string[], on: boolean) => setSelected((current) => setMany(current, ids, on)), []);
  const clear = useCallback(() => { anchor.current = null; setSelected(new Set()); }, []);
  /** Drops ids that are gone from the list (archived out of view, for example). */
  const keepOnly = useCallback((ids: ReadonlySet<string>) => {
    setSelected((current) => {
      let changed = false;
      const next = new Set<string>();
      for (const id of current) { if (ids.has(id)) next.add(id); else changed = true; }
      return changed ? next : current;
    });
  }, []);

  const everyMatching = useMemo(() => allSelected(selected, orderedIds), [selected, orderedIds]);
  return { selected, toggle, range, selectAllMatching, setGroup, clear, keepOnly, everyMatching };
}
