import { type ClipListItem } from '@/lib/saas-types';

export type ClipSort = 'score' | 'timeline';

/** The words of a search, lower-cased, without empty pieces. */
export function searchWords(query: string) {
  return query.toLowerCase().split(/\s+/).map((word) => word.trim()).filter(Boolean);
}

/** Everything a search looks through for one clip: its title, what is said and why it was picked. */
function searchableText(clip: ClipListItem) {
  const reasons = Object.values(clip.highlight?.reasons ?? {});
  return [clip.title, clip.transcript, clip.highlight?.reason, clip.highlight?.category, ...reasons]
    .filter(Boolean).join(' ').toLowerCase();
}

/** Clips that mention every word of the search somewhere (any order, any case). An empty search keeps all. */
export function findMoments(clips: ClipListItem[], query: string) {
  const words = searchWords(query);
  if (!words.length) return clips;
  return clips.filter((clip) => {
    const text = searchableText(clip);
    return words.every((word) => text.includes(word));
  });
}

/** Strongest first (clips without a score last), or in the order they happen in the recording. */
export function sortClips(clips: ClipListItem[], sort: ClipSort) {
  const score = (clip: ClipListItem) => clip.highlight?.totalScore ?? -1;
  const start = (clip: ClipListItem) => (Number.isFinite(clip.startSec) ? clip.startSec! : Number.POSITIVE_INFINITY);
  return [...clips].sort((a, b) => (sort === 'score'
    ? score(b) - score(a) || start(a) - start(b)
    : start(a) - start(b) || score(b) - score(a)));
}

/**
 * Each scored clip's place among all the recording's clips, strongest first (1 is the best). The place stays
 * the same while the list is searched or put in timeline order, so "#3" always means the same clip.
 */
export function rankByScore(clips: ClipListItem[]) {
  const ranks = new Map<string, number>();
  sortClips(clips.filter((clip) => clip.highlight), 'score').forEach((clip, index) => ranks.set(clip.id, index + 1));
  return ranks;
}

/** A recording position as 04:46, or 1:02:05 past an hour. */
export function stamp(sec: number) {
  const whole = Math.max(0, Math.round(sec));
  const h = Math.floor(whole / 3600);
  const m = Math.floor((whole % 3600) / 60);
  const s = whole % 60;
  const pad = (n: number) => String(n).padStart(2, '0');
  return h ? `${h}:${pad(m)}:${pad(s)}` : `${pad(m)}:${pad(s)}`;
}
