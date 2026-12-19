/** Days as rows, Monday first, and the day of week (0 = Sunday) each row stands for. */
export const HEATMAP_DAYS: { label: string; day: number }[] = [
  { label: 'Mon', day: 1 }, { label: 'Tue', day: 2 }, { label: 'Wed', day: 3 }, { label: 'Thu', day: 4 },
  { label: 'Fri', day: 5 }, { label: 'Sat', day: 6 }, { label: 'Sun', day: 0 },
];

/** Three-hour blocks as columns, labelled by their start hour. */
export const HEATMAP_BLOCKS = [0, 3, 6, 9, 12, 15, 18, 21];

export interface HeatCell { posts: number; avgViews: number }

/**
 * Average views per post for each weekday and three-hour block, in the viewer's own time zone (or the one given).
 * Cells with no posts have posts 0 and avgViews 0. `max` is the highest average, for shading.
 */
export function postingHeatmap(
  times: readonly { publishedAt: string; views: number }[],
  timeZone?: string,
): { rows: HeatCell[][]; max: number; posts: number } {
  const totals = HEATMAP_DAYS.map(() => HEATMAP_BLOCKS.map(() => ({ posts: 0, views: 0 })));
  const parts = new Intl.DateTimeFormat('en-US', { weekday: 'short', hour: 'numeric', hourCycle: 'h23', timeZone });
  const dayIndex: Record<string, number> = { Sun: 0, Mon: 1, Tue: 2, Wed: 3, Thu: 4, Fri: 5, Sat: 6 };
  let posts = 0;
  for (const time of times) {
    const date = new Date(time.publishedAt);
    if (Number.isNaN(date.getTime())) continue;
    const bits = Object.fromEntries(parts.formatToParts(date).map((p) => [p.type, p.value]));
    const row = HEATMAP_DAYS.findIndex((d) => d.day === dayIndex[bits.weekday ?? '']);
    const col = Math.min(7, Math.floor(Number(bits.hour) / 3));
    if (row < 0 || Number.isNaN(col)) continue;
    totals[row]![col]!.posts += 1;
    totals[row]![col]!.views += Math.max(0, time.views);
    posts += 1;
  }
  const rows = totals.map((r) => r.map((c) => ({ posts: c.posts, avgViews: c.posts ? Math.round(c.views / c.posts) : 0 })));
  const max = Math.max(0, ...rows.flat().map((c) => c.avgViews));
  return { rows, max, posts };
}

/** "12 AM", "3 PM": a block's start hour for column labels. */
export function blockLabel(hour: number) {
  const h = hour % 12 === 0 ? 12 : hour % 12;
  return `${h} ${hour < 12 ? 'AM' : 'PM'}`;
}
