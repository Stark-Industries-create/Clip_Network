/**
 * The home page's style pills and the clip style they pick for one run (sent as `style` with a pasted
 * replay, or as the defaults of a newly added channel).
 */

export type StylePills = { wordPop: boolean; facecamSplit: boolean; autoSfx: boolean };

export const DEFAULT_PILLS: StylePills = { wordPop: true, facecamSplit: true, autoSfx: true };

export type RunStyle = {
  editingStyleId?: string;
  captionStyle: 'HIGH_ENERGY' | 'CLEAN_MINIMAL';
  layout: 'SPLIT_FACECAM_BOTTOM' | 'CENTER_CROP_9_16';
  enableSfx: boolean;
};

/** Word-pop captions are the high-energy style; off, captions stay clean and minimal. */
export function runStyleFromPills(pills: StylePills, editingStyleId = ''): RunStyle {
  return {
    ...(editingStyleId ? { editingStyleId } : {}),
    captionStyle: pills.wordPop ? 'HIGH_ENERGY' : 'CLEAN_MINIMAL',
    layout: pills.facecamSplit ? 'SPLIT_FACECAM_BOTTOM' : 'CENTER_CROP_9_16',
    enableSfx: pills.autoSfx,
  };
}

/** The same style as a new channel's defaults (`POST /api/v1/creators`). */
export function creatorDefaultsFromPills(pills: StylePills) {
  const style = runStyleFromPills(pills);
  return { defaultCaptionStyle: style.captionStyle, defaultLayout: style.layout, enableSfx: style.enableSfx };
}

/**
 * One-tap starting points for the kind of video being clipped. Each sets the pills; changing a pill afterwards
 * makes it a custom mix, and no recipe shows as picked.
 */
export const RECIPES = [
  { key: 'gaming', label: 'Gaming stream', hint: 'Facecam on top, gameplay below, word-pop captions and sound effects on the big plays.',
    pills: { wordPop: true, facecamSplit: true, autoSfx: true } },
  { key: 'irl', label: 'IRL or just chatting', hint: 'The streamer fills the frame, with word-pop captions and sound effects.',
    pills: { wordPop: true, facecamSplit: false, autoSfx: true } },
  { key: 'talk', label: 'Podcast or talk', hint: 'The speaker fills the frame, with clean captions and no sound effects.',
    pills: { wordPop: false, facecamSplit: false, autoSfx: false } },
] as const satisfies ReadonlyArray<{ key: string; label: string; hint: string; pills: StylePills }>;

export type RecipeKey = (typeof RECIPES)[number]['key'];

/** The recipe these pills match exactly, or null for a custom mix. */
export function recipeFor(pills: StylePills): RecipeKey | null {
  return RECIPES.find((r) => r.pills.wordPop === pills.wordPop && r.pills.facecamSplit === pills.facecamSplit
    && r.pills.autoSfx === pills.autoSfx)?.key ?? null;
}

/** The pills a run style came from, so a style carried in the address can be shown and changed again. */
export function pillsFromRunStyle(style: RunStyle | null | undefined): StylePills {
  if (!style) return { ...DEFAULT_PILLS };
  return {
    wordPop: style.captionStyle !== 'CLEAN_MINIMAL',
    facecamSplit: style.layout !== 'CENTER_CROP_9_16',
    autoSfx: style.enableSfx !== false,
  };
}

/**
 * The built-in styles by what someone is making, so the picker is a few short groups instead of one list of forty.
 * Ids without their "builtin:" prefix. A style missing here still shows, under "More".
 */
export const STYLE_GROUPS: readonly { label: string; ids: readonly string[] }[] = [
  { label: 'Automatic', ids: ['match'] },
  { label: 'Streams and gaming', ids: ['gaming', 'reaction-stream', 'high-energy', 'viral-pace', 'comedy', 'sports-hype'] },
  { label: 'Podcasts and interviews', ids: ['podcast-premium', 'interview-cut', 'street-interview', 'hot-take', 'studio-talk'] },
  { label: 'Studio', ids: ['studio-signal', 'studio-context', 'studio-red', 'studio-ink', 'studio-pulse', 'studio-air'] },
  { label: 'Teaching and business', ids: ['educational', 'news-explainer', 'money-talk', 'tech-review', 'step-guide', 'number-focus', 'marker-notes'] },
  { label: 'Stories and lifestyle', ids: ['documentary', 'cinematic', 'true-crime', 'food-vlog', 'motivation', 'fitness-coach', 'calm-teacher'] },
  { label: 'Clean captions', ids: ['clean-minimal', 'serif-accent', 'grey-reveal', 'handwritten', 'editorial-italic'] },
  { label: 'Bold captions', ids: ['bold-creator', 'story-headline', 'glow-keywords', 'stacked-statement', 'one-word', 'condensed-caps'] },
];

export function groupStyles<T extends { id: string }>(styles: readonly T[]): { label: string; styles: T[] }[] {
  const byId = new Map(styles.map((s) => [s.id.replace(/^builtin:/, ''), s]));
  const groups = STYLE_GROUPS.map((g) => ({ label: g.label, styles: g.ids.flatMap((id) => byId.get(id) ?? []) }));
  const placed = new Set(groups.flatMap((g) => g.styles));
  return [...groups, { label: 'More', styles: styles.filter((s) => !placed.has(s)) }].filter((g) => g.styles.length > 0);
}
