'use client';

import { useCallback, useEffect, useRef } from 'react';

/** How long an approval waits before it is sent, so it can be undone. The review queue uses the same 5 seconds. */
export const UNDO_WINDOW_MS = 5000;

type Held = { timer: number; send: (leaving: boolean) => Promise<unknown> | void };

/**
 * Holds an action for a few seconds before sending it, so "Approve & post" can be undone everywhere, as in the
 * review queue. When the page is left (another page, or the tab closes) anything still held is sent at once,
 * with `leaving` true so the caller can ask for a keepalive request and skip updating the screen. If even that
 * request is lost, the clip simply stays waiting for review: it never posts by accident.
 */
export function useUndoWindow(ms: number = UNDO_WINDOW_MS) {
  const held = useRef(new Map<string, Held>());

  const flush = useCallback(() => {
    for (const [key, item] of held.current) {
      window.clearTimeout(item.timer);
      held.current.delete(key);
      void item.send(true);
    }
  }, []);

  useEffect(() => {
    window.addEventListener('pagehide', flush);
    return () => {
      window.removeEventListener('pagehide', flush);
      flush();
    };
  }, [flush]);

  /** Starts holding `send` under `key`. False when that key is already held. */
  const hold = useCallback((key: string, send: Held['send']) => {
    if (held.current.has(key)) return false;
    const timer = window.setTimeout(() => {
      held.current.delete(key);
      void send(false);
    }, ms);
    held.current.set(key, { timer, send });
    return true;
  }, [ms]);

  /** Cancels a held action. False when it was already sent (or never held). */
  const undo = useCallback((key: string) => {
    const item = held.current.get(key);
    if (!item) return false;
    window.clearTimeout(item.timer);
    held.current.delete(key);
    return true;
  }, []);

  return { hold, undo };
}
