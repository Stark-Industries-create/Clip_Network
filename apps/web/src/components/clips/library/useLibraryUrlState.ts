'use client';

import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { usePathname, useRouter, useSearchParams } from 'next/navigation';
import { statusFromParam, type StatusParam } from '../../../lib/clip-stages';
import { groupingFromParam, type ClipGrouping } from '../../../lib/clip-groups';

/**
 * The Clips library's filters live in the address, so a link, a reload or Back shows the same clips:
 * `status`, `q` (the search, written 250 ms after typing stops), `sort`, `view`, `group` and `recording`.
 * Defaults are never written, so the plain /clips link and every old link stay as they are, and unknown values fall
 * back to the default instead of showing nothing.
 *
 * The lib imports are relative so useLibraryUrlState.test.ts can run the pure helpers without the `@/` alias.
 */

export type LibraryView = 'grid' | 'list' | 'history';
/** `score` is best score first (the default); `recent` is newest first. */
export type LibrarySort = 'score' | 'recent';

export interface LibraryParams {
  status: StatusParam;
  q: string;
  sort: LibrarySort;
  view: LibraryView;
  group: ClipGrouping;
  recording: string | null;
}

export const LIBRARY_DEFAULTS: LibraryParams = { status: 'all', q: '', sort: 'score', view: 'grid', group: 'score', recording: null };

export const viewFromParam = (value: string | null | undefined): LibraryView => (value === 'list' || value === 'history' ? value : 'grid');
export const sortFromParam = (value: string | null | undefined): LibrarySort => (value === 'recent' ? 'recent' : 'score');

/** The filters an address asks for, with anything unknown read as the default. */
export function readLibraryParams(params: Pick<URLSearchParams, 'get'>): LibraryParams {
  return {
    status: statusFromParam(params.get('status')),
    q: params.get('q') ?? '',
    sort: sortFromParam(params.get('sort')),
    view: viewFromParam(params.get('view')),
    group: groupingFromParam(params.get('group')),
    recording: params.get('recording') || null,
  };
}

/**
 * The query string after a change. Keys at their default are removed rather than written; any other parameter in
 * the address (such as `layout`) is kept as it is.
 */
export function writeLibraryParams(current: string, patch: Partial<LibraryParams>): string {
  const params = new URLSearchParams(current);
  for (const [key, value] of Object.entries(patch) as [keyof LibraryParams, LibraryParams[keyof LibraryParams]][]) {
    const text = typeof value === 'string' ? (key === 'q' ? value.trim() : value) : '';
    if (!text || value === LIBRARY_DEFAULTS[key]) params.delete(key);
    else params.set(key, text);
  }
  return params.toString();
}

/** How many filters differ from the defaults (the mobile Filters button shows it). Recording and view do not count. */
export function activeFilterCount(state: Pick<LibraryParams, 'status' | 'q' | 'sort' | 'group'>): number {
  return [state.status !== 'all', state.q.trim() !== '', state.sort !== 'score', state.group !== 'score'].filter(Boolean).length;
}

export const SEARCH_DEBOUNCE_MS = 250;

export function useLibraryUrlState() {
  const searchParams = useSearchParams();
  const router = useRouter();
  const pathname = usePathname();
  const state = useMemo(() => readLibraryParams(searchParams), [searchParams]);

  // The box shows what is typed at once; the address follows 250 ms after typing stops, so typing never waits on
  // the router and Back does not step through every letter.
  const [qInput, setQInput] = useState(state.q);
  const written = useRef(state.q);
  useEffect(() => {
    // The address changed from outside the box (Back, Forward, Clear filters): show that search.
    if (state.q !== written.current) {
      written.current = state.q;
      setQInput(state.q);
    }
  }, [state.q]);

  const update = useCallback((patch: Partial<LibraryParams>) => {
    // Read the live address, not the rendered one, so two quick changes do not undo each other.
    const query = writeLibraryParams(window.location.search, patch);
    if ('q' in patch) written.current = (patch.q ?? '').trim();
    router.replace(query ? `${pathname}?${query}` : pathname, { scroll: false });
  }, [router, pathname]);

  useEffect(() => {
    if (qInput.trim() === state.q.trim()) return;
    const timer = window.setTimeout(() => update({ q: qInput }), SEARCH_DEBOUNCE_MS);
    return () => window.clearTimeout(timer);
  }, [qInput, state.q, update]);

  const clear = useCallback(() => {
    setQInput('');
    update({ status: 'all', q: '', sort: 'score', group: 'score' });
  }, [update]);

  return { ...state, qInput, setQInput, update, clear };
}
