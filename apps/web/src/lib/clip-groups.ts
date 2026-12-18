/**
 * Sections for the Clips library: by the day a clip was made, by its highlight score, by the recording it was cut
 * from, or by creator. Pure, so it is tested on its own (clip-groups.test.ts).
 */

export type ClipGrouping = 'date' | 'score' | 'source' | 'creator' | 'none';

// Score comes first and is the default: a results list reads best moment first, as other clip tools do.
export const CLIP_GROUPINGS: { value: ClipGrouping; label: string }[] = [
  { value: 'score', label: 'Score' },
  { value: 'date', label: 'Date made' },
  { value: 'source', label: 'Source video' },
  { value: 'creator', label: 'Creator' },
  { value: 'none', label: 'No groups' },
];

export const groupingFromParam = (value: string | null): ClipGrouping =>
  value === 'date' || value === 'source' || value === 'creator' || value === 'none' ? value : 'score';

/** The fields grouping reads; ClipJob has all of them. */
export interface GroupableClip {
  id: string;
  createdAt?: string;
  highlight?: { totalScore: number } | null;
  sourceVideo?: { id: string; title: string; thumbnailUrl: string | null } | null;
  creatorId?: string;
  creator?: { displayName?: string; avatarUrl?: string | null } | null;
}

export interface ClipGroup<T> {
  key: string;
  label: string;
  /** A short second line (the creator of a source video). */
  detail?: string;
  /** The recording's picture, for source groups. */
  thumbnailUrl?: string | null;
  /** The recording's id, so the header can link to all its clips. */
  sourceId?: string;
  clips: T[];
}

const DAY = 24 * 60 * 60 * 1000;

function startOfDay(date: Date): number {
  return new Date(date.getFullYear(), date.getMonth(), date.getDate()).getTime();
}

/** Today, Yesterday, the weekday for the last week, the date for two months, then the month ("November 2026"). */
export function dateBucket(iso: string | undefined, now = new Date()): { key: string; label: string; order: number } {
  if (!iso) return { key: 'unknown', label: 'Date unknown', order: -Infinity };
  const made = new Date(iso);
  if (Number.isNaN(made.getTime())) return { key: 'unknown', label: 'Date unknown', order: -Infinity };
  const days = Math.round((startOfDay(now) - startOfDay(made)) / DAY);
  const order = startOfDay(made);
  if (days <= 0) return { key: 'd0', label: 'Today', order };
  if (days === 1) return { key: 'd1', label: 'Yesterday', order };
  if (days < 7) return { key: `d${days}`, label: made.toLocaleDateString(undefined, { weekday: 'long' }), order };
  // The last two months by day ("Tue, Nov 25"), so a busy month still splits into the days clips were made.
  if (days < 60) {
    const sameYear = made.getFullYear() === now.getFullYear();
    return {
      key: `d${days}`, order,
      label: made.toLocaleDateString(undefined, { weekday: 'short', month: 'short', day: 'numeric', ...(sameYear ? {} : { year: 'numeric' }) }),
    };
  }
  const month = new Date(made.getFullYear(), made.getMonth(), 1);
  return { key: `m${month.getFullYear()}-${month.getMonth()}`, label: month.toLocaleDateString(undefined, { month: 'long', year: 'numeric' }), order: month.getTime() };
}

/**
 * Score bands, strongest first; clips made by hand have no score. The labels are short because the section header
 * already sits under "Group by: Score"; only the words changed, the keys and order are the same.
 */
export function scoreBucket(score: number | null | undefined): { key: string; label: string; order: number } {
  if (score === null || score === undefined) return { key: 'none', label: 'Made by hand', order: -1 };
  if (score >= 80) return { key: 'top', label: '80 and up', order: 3 };
  if (score >= 60) return { key: 'good', label: '60 to 79', order: 2 };
  return { key: 'low', label: 'Under 60', order: 1 };
}

const madeAt = (clip: GroupableClip) => (clip.createdAt ? new Date(clip.createdAt).getTime() || 0 : 0);

/**
 * Splits clips into ordered sections. `none` returns one unlabeled section in the order given (review order).
 * Inside a section: highest score first, then newest.
 */
export function groupClips<T extends GroupableClip>(clips: T[], by: ClipGrouping, now = new Date()): ClipGroup<T>[] {
  if (by === 'none') return clips.length ? [{ key: 'all', label: '', clips }] : [];
  const groups = new Map<string, ClipGroup<T> & { order: number }>();
  for (const clip of clips) {
    let key: string; let label: string; let order: number;
    let extra: Partial<ClipGroup<T>> = {};
    if (by === 'date') ({ key, label, order } = dateBucket(clip.createdAt, now));
    else if (by === 'score') ({ key, label, order } = scoreBucket(clip.highlight?.totalScore));
    else if (by === 'creator') {
      // One section per creator, so a creator's clips can be picked and posted together; newest creator first.
      key = clip.creatorId ? `creator-${clip.creatorId}` : 'no-creator';
      label = clip.creator?.displayName || 'Other clips';
      order = madeAt(clip);
      extra = { thumbnailUrl: clip.creator?.avatarUrl ?? null };
    } else if (clip.sourceVideo) {
      key = clip.sourceVideo.id; label = clip.sourceVideo.title; order = madeAt(clip);
      extra = { thumbnailUrl: clip.sourceVideo.thumbnailUrl, sourceId: clip.sourceVideo.id, detail: clip.creator?.displayName };
    } else {
      key = 'no-source'; label = 'Uploads and other clips'; order = -Infinity;
    }
    const group = groups.get(key);
    if (group) {
      group.clips.push(clip);
      // A source group sorts by its newest clip.
      if ((by === 'source' || by === 'creator') && order > group.order) group.order = order;
    } else {
      groups.set(key, { key, label, order, clips: [clip], ...extra });
    }
  }
  const sorted = [...groups.values()].sort((a, b) => b.order - a.order);
  for (const group of sorted) {
    // Strongest moment first in every section, as a results list should read; ties (and hand-made clips) newest first.
    group.clips.sort((a, b) => (b.highlight?.totalScore ?? -1) - (a.highlight?.totalScore ?? -1) || madeAt(b) - madeAt(a));
  }
  return sorted.map(({ order: _order, ...group }) => group);
}
