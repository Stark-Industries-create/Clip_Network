/**
 * Copied from packages/shared/src/editing-style.ts (the web app does not import the shared package); keep
 * the two in step. Built-in styles themselves come from GET /api/v1/editing-styles.
 */
export const CAPTION_FONTS = [
  'DejaVu Sans', 'DejaVu Serif', 'DejaVu Sans Mono', 'Noto Sans', 'Noto Serif', 'Anton', 'Caveat', 'Permanent Marker', 'Instrument Serif',
] as const;
export const CAPTION_POSITIONS = ['TOP', 'MIDDLE', 'BOTTOM'] as const;
export const CAPTION_ANIMATIONS = ['KARAOKE', 'POP', 'BOUNCE', 'WORD_BY_WORD', 'SCALE', 'NONE', 'HIGHLIGHT', 'REVEAL'] as const;
export const ZOOM_RHYTHMS = ['OFF', 'STEADY', 'FAST'] as const;
export type ZoomRhythm = (typeof ZOOM_RHYTHMS)[number];
export const ZOOM_RHYTHM_LABELS: Record<ZoomRhythm, string> = {
  OFF: 'Still framing', STEADY: 'Reframe every few seconds', FAST: 'Reframe on every phrase',
};
/** The built-in style the clip page suggests first. */
export const VIRAL_PACE_STYLE_ID = 'builtin:viral-pace';

/** The accent colours HIGHLIGHT captions rotate through, phrase by phrase (as `highlightAccents` in the renderer). */
export function highlightAccents(first: string, others: readonly string[] = ['#FF3B5C', '#2EE6FF', '#FF4FD8', '#7CFF4F', '#FFE600']) {
  return [...new Set([first, ...others].map((c) => c.toUpperCase()))];
}
export const COLOR_PROFILES = ['NONE', 'NATURAL', 'VIVID', 'WARM', 'COOL', 'MONO', 'FILM'] as const;
export const SFX_PROFILES = ['OFF', 'SUBTLE', 'PUNCHY'] as const;
export const LUT_IDS = ['TEAL_ORANGE', 'GOLDEN_HOUR', 'BLEACH_BYPASS', 'FADED_MATTE', 'CROSS_PROCESS', 'NOIR'] as const;
export type LutId = (typeof LUT_IDS)[number];
export const TRANSITIONS = ['CUT', 'FADE', 'FADE_BLACK', 'FLASH', 'SLIDE', 'ZOOM'] as const;
export type Transition = (typeof TRANSITIONS)[number];
export const TRANSITION_LABELS: Record<Transition, string> = {
  CUT: 'Straight cut', FADE: 'Cross-fade', FADE_BLACK: 'Dip to black', FLASH: 'Flash', SLIDE: 'Slide', ZOOM: 'Zoom',
};
export interface TemplateLook {
  sequence?: { trigger: 'QUESTION' | 'MEASURE' | 'STEPS'; gapSec: number; limit: number; sound: boolean } | undefined;
  studio?: 'INK' | 'PULSE' | 'AIR' | 'RED';
  hookTitle: boolean; lowerThird: boolean; endCard: string | null; progressBar?: 'TOP' | 'BOTTOM' | null;
  /** Numbers the speaker says pop up big on a card as they are said. */
  statCards?: boolean;
  /** How the hook title is drawn: a one-line card (default) or a big two-line story headline with its key word lit. */
  headline?: 'CARD' | 'STORY';
  /** Strong phrases take the whole frame: on a flat colour, or over the picture blurred and dimmed. */
  wordCards?: { look: 'CUT' | 'VEIL'; limit: number; font: (typeof CAPTION_FONTS)[number] } | undefined;
  /** The picture in a rounded card on the caption box colour, with the clip's title above it. */
  canvas?: { font: (typeof CAPTION_FONTS)[number]; uppercase: boolean } | undefined;
}
export const NO_TEMPLATES: TemplateLook = { hookTitle: false, lowerThird: false, endCard: null };
export const LUT_LABELS: Record<LutId, string> = {
  TEAL_ORANGE: 'Teal and orange',
  GOLDEN_HOUR: 'Golden hour',
  BLEACH_BYPASS: 'Bleach bypass',
  FADED_MATTE: 'Faded matte',
  CROSS_PROCESS: 'Cross process',
  NOIR: 'Noir',
};

export const PLAIN_STYLE_ID = 'plain';

