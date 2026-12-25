/** "2 h 5 min", "45 min", or "19 s" for a video under a minute (which would otherwise read "0 min"). */
export function length(sec: number) {
  if (sec < 60) return `${Math.max(1, Math.round(sec))} s`;
  // Rounded first, so 59 min 40 s is "1 h" and never "60 min".
  const minutes = Math.round(sec / 60);
  const h = Math.floor(minutes / 60);
  const m = minutes % 60;
  return h ? (m ? `${h} h ${m} min` : `${h} h`) : `${m} min`;
}

/** 1:05:00, 12:30. */
export function clock(sec: number) {
  const s = Math.max(0, Math.round(sec));
  const h = Math.floor(s / 3600);
  const m = Math.floor((s % 3600) / 60);
  const r = s % 60;
  return h ? `${h}:${String(m).padStart(2, '0')}:${String(r).padStart(2, '0')}` : `${m}:${String(r).padStart(2, '0')}`;
}

/** Reads a typed time: "1:05:00", "12:30" or plain minutes ("90"). Null when it is none of these. */
export function parseClock(text: string): number | null {
  const parts = text.trim().split(':');
  if (parts.length > 3 || parts.some((part) => !/^\d{1,3}$/.test(part))) return null;
  const numbers = parts.map(Number);
  if (numbers.length === 1) return numbers[0]! * 60;
  if (numbers.slice(1).some((n) => n > 59)) return null;
  return numbers.reduce((total, n) => total * 60 + n, 0);
}

export interface Part { startSec: number; endSec: number }

/**
 * Moves one end of a part. It stays inside the video and never gets shorter than `min` (the handle stops) or longer
 * than `max` (the other end follows along, so a plan's longest part can be dragged across the video).
 */
export function movePart(part: Part, edge: keyof Part, to: number, { duration, min, max }: { duration: number; min: number; max: number }): Part {
  const shortest = Math.min(min, duration);
  const longest = Math.max(shortest, max);
  if (edge === 'startSec') {
    const startSec = Math.max(0, Math.min(to, part.endSec - shortest));
    return { startSec, endSec: Math.min(part.endSec, startSec + longest) };
  }
  const endSec = Math.min(duration, Math.max(to, part.startSec + shortest));
  return { startSec: Math.max(part.startSec, endSec - longest), endSec };
}
