'use client';

import { useCallback, useEffect, useRef, useState } from 'react';
import type { ClipListItem } from '@/lib/saas-types';
import { pendingReducer, type FlushReason, type PendingEvent, type PendingSlot, type ReviewDecision, type SendRequest } from '@/lib/review-queue';

/**
 * The review queue's single undo slot (docs/REVIEW_QUEUE_PLAN.md 6.3). A decision waits `undoMs` before it is
 * sent, so Z can take it back with nothing sent. The rules live in `pendingReducer`; this hook adds the timer and
 * the moments a waiting decision must go out at once: a newer decision, the tab being hidden or closed, a move to
 * another page, and the page going away.
 *
 * The waiting decision is kept in memory only. If the tab crashes inside the window, nothing was sent and the
 * clip simply stays waiting, which is the safe outcome.
 */
export function usePendingDecision({ undoMs, send, onRestore }: {
  /** 0 turns undo off: each decision is sent at once, as before undo existed. */
  undoMs: number;
  /** Sends one decision. Called with `keepalive` when the page may be on its way out. */
  send: (request: SendRequest) => void;
  /** Undo: put the clip back where it was. */
  onRestore: (restore: { clip: ClipListItem; index: number; id: string }) => void;
}) {
  const slotRef = useRef<PendingSlot | null>(null);
  const [pending, setPending] = useState<PendingSlot | null>(null);
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);
  // The latest callbacks, so the timer and the page listeners (bound once) never call an old closure.
  const sendRef = useRef(send);
  const restoreRef = useRef(onRestore);
  sendRef.current = send;
  restoreRef.current = onRestore;

  const run = useCallback((event: PendingEvent) => {
    const step = pendingReducer(slotRef.current, event);
    if (timer.current) { clearTimeout(timer.current); timer.current = null; }
    slotRef.current = step.slot;
    setPending(step.slot);
    if (step.slot) {
      const wait = Math.max(0, step.slot.sendAt - Date.now());
      timer.current = setTimeout(() => { timer.current = null; run({ type: 'timer' }); }, wait);
    }
    for (const request of step.send) sendRef.current(request);
    if (step.restore) restoreRef.current(step.restore);
    return step;
  }, []);

  /** Holds a decision for the undo window, sending any older one at once. */
  const decide = useCallback((input: { id: string; decision: ReviewDecision; clip: ClipListItem; index: number }) => {
    run({ type: 'decide', ...input, now: Date.now(), undoMs });
  }, [run, undoMs]);

  /** Takes back the waiting decision. False when there was nothing to undo. */
  const undo = useCallback(() => run({ type: 'undo' }).restore !== null, [run]);

  /** Sends the waiting decision now (before navigating, before a group decision). */
  const flush = useCallback((reason: FlushReason) => { if (slotRef.current) run({ type: 'flush', reason }); }, [run]);

  useEffect(() => {
    // pagehide covers closing the tab and leaving the site; a hidden tab may be discarded by the browser later.
    const onHide = () => flush('pagehide');
    const onVisibility = () => { if (document.visibilityState === 'hidden') flush('hidden'); };
    window.addEventListener('pagehide', onHide);
    document.addEventListener('visibilitychange', onVisibility);
    return () => {
      window.removeEventListener('pagehide', onHide);
      document.removeEventListener('visibilitychange', onVisibility);
      // Leaving the page inside the app (a link, the sidebar) unmounts it: the decision still goes out.
      flush('unmount');
      if (timer.current) { clearTimeout(timer.current); timer.current = null; }
    };
  }, [flush]);

  return { pending, pendingRef: slotRef, decide, undo, flush };
}
