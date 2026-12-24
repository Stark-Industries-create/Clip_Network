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
  { label: 'Behind the speaker', ids: ['neon-room', 'colour-pop', 'cut-out-poster'] },
  { label: 'Framed and full screen', ids: ['night-frame', 'paper-frame', 'colour-block', 'card-cuts', 'lights-down', 'one-word'] },
  { label: 'Streams and gaming', ids: ['gaming', 'reaction-stream', 'high-energy', 'viral-pace', 'comedy', 'sports-hype'] },
  { label: 'Podcasts and interviews', ids: ['podcast-premium', 'interview-cut', 'street-interview', 'hot-take', 'studio-talk'] },
  { label: 'Studio', ids: ['studio-signal', 'studio-context', 'studio-red', 'studio-ink', 'studio-pulse', 'studio-air'] },
  { label: 'Teaching and business', ids: ['educational', 'news-explainer', 'money-talk', 'tech-review', 'step-guide', 'number-focus', 'marker-notes'] },
  { label: 'Stories and lifestyle', ids: ['documentary', 'cinematic', 'true-crime', 'food-vlog', 'motivation', 'fitness-coach', 'calm-teacher'] },
  { label: 'Clean captions', ids: ['clean-minimal', 'soft-pill', 'film-subtitles', 'serif-accent', 'grey-reveal', 'handwritten', 'editorial-italic'] },
  { label: 'Bold captions', ids: ['bold-creator', 'note-and-shout', 'pastel-pop', 'story-headline', 'glow-keywords', 'stacked-statement', 'condensed-caps'] },
];

const STREAM_STYLES: ReadonlySet<string> = new Set(STYLE_GROUPS.find((group) => group.label === 'Streams and gaming')!.ids);

/**
 * The pills a style starts from: its own sound setting, and the framing its kind of video needs. Stream styles keep the
 * facecam over the game and every other built-in style fills the frame with the speaker. "Match" and the workspace's
 * own styles do not say, so they keep the framing already picked, unless their graphics need the whole frame.
 */
export function pillsForStyle(pills: StylePills, style: {
  id: string; spec: { audio: { sfx: string }; templates?: { studio?: unknown; sequence?: unknown; canvas?: unknown } | null };
}): StylePills {
  const slug = style.id.replace(/^builtin:/, '');
  const wholeFrame = Boolean(style.spec.templates?.studio || style.spec.templates?.sequence || style.spec.templates?.canvas);
  const undecided = slug === 'match' || !style.id.startsWith('builtin:');
  return {
    ...pills, autoSfx: style.spec.audio.sfx !== 'OFF',
    facecamSplit: !wholeFrame && (undecided ? pills.facecamSplit : STREAM_STYLES.has(slug)),
  };
}

export function groupStyles<T extends { id: string }>(styles: readonly T[]): { label: string; styles: T[] }[] {
  const byId = new Map(styles.map((s) => [s.id.replace(/^builtin:/, ''), s]));
  const groups = STYLE_GROUPS.map((g) => ({ label: g.label, styles: g.ids.flatMap((id) => byId.get(id) ?? []) }));
  const placed = new Set(groups.flatMap((g) => g.styles));
  return [...groups, { label: 'More', styles: styles.filter((s) => !placed.has(s)) }].filter((g) => g.styles.length > 0);
}

/**
 * The kinds a picker shows as tabs. When the plan leaves styles out, the ones it has come first, under "On your plan",
 * so nobody has to hunt for a style they can use.
 */
export function styleTabs<T extends { id: string; locked?: boolean }>(list: { custom: readonly T[]; builtIn: readonly T[] }): { label: string; styles: T[] }[] {
  const open = list.builtIn.some((s) => s.locked) ? list.builtIn.filter((s) => !s.locked) : [];
  return [
    ...(open.length ? [{ label: 'On your plan', styles: open }] : []),
    ...(list.custom.length ? [{ label: 'Your styles', styles: [...list.custom] }] : []),
    ...groupStyles(list.builtIn),
  ];
}
