'use client';

import { useCallback, useEffect, useRef } from 'react';
import type { SessionDecision } from '@/lib/review-queue';

/**
 * What the review queue keeps so a sitting survives a trip to the editor and back (docs/REVIEW_QUEUE_PLAN.md
 * 6.9 and 6.10). The decision waiting in the undo window is never written here: if the tab dies, that decision
 * was never sent and the clip stays waiting, so storing it would only bring back something that did not happen.
 */

export const SESSION_TTL_MS = 30 * 60_000;
const WRITE_THROTTLE_MS = 500;
const STATS_SITTINGS = 50;
const STATS_GAPS = 200;
const STATS_IDLE_MS = 30 * 60_000;

export interface ReviewSessionSnapshot {
  v: 1;
  savedAt: number;
  /** Sent decisions of this sitting, oldest first. */
  decisions: SessionDecision[];
  sessionStart: number | null;
  currentId: string | null;
  batchIndex: number;
  /** The clips of the current batch, so the ruler and the count come back exactly as they were. */
  batchIds: string[];
  shown: number;
  layout: 'stage' | 'list';
}

const sessionKey = (workspaceId: string) => `cn_review_session_${workspaceId}`;
const statsKey = (workspaceId: string) => `cn_review_stats_${workspaceId}`;

/** The kept sitting for this workspace, when it is recent enough to still be the same sitting. */
export function readReviewSession(workspaceId: string, now = Date.now()): ReviewSessionSnapshot | null {
  try {
    const raw = window.sessionStorage.getItem(sessionKey(workspaceId));
    if (!raw) return null;
    const data = JSON.parse(raw) as Partial<ReviewSessionSnapshot>;
    if (data.v !== 1 || typeof data.savedAt !== 'number' || now - data.savedAt > SESSION_TTL_MS) return null;
    return {
      v: 1,
      savedAt: data.savedAt,
      decisions: Array.isArray(data.decisions) ? data.decisions.filter((d) => d && typeof d.id === 'string' && (d.decision === 'APPROVED' || d.decision === 'REJECTED')) : [],
      sessionStart: typeof data.sessionStart === 'number' ? data.sessionStart : null,
      currentId: typeof data.currentId === 'string' ? data.currentId : null,
      batchIndex: typeof data.batchIndex === 'number' ? data.batchIndex : 0,
      batchIds: Array.isArray(data.batchIds) ? data.batchIds.filter((id): id is string => typeof id === 'string') : [],
      shown: typeof data.shown === 'number' ? data.shown : 0,
      layout: data.layout === 'list' ? 'list' : 'stage',
    };
  } catch {
    // Storage blocked or a damaged value: start a fresh sitting.
    return null;
  }
}

/**
 * Writes the sitting at most every 500 ms while it changes, and once more when the page goes away, so a decision
 * made just before pressing Edit is not lost.
 */
export function useReviewSession(
  workspaceId: string | null,
  snapshot: Omit<ReviewSessionSnapshot, 'v' | 'savedAt'> | null,
  /**
   * The id of the decision still in its undo window, read at the moment of writing. It is read late on purpose:
   * pressing Edit sends the decision and leaves the page in the same tick, before a re-render, and that decision
   * was sent, so it must be kept for the ruler when the reviewer comes back.
   */
  pendingId?: () => string | null,
) {
  const latest = useRef(snapshot);
  latest.current = snapshot;
  const pendingRef = useRef(pendingId);
  pendingRef.current = pendingId;
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);

  const write = useCallback(() => {
    if (timer.current) { clearTimeout(timer.current); timer.current = null; }
    const value = latest.current;
    if (!workspaceId || !value) return;
    try {
      const waiting = pendingRef.current?.() ?? null;
      const decisions = waiting ? value.decisions.filter((d) => d.id !== waiting) : value.decisions;
      const data: ReviewSessionSnapshot = { v: 1, savedAt: Date.now(), ...value, decisions };
      window.sessionStorage.setItem(sessionKey(workspaceId), JSON.stringify(data));
    } catch { /* storage full or blocked: the sitting just is not restored */ }
  }, [workspaceId]);

  const serialized = snapshot ? JSON.stringify(snapshot) : null;
  useEffect(() => {
    if (!serialized || timer.current) return;
    timer.current = setTimeout(write, WRITE_THROTTLE_MS);
  }, [serialized, write]);

  useEffect(() => {
    window.addEventListener('pagehide', write);
    return () => { window.removeEventListener('pagehide', write); write(); };
  }, [write]);
}

interface Sitting {
  layout: 'stage' | 'list';
  startedAt: number;
  decisions: number;
  undos: number;
  gapsMs: number[];
  errors: number;
}

/**
 * Local numbers for judging the stage against the old list (docs/REVIEW_QUEUE_PLAN.md G5): decisions, undos, the
 * gaps between decisions and errors per sitting, the last 50 sittings in localStorage. Read in DevTools; nothing is
 * shown or sent. A sitting ends when the page is hidden for good or after 30 minutes without a decision.
 */
export function useReviewStats(workspaceId: string | null, layout: 'stage' | 'list') {
  const sitting = useRef<Sitting | null>(null);
  const lastAt = useRef<number | null>(null);

  const close = useCallback(() => {
    const s = sitting.current;
    sitting.current = null;
    lastAt.current = null;
    if (!s || !workspaceId || (s.decisions === 0 && s.undos === 0 && s.errors === 0)) return;
    try {
      const raw = window.localStorage.getItem(statsKey(workspaceId));
      const ring = raw ? (JSON.parse(raw) as Sitting[]) : [];
      const next = [...(Array.isArray(ring) ? ring : []), s].slice(-STATS_SITTINGS);
      window.localStorage.setItem(statsKey(workspaceId), JSON.stringify(next));
    } catch { /* storage blocked: these numbers are only a measurement */ }
  }, [workspaceId]);

  const open = useCallback(() => {
    const now = Date.now();
    if (sitting.current && lastAt.current !== null && now - lastAt.current > STATS_IDLE_MS) close();
    sitting.current ??= { layout, startedAt: now, decisions: 0, undos: 0, gapsMs: [], errors: 0 };
    return sitting.current;
  }, [close, layout]);

  /** A decision was made; returns every gap so far in this sitting, for the pace estimate. */
  const noteDecision = useCallback(() => {
    const s = open();
    const now = Date.now();
    if (lastAt.current !== null) s.gapsMs = [...s.gapsMs, now - lastAt.current].slice(-STATS_GAPS);
    s.decisions += 1;
    lastAt.current = now;
    return s.gapsMs;
  }, [open]);
  const noteUndo = useCallback(() => { open().undos += 1; }, [open]);
  const noteError = useCallback(() => { open().errors += 1; }, [open]);

  useEffect(() => {
    window.addEventListener('pagehide', close);
    return () => { window.removeEventListener('pagehide', close); close(); };
  }, [close]);

  return { noteDecision, noteUndo, noteError };
}
