/** The date presets at the top of Analytics. `days` 0 is everything. */
export const RANGES = [
  { id: '7', label: '7 days', days: 7 }, { id: '28', label: '28 days', days: 28 },
  { id: '90', label: '90 days', days: 90 }, { id: 'all', label: 'All time', days: 0 },
] as const;
export type RangeId = (typeof RANGES)[number]['id'];

export const METRICS = ['views', 'likes', 'comments', 'shares'] as const;
export type Metric = (typeof METRICS)[number];
export type DayPoint = { label: string; posts: number } & Partial<Record<Metric, number>>;

const DAY = 86_400_000;
const iso = (time: number) => new Date(time).toISOString().slice(0, 10);

/** The first and last day (UTC, as the server counts them) of a preset ending today. */
export function rangeDates(id: RangeId, now = Date.now()): { from: string; to: string } {
  const days = RANGES.find((range) => range.id === id)?.days ?? 0;
  return days ? { from: iso(now - (days - 1) * DAY), to: iso(now) } : { from: '', to: '' };
}

/** The preset whose dates these are, or null for dates picked by hand. */
export function rangeOf(from: string, to: string, now = Date.now()): RangeId | null {
  return RANGES.find((range) => { const dates = rangeDates(range.id, now); return dates.from === from && dates.to === to; })?.id ?? null;
}

/**
 * One bar per day from the first day to the last, with days nothing went out at zero, so gaps in posting show. Long
 * ranges are added up by week (starting on the range's first day) to keep the bars readable.
 */
export function chartBars(days: readonly DayPoint[], metric: Metric, from: string, to: string) {
  const start = Date.parse(from || days[0]?.label || '');
  const end = Date.parse(to || days.at(-1)?.label || '');
  if (!Number.isFinite(start) || !Number.isFinite(end) || end < start) return { byWeek: false, bars: [] };
  const byWeek = (end - start) / DAY > 92;
  const step = byWeek ? 7 * DAY : DAY;
  const bars = Array.from({ length: Math.floor((end - start) / step) + 1 }, (_, i) => ({ day: iso(start + i * step), value: 0, posts: 0 }));
  for (const day of days) {
    const bar = bars[Math.floor((Date.parse(day.label) - start) / step)];
    if (bar) { bar.value += day[metric] ?? 0; bar.posts += day.posts; }
  }
  return { byWeek, bars };
}

/** A post's views some hours after posting, against the account's usual at that age (the server's recent-posts.ts). */
export interface Usual { hours: number; views: number; usualViews: number; changePct: number; comparedWith: number }

/** "2.4x your usual first day". Within a tenth of the usual is called usual: smaller gaps are noise. */
export function usualText({ hours, views, usualViews, changePct }: Usual) {
  const span = hours <= 24 ? 'first day' : hours <= 72 ? 'first 3 days' : 'first week';
  if (Math.abs(changePct) < 10) return `About your usual ${span}`;
  if (changePct >= 100) return `${(views / usualViews).toFixed(1).replace(/\.0$/, '')}x your usual ${span}`;
  return `${Math.abs(changePct)}% ${changePct > 0 ? 'above' : 'below'} your usual ${span}`;
}