export const CAPTION_ANIMATION_LABELS: Record<(typeof CAPTION_ANIMATIONS)[number], string> = {
  KARAOKE: 'Fill each word as it is spoken',
  POP: 'Spoken word pops',
  BOUNCE: 'Captions bounce in',
  WORD_BY_WORD: 'Words appear as spoken',
  SCALE: 'Captions grow in',
  NONE: 'No animation',
  HIGHLIGHT: 'Words appear as spoken, each phrase in its own colour',
  REVEAL: 'Words brighten as spoken',
};
export const CAPTION_POSITION_LABELS: Record<(typeof CAPTION_POSITIONS)[number], string> = { TOP: 'Top', MIDDLE: 'Middle', BOTTOM: 'Bottom' };
export const COLOR_PROFILE_LABELS: Record<(typeof COLOR_PROFILES)[number], string> = {
  NONE: 'Leave as recorded',
  NATURAL: 'Auto exposure and contrast',
  VIVID: 'Vivid',
  WARM: 'Warm',
  COOL: 'Cool',
  MONO: 'Black and white',
  FILM: 'Film look',
};
export const SFX_PROFILE_LABELS: Record<(typeof SFX_PROFILES)[number], string> = {
  OFF: 'No sound effects',
  SUBTLE: 'Quiet sound effects',
  PUNCHY: 'Sound effects',
};

export interface CaptionLook {
  enabled: boolean;
  font: (typeof CAPTION_FONTS)[number];
  sizePx: number;
  bold: boolean;
  textColor: string;
  highlightColor: string;
  outlineColor: string;
  outlinePx: number;
  shadowPx: number;
  background: boolean;
  backgroundColor: string;
  backgroundOpacity: number;
  position: (typeof CAPTION_POSITIONS)[number];
  uppercase: boolean;
  wordsPerLine: number;
  lines: number;
  animation: (typeof CAPTION_ANIMATIONS)[number];
  keywordHighlight: boolean;
  emoji: boolean;
  /** Light only the strongest word of each caption page (a number, a topic or the longest strong word). */
  starWord?: boolean;
  /** How the star word is set apart (font, italic, size, glow, own line); setting it also picks a star word per page. */
  accent?: CaptionAccent | null;
  /** The colours phrases take turns in (HIGHLIGHT), after the highlight colour. */
  phraseColors?: string[] | undefined;
}

/**
 * Ready-made ways to set the key word of each caption apart, for the Style Studio. `keyWordLook` reads a style's
 * captions back to one of these ids; a custom accent it does not know reads as CUSTOM.
 */
export const KEY_WORD_LOOKS = {
  NONE: { label: 'Same as the other words', starWord: false, accent: null },
  BIGGER: { label: 'A little bigger, in the spoken-word colour', starWord: true, accent: null },
  SERIF: { label: 'Large italic serif', starWord: true, accent: { font: 'Noto Serif', italic: true, scalePct: 135, glow: false, ownLine: false } },
  GLOW: { label: 'Glowing', starWord: true, accent: { font: 'DejaVu Sans', italic: false, scalePct: 125, glow: true, ownLine: false } },
  STACKED: { label: 'Huge, on its own line', starWord: true, accent: { font: 'DejaVu Sans', italic: false, scalePct: 190, glow: false, ownLine: true, uppercase: true } },
} as const satisfies Record<string, { label: string; starWord: boolean; accent: CaptionAccent | null }>;
export type KeyWordLook = keyof typeof KEY_WORD_LOOKS | 'CUSTOM';

export function keyWordLook(c: Pick<CaptionLook, 'starWord' | 'accent'>): KeyWordLook {
  if (!c.accent) return c.starWord ? 'BIGGER' : 'NONE';
  const same = (a: CaptionAccent) => a.font === c.accent!.font && a.italic === c.accent!.italic && a.glow === c.accent!.glow &&
    a.ownLine === c.accent!.ownLine && a.scalePct === c.accent!.scalePct;
  if (same(KEY_WORD_LOOKS.SERIF.accent)) return 'SERIF';
  if (same(KEY_WORD_LOOKS.GLOW.accent)) return 'GLOW';
  if (same(KEY_WORD_LOOKS.STACKED.accent)) return 'STACKED';
  return 'CUSTOM';
}

export interface CaptionAccent {
  font: (typeof CAPTION_FONTS)[number];
  italic: boolean;
  scalePct: number;
  glow: boolean;
  ownLine: boolean;
  uppercase?: boolean;
}

/** Words that stand behind the speaker, and what happens to the room while one does. */
export type DepthWordLook = 'LIGHT' | 'NEON' | 'MONO' | 'POSTER' | 'CLEAN';
export const DEPTH_WORD_LABELS: Record<DepthWordLook, string> = {
  LIGHT: 'Room dims, word glows', NEON: 'Neon sign on the wall', MONO: 'Room turns black and white',
  POSTER: 'Room becomes a colour', CLEAN: 'Painted on the wall',
};

export interface EditingStyleSpec {
  captions: CaptionLook;
  audio: {
    denoise: boolean; voiceEq: boolean; compress: boolean; sfx: (typeof SFX_PROFILES)[number];
    musicTrackId?: string | null; musicVolumeDb?: number; duckMusic?: boolean;
    pulseScore?: boolean;
  };
  color: { profile: (typeof COLOR_PROFILES)[number]; intensity: number; lut?: LutId | null; lutStrength?: number };
  motion: { punchIns: number; punchInZoomPct: number; removePauses?: boolean; removeFillers?: boolean; transition?: Transition; broll?: number; contextPanels?: boolean; sourceStory?: boolean; zoomRhythm?: ZoomRhythm; coldOpen?: boolean; monoPunchIns?: boolean; depthWords?: { look: DepthWordLook; limit: number; font?: string } };
  templates?: TemplateLook;
  /** Shape automatic clips are made in; 9:16 when absent. */
  format?: 'VERTICAL_9_16' | 'PORTRAIT_4_5' | 'SQUARE_1_1' | 'LANDSCAPE_16_9';
}

