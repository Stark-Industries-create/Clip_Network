'use client';

import { useEffect, useRef, useState } from 'react';

/**
 * Brings the Clips library back where it was after opening a clip and pressing Back: the same number of pages
 * shown, then the same scroll position. Kept per address in sessionStorage (`cn_clips_<path and query>`), so each
 * filter and search has its own place and nothing outlives the tab.
 *
 * The page count is restored first and the scroll a frame later, once those tiles exist; the tiles are a fixed
 * 9:16 shape, so the position lands on the same clip.
 */

export interface SavedPlace { limit: number; y: number }

export const scrollKey = (pathAndQuery: string) => `cn_clips_${pathAndQuery}`;

export function readPlace(key: string): SavedPlace | null {
  try {
    const raw = window.sessionStorage.getItem(key);
    if (!raw) return null;
    const value = JSON.parse(raw) as Partial<SavedPlace>;
    return typeof value.limit === 'number' && typeof value.y === 'number' ? { limit: value.limit, y: value.y } : null;
  } catch {
    return null;
  }
}

function writePlace(key: string, place: SavedPlace) {
  try { window.sessionStorage.setItem(key, JSON.stringify(place)); } catch { /* storage blocked: Back starts at the top */ }
}

/**
 * `ready` is true once the clips are on screen. `limit` is how many are rendered and `setLimit` changes it.
 * Returns true while a restore is running, so the page does not reset its paging under it.
 */
export function useScrollRestore({ key, ready, limit, setLimit }: {
  key: string; ready: boolean; limit: number; setLimit: (n: number) => void;
}) {
  const limitRef = useRef(limit);
  limitRef.current = limit;
  const [target, setTarget] = useState<number | null>(null);
  const restored = useRef(false);

  // Once, when the clips first arrive: put the page count back, then scroll after it renders (below).
  useEffect(() => {
    if (!ready || restored.current) return;
    restored.current = true;
    const place = readPlace(key);
    if (!place) return;
    if (place.limit > limitRef.current) setLimit(place.limit);
    setTarget(place.y);
  }, [ready, key, setLimit]);

  useEffect(() => {
    if (target === null) return;
    let second = 0;
    const first = window.requestAnimationFrame(() => {
      second = window.requestAnimationFrame(() => {
        window.scrollTo({ top: target, behavior: 'instant' as ScrollBehavior });
        setTarget(null);
      });
    });
    return () => { window.cancelAnimationFrame(first); window.cancelAnimationFrame(second); };
  }, [target, limit]);

  // Saved while scrolling (at most every 150 ms) rather than on leaving: by the time the page unmounts, the next
  // page may already have moved the scroll to the top.
  useEffect(() => {
    if (!ready) return;
    let timer = 0;
    const save = () => { timer = 0; writePlace(key, { limit: limitRef.current, y: window.scrollY }); };
    const onScroll = () => { if (!timer) timer = window.setTimeout(save, 150); };
    // A click (most often on a clip's title, about to leave the page) saves at once, so a scroll in the last
    // 150 ms before it is not lost.
    const onClick = () => { if (timer) window.clearTimeout(timer); save(); };
    window.addEventListener('scroll', onScroll, { passive: true });
    window.addEventListener('pagehide', save);
    document.addEventListener('click', onClick, true);
    return () => {
      if (timer) window.clearTimeout(timer);
      window.removeEventListener('scroll', onScroll);
      window.removeEventListener('pagehide', save);
      document.removeEventListener('click', onClick, true);
    };
  }, [ready, key]);

  // A new page count is saved too, so "Show 48 more" then Back keeps the extra clips.
  useEffect(() => {
    if (!ready || target !== null) return;
    writePlace(key, { limit, y: window.scrollY });
  }, [ready, key, limit, target]);

  return target !== null;
}
