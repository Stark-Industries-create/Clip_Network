/**
 * Chart colours, from the theme tokens so charts follow light and dark mode.
 * The series order is lime first (the brand colour; --accent is lime in both themes, while --primary
 * is near-black in the light theme), then a quiet grey, then the status greens and ambers.
 * Give the most important series the first colour.
 */
export const CHART_SERIES = [
  'hsl(var(--accent))',
  'hsl(var(--muted-foreground))',
  'hsl(var(--success))',
  'hsl(var(--warning))',
] as const;

/** The colour for the nth series (wraps round when there are more series than colours). */
export const seriesColor = (index: number) => CHART_SERIES[index % CHART_SERIES.length]!;

/** Grid lines, axis labels and the hover box, shared by every chart. */
export const CHART_GRID = 'hsl(var(--border))';
export const CHART_AXIS_TICK = { fontSize: 12, fill: 'hsl(var(--muted-foreground))' };
export const CHART_TOOLTIP = {
  contentStyle: {
    backgroundColor: 'hsl(var(--card))',
    borderColor: 'hsl(var(--border))',
    borderRadius: '0.5rem',
    color: 'hsl(var(--card-foreground))',
    fontSize: '12px',
  },
  labelStyle: { color: 'hsl(var(--muted-foreground))' },
};
/** The hover highlight: a band behind bar charts, a line across area and line charts. */
export const CHART_BAR_CURSOR = { fill: 'hsl(var(--muted) / 0.5)' };
export const CHART_LINE_CURSOR = { stroke: 'hsl(var(--muted-foreground))', strokeDasharray: '3 3' };

/** Short axis numbers so the axis stays narrow on a phone: 1200 → 1.2K. */
export const compactNumber = (value: number) =>
  new Intl.NumberFormat(undefined, { notation: 'compact', maximumFractionDigits: 1 }).format(value);
