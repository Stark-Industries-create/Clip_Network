'use client';

import { useCallback, useEffect, useRef, useState } from 'react';
import { apiRequest } from '@/lib/saas-types';
import { usePolling } from '@/lib/use-polling';
import {
  appendRows, firstTab, isBeingWorkedOn, mergeRows, tabOf, type Listed, type RecordingTab, type TabCounts,
} from '@/lib/recording-progress';
import type { LibraryRecording } from './ProjectCard';

const PAGE = 24;
/** The most the server gives in one answer. */
const MAX = 100;

type Row = Listed<LibraryRecording>;
type Page = { rows: LibraryRecording[]; counts: TabCounts };

/**
 * The rows of one tab of the Recordings page, kept up to date while something moves.
 *
 * `view` carries the tab and creator it was loaded for, so an answer for another tab is never shown under this one.
 * `turn` goes up with every request and every action: an answer that started before the newest of them is dropped.
 */
export function useRecordings({ token, workspaceId, creatorId, tab, onTab }: {
  token: string | null;
  workspaceId: string | undefined;
  creatorId: string;
  /** The tab in the address bar, or null to open the first one that has something. */
  tab: RecordingTab | null;
  onTab: (tab: RecordingTab) => void;
}) {
  const scope = `${workspaceId ?? ''}|${creatorId}`;
  const key = `${scope}|${tab ?? ''}`;
  const [view, setView] = useState<{ key: string; rows: Row[]; failed: boolean } | null>(null);
  const [counted, setCounted] = useState<{ scope: string; counts: TabCounts } | null>(null);
  const [loadingMore, setLoadingMore] = useState(false);
  const turn = useRef(0);
  /** How many rows have been asked for: a refresh asks for the same number, so a long list stays long. */
  const wanted = useRef(PAGE);
  /** Actions and "Show more" on their way: a refresh meanwhile would bring back what they change. */
  const holds = useRef(0);
  const shownKey = useRef<string | null>(null);
  const openTab = useRef(onTab);
  openTab.current = onTab;

  const fetchPage = useCallback(async (state: RecordingTab, offset: number, limit: number): Promise<Page | null> => {
    const query = new URLSearchParams({ state, offset: String(offset), limit: String(limit), ...(creatorId ? { creatorId } : {}) });
    const res = await apiRequest<LibraryRecording[]>(`/api/v1/monitor/videos?${query.toString()}`, { token }).catch(() => null);
    const counts = res?.json.meta?.stateCounts as TabCounts | undefined;
    return res?.ok && Array.isArray(res.json.data) && counts ? { rows: res.json.data, counts } : null;
  }, [token, creatorId]);

  const open = useCallback(async () => {
    const mine = ++turn.current;
    wanted.current = PAGE;
    shownKey.current = null;
    setLoadingMore(false);
    setView(null);
    let target: RecordingTab = tab ?? 'pick';
    let page = await fetchPage(target, 0, PAGE);
    if (mine !== turn.current) return;
    if (page && !tab && firstTab(page.counts) !== target) {
      target = firstTab(page.counts);
      page = await fetchPage(target, 0, PAGE);
      if (mine !== turn.current) return;
    }
    if (!page) { setView({ key, rows: [], failed: true }); return; }
    const loaded = `${scope}|${target}`;
    shownKey.current = loaded;
    setCounted({ scope, counts: page.counts });
    setView({ key: loaded, rows: page.rows, failed: false });
    if (!tab) openTab.current(target);
  }, [fetchPage, key, scope, tab]);

  useEffect(() => {
    // When the tab was just chosen for the person from this very answer, it is on screen already.
    if (token && shownKey.current !== key) void open();
  }, [token, key, open]);
  // An answer after the page was left must not touch the address bar of the next one.
  useEffect(() => () => { turn.current++; shownKey.current = null; }, []);

  const ready = view?.key === key && !view.failed;

  /** Everything shown so far, again. */
  const refresh = useCallback(async () => {
    if (!tab || holds.current > 0 || shownKey.current !== key) return;
    const mine = ++turn.current;
    const offsets = Array.from({ length: Math.ceil(wanted.current / MAX) }, (_, i) => i * MAX);
    const pages = await Promise.all(offsets.map((offset) => fetchPage(tab, offset, Math.min(MAX, wanted.current - offset))));
    if (mine !== turn.current || pages.some((page) => !page)) return;
    const fresh = pages.flatMap((page) => page!.rows);
    setCounted({ scope, counts: pages[0]!.counts });
    setView((now) => (now?.key === key ? { ...now, rows: mergeRows(now.rows, fresh) } : now));
  }, [fetchPage, key, scope, tab]);

  // The tab may change while an action runs: the refresh after it is for what is on screen by then.
  const latestRefresh = useRef(refresh);
  latestRefresh.current = refresh;

  const rows = ready ? view.rows : [];
  const counts = counted?.scope === scope ? counted.counts : null;
  // Rows that went to another tab are still shown, but the server does not count them here any more.
  const listed = rows.filter((row) => !row.moved).length;
  const more = Boolean(ready && tab && counts && counts[tab] > listed);

  /** Loads the next page. False when that failed. */
  const showMore = useCallback(async (): Promise<boolean> => {
    if (!tab || loadingMore || shownKey.current !== key) return true;
    // Drops a refresh on its way: it was asked for the shorter list.
    turn.current++;
    holds.current++;
    setLoadingMore(true);
    const page = await fetchPage(tab, listed, PAGE);
    holds.current--;
    if (shownKey.current !== key) return true;
    setLoadingMore(false);
    if (!page) return false;
    wanted.current = listed + PAGE;
    setCounted({ scope, counts: page.counts });
    setView((now) => (now?.key === key ? { ...now, rows: appendRows(now.rows, page.rows) } : now));
    // Recordings left this tab since the last refresh, so this page began too far down: ask for all of it again.
    if (page.rows.length < Math.min(PAGE, page.counts[tab] - listed)) void latestRefresh.current();
    return true;
  }, [fetchPage, key, listed, loadingMore, scope, tab]);

  /** Shows a change before the server answers; the tab counts follow. Returns what puts it back. */
  const change = useCallback((row: Row, patch: Partial<LibraryRecording>, goneText: string) => {
    turn.current++;
    const next: Row = { ...row, ...patch, moved: undefined, wasLive: row.wasLive || row.detectionStatus === 'LIVE' };
    const from = tabOf(row);
    const to = tabOf(next);
    if (to !== tab) next.moved = goneText;
    const put = (value: Row, less: RecordingTab, plus: RecordingTab) => {
      setView((now) => (now?.key === key ? { ...now, rows: now.rows.map((r) => (r.id === row.id ? value : r)) } : now));
      if (less !== plus) {
        setCounted((now) => (now?.scope === scope
          ? { ...now, counts: { ...now.counts, [less]: Math.max(0, now.counts[less] - 1), [plus]: now.counts[plus] + 1 } } : now));
      }
    };
    put(next, from, to);
    return () => put(row, to, from);
  }, [key, scope, tab]);

  /** Runs an action without a refresh in between, then asks the server how things are now. */
  const during = useCallback(async (action: () => Promise<void>) => {
    holds.current++;
    try {
      await action();
    } finally {
      holds.current--;
      void latestRefresh.current();
    }
  }, []);

  // Fast where the work is shown; slower elsewhere, so the counts and new moments still arrive by themselves.
  const moving = rows.some(isBeingWorkedOn) || (counts?.working ?? 0) > 0;
  usePolling(refresh, tab === 'working' ? 8_000 : 20_000, ready && moving);

  return {
    rows, counts, more, loadingMore, showMore, change, during,
    /** Every tab of every creator is empty. */
    nothing: Boolean(ready && !creatorId && !rows.length && counts && counts.pick + counts.working + counts.done === 0),
    state: ready ? 'ready' as const : view?.key === key && view.failed ? 'error' as const : 'loading' as const,
    retry: open,
  };
}