export interface EditingStyle {
  id: string;
  name: string;
  description: string | null;
  instructions?: string | null;
  spec: EditingStyleSpec;
  builtIn: boolean;
  /** Not on the workspace's plan: it can be looked at, not used for new clips. */
  locked?: boolean;
}

export interface EditingStyleList {
  builtIn: EditingStyle[];
  custom: EditingStyle[];
  defaultStyleId: string | null;
  /** False when the plan has no styles of the workspace's own. */
  ownStyles?: boolean;
}

/**
 * A built-in style's description reads "who it is for: what it does". The two halves, so a picker can show the first
 * under the name and the second beside the large example. A description without that shape is all "does".
 */
export function styleStory(description: string | null | undefined): { bestFor: string | null; does: string | null } {
  const text = (description ?? '').trim();
  const at = text.indexOf(': ');
  if (at < 1 || at > 60) return { bestFor: null, does: text || null };
  const rest = text.slice(at + 2);
  return { bestFor: text.slice(0, at), does: rest.charAt(0).toUpperCase() + rest.slice(1) };
}

/** What a style does to a clip, as short labelled lines. Only what the style really changes is listed. */
export function styleFacts(spec: EditingStyleSpec): { label: string; value: string }[] {
  const { captions, color, motion, audio, templates } = spec;
  const cards = [
    templates?.hookTitle && (templates.headline === 'STORY' ? 'story headline' : 'title at the start'),
    templates?.lowerThird && 'name tag',
    templates?.statCards && 'number cards',
    templates?.wordCards && (templates.wordCards.look === 'CUT' ? 'full-screen words' : 'dimmed full-screen words'),
    templates?.canvas && 'framed speaker with title',
    templates?.studio && 'studio graphics',
    templates?.sequence && 'animated steps',
    templates?.progressBar && 'progress bar',
    templates?.endCard && 'end card',
  ].filter((card): card is string => Boolean(card));
  const cuts = [motion.removePauses && 'pauses', motion.removeFillers && 'filler words'].filter((cut): cut is string => Boolean(cut));
  const sentence = (parts: string[]) => { const text = parts.join(', '); return text.charAt(0).toUpperCase() + text.slice(1); };
  const look = [
    ...(color.profile !== 'NONE' ? [COLOR_PROFILE_LABELS[color.profile].toLowerCase()] : []),
    ...(color.lut ? [`${LUT_LABELS[color.lut].toLowerCase()} grade`] : []),
  ];
  return [
    { label: 'Captions', value: captions.enabled ? CAPTION_ANIMATION_LABELS[captions.animation] : 'None' },
    { label: 'Picture', value: look.length ? sentence(look) : 'As recorded' },
    { label: 'Camera', value: motion.zoomRhythm && motion.zoomRhythm !== 'OFF' ? ZOOM_RHYTHM_LABELS[motion.zoomRhythm]
      : motion.punchIns ? `Up to ${motion.punchIns} ${motion.punchIns === 1 ? 'zoom' : 'zooms'}` : 'Still framing' },
    { label: 'Sound', value: SFX_PROFILE_LABELS[audio.sfx] },
    ...(cards.length ? [{ label: 'Graphics', value: sentence(cards) }] : []),
    ...(cuts.length ? [{ label: 'Cuts out', value: sentence(cuts) }] : []),
  ];
}

/** One line describing a style's settings, for lists and the clip page. */
export function summarizeStyle(spec: EditingStyleSpec) {
  const parts = [
    spec.captions.enabled ? `captions: ${CAPTION_ANIMATION_LABELS[spec.captions.animation].toLowerCase()}` : 'no captions',
    COLOR_PROFILE_LABELS[spec.color.profile].toLowerCase(),
    ...(spec.color.lut ? [`${LUT_LABELS[spec.color.lut].toLowerCase()} grade`] : []),
    SFX_PROFILE_LABELS[spec.audio.sfx].toLowerCase(),
    spec.motion.zoomRhythm && spec.motion.zoomRhythm !== 'OFF' ? ZOOM_RHYTHM_LABELS[spec.motion.zoomRhythm].toLowerCase()
      : spec.motion.punchIns ? `up to ${spec.motion.punchIns} ${spec.motion.punchIns === 1 ? 'zoom' : 'zooms'}` : 'no zooms',
  ];
  const text = parts.join(', ');
  return text.charAt(0).toUpperCase() + text.slice(1);
}
