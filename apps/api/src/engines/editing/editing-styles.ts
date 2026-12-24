import type { ClipJob, PrismaClient } from '@prisma/client';
import {
  applyStylePatch, BUILT_IN_EDITING_STYLES, BUILT_IN_STYLE_PREFIX, builtInEditingStyle, CAPTION_FONTS, CAPTION_ANIMATIONS,
  COLOR_PROFILES, LUT_IDS, DEFAULT_EDITING_STYLE_SPEC, EditingStylePatchSchema, EditingStyleSpecSchema, MATCH_STYLE_ID, matchedStyle, OUTPUT_FORMATS,
  PLAIN_STYLE_ID, SFX_PROFILES,
  type EditingStylePatch, type EditingStyleSpec, type SaasPlanDefinition,
} from '@clip-network/shared';
import { planOf } from '../../billing-period.js';
import { getHighlightLlmConfig } from '../../integrations/llm-highlights.js';

/** A style ready to render with: built-in or saved, with its full settings. */
export interface ResolvedStyle {
  id: string;
  name: string;
  spec: EditingStyleSpec;
}

export function parseStyleSpec(json: string): EditingStyleSpec {
  return EditingStyleSpecSchema.parse(JSON.parse(json));
}

/** A built-in or this workspace's saved style; null when the id is unknown or belongs to another workspace. */
export async function resolveStyle(prisma: PrismaClient, workspaceId: string, id: string | null | undefined): Promise<ResolvedStyle | null> {
  if (!id || id === PLAIN_STYLE_ID) return null;
  const builtIn = builtInEditingStyle(id);
  if (builtIn) return { id: builtIn.id, name: builtIn.name, spec: builtIn.spec };
  if (id.startsWith(BUILT_IN_STYLE_PREFIX)) return null;
  const row = await prisma.editingStyle.findFirst({ where: { id, workspaceId } });
  return row ? { id: row.id, name: row.name, spec: parseStyleSpec(row.specJson) } : null;
}

/** Whether new clips can use this style on the plan. Plain captions are on every plan. */
export function styleOnPlan(plan: Pick<SaasPlanDefinition, 'editingStyles'>, id: string | null | undefined): boolean {
  return !id || id === PLAIN_STYLE_ID || plan.editingStyles === null || plan.editingStyles.includes(id);
}

/** Stands for a style the workspace is about to make, when asking styleRefusal. */
export const OWN_STYLE = 'own';

/** The 402 answer when the workspace's plan does not include this style, or null when it does. */
export async function styleRefusal(prisma: PrismaClient, workspaceId: string, id: string | null | undefined) {
  if (!id || id === PLAIN_STYLE_ID) return null;
  const plan = await planOf(prisma, workspaceId);
  if (styleOnPlan(plan, id)) return null;
  const name = builtInEditingStyle(id)?.name;
  return {
    success: false as const, errorCode: 'PLAN_LIMIT_REACHED' as const,
    error: name ? `The ${name} style is part of Starter. Free has ${plan.editingStyles!.length} styles to pick from.` : 'Your own styles are part of Starter.',
  };
}

/**
 * A creator's or workspace's stored style as the plan allows it. A style chosen on a bigger plan stays stored, so an
 * upgrade brings it back; until then its clips use the plan's first style.
 */
export async function storedStyleOnPlan(prisma: PrismaClient, workspaceId: string, id: string | null | undefined): Promise<string | null> {
  if (!id || id === PLAIN_STYLE_ID) return id ?? null;
  const plan = await planOf(prisma, workspaceId);
  return styleOnPlan(plan, id) ? id : plan.editingStyles![0]!;
}

/**
 * The style a clip renders with. A clip keeps the style it was first rendered or edited with; otherwise
 * the creator's style applies, then the workspace default. A null spec means the plain caption preset.
 * "Match each clip" becomes the preset for what this clip is (matchedStyle), and the clip keeps that one.
 */
export async function styleForClip(
  prisma: PrismaClient, clip: Pick<ClipJob, 'workspaceId' | 'editingStyleId' | 'styleJson'> & Partial<Pick<ClipJob, 'id' | 'contentType'>>,
  creatorStyleId: string | null | undefined,
): Promise<{ id: string | null; spec: EditingStyleSpec | null }> {
  if (clip.editingStyleId === PLAIN_STYLE_ID) return { id: PLAIN_STYLE_ID, spec: null };
  if (clip.styleJson) return { id: clip.editingStyleId, spec: parseStyleSpec(clip.styleJson) };
  // A run that picked "Match each clip" leaves the clip on the Match id until its first render.
  const runMatch = clip.editingStyleId === MATCH_STYLE_ID;
  const workspace = runMatch || creatorStyleId ? null : await prisma.workspace.findUnique({
    where: { id: clip.workspaceId }, select: { defaultEditingStyleId: true },
  });
  const style = await resolveStyle(prisma, clip.workspaceId, runMatch
    ? MATCH_STYLE_ID : await storedStyleOnPlan(prisma, clip.workspaceId, creatorStyleId ?? workspace?.defaultEditingStyleId));
  if (style?.id === MATCH_STYLE_ID) {
    const highlight = clip.id ? await prisma.highlight.findUnique({ where: { clipId: clip.id }, select: { category: true } }) : null;
    const matched = matchedStyle(highlight?.category, clip.contentType);
    return { id: matched.id, spec: matched.spec };
  }
  return style ? { id: style.id, spec: style.spec } : { id: null, spec: null };
}

export async function listStyles(prisma: PrismaClient, workspaceId: string) {
  const [rows, workspace, plan] = await Promise.all([
    prisma.editingStyle.findMany({ where: { workspaceId }, orderBy: { name: 'asc' } }),
    prisma.workspace.findUnique({ where: { id: workspaceId }, select: { defaultEditingStyleId: true } }),
    planOf(prisma, workspaceId),
  ]);
  const stored = workspace?.defaultEditingStyleId ?? null;
  return {
    builtIn: BUILT_IN_EDITING_STYLES.map((style) => ({ ...style, builtIn: true, locked: !styleOnPlan(plan, style.id) })),
    custom: rows.map((row) => ({
      id: row.id, name: row.name, description: row.description, instructions: row.instructions, spec: parseStyleSpec(row.specJson),
      builtIn: false, locked: !styleOnPlan(plan, row.id), updatedAt: row.updatedAt,
    })),
    // What new clips really use now (storedStyleOnPlan).
    defaultStyleId: styleOnPlan(plan, stored) ? stored : plan.editingStyles![0]!,
    /** Whether the workspace can keep styles of its own. */
    ownStyles: styleOnPlan(plan, OWN_STYLE),
  };
}

/** One rule of the plain-language planner: words to look for, the change, and how to describe it. */
const RULES: readonly { pattern: RegExp; patch: EditingStylePatch; says: string }[] = [
  { pattern: /\b(no|without|remove|hide|turn off)\b[^.]*\b(captions?|subtitles?)\b/, patch: { captions: { enabled: false } }, says: 'Captions off' },
  { pattern: /\b(bigger|larger|huge)\b[^.]*\b(captions?|subtitles?|text|words?|font)\b|\b(captions?|text)\b[^.]*\b(bigger|larger)\b/, patch: { captions: { sizePx: 74 } }, says: 'Bigger captions' },
  { pattern: /\b(smaller|tiny)\b[^.]*\b(captions?|subtitles?|text|words?|font)\b|\b(captions?|text)\b[^.]*\bsmaller\b/, patch: { captions: { sizePx: 44 } }, says: 'Smaller captions' },
  { pattern: /\b(at|on|to)\s+the\s+top\b/, patch: { captions: { position: 'TOP' } }, says: 'Captions at the top' },
  { pattern: /\b(in|to)\s+the\s+(middle|centre|center)\b/, patch: { captions: { position: 'MIDDLE' } }, says: 'Captions in the middle' },
  { pattern: /\b(at|on|to)\s+the\s+bottom\b/, patch: { captions: { position: 'BOTTOM' } }, says: 'Captions at the bottom' },
  { pattern: /\b(upper ?case|all caps|capitals)\b/, patch: { captions: { uppercase: true } }, says: 'Captions in capitals' },
  { pattern: /\b(lower ?case|no caps|sentence case)\b/, patch: { captions: { uppercase: false } }, says: 'Captions in normal case' },
  { pattern: /\b(box|banner)\b/, patch: { captions: { background: true, outlinePx: 0 } }, says: 'Box behind captions' },
  { pattern: /(?<!\b(no|not|without) )\bitalic\b|\bserif (accents?|key ?words?)\b/,
    patch: { captions: { accent: { font: 'Noto Serif', italic: true, scalePct: 135, glow: false, ownLine: false } } }, says: 'Key word in italic serif' },
  { pattern: /(?<!italic )\bserif\b(?! (accents?|key ?words?))/, patch: { captions: { font: 'DejaVu Serif' } }, says: 'Serif font' },
  { pattern: /\b(hand ?written|handwriting|hand-drawn|script)\b/, patch: { captions: { font: 'Caveat', bold: false, outlinePx: 0 } }, says: 'Handwritten captions' },
  { pattern: /\bmarker\b/, patch: { captions: { font: 'Permanent Marker', bold: false } }, says: 'Marker captions' },
  { pattern: /\bcondensed\b/,
    patch: { captions: { accent: { font: 'Anton', italic: false, scalePct: 210, glow: false, ownLine: true, uppercase: true } } }, says: 'Key word in condensed capitals' },
  { pattern: /\b(glow|glowing|neon)\b/,
    patch: { captions: { accent: { font: 'DejaVu Sans', italic: false, scalePct: 125, glow: true, ownLine: false } } }, says: 'Glowing key word' },
  { pattern: /\b(stack|stacked)\b[^.]*\bwords?\b|\b(huge|giant) key ?words?\b/,
    patch: { captions: { accent: { font: 'DejaVu Sans', italic: false, scalePct: 190, glow: false, ownLine: true, uppercase: true } } }, says: 'Key word stacked large' },
  { pattern: /\b(grey|gray)\b[^.]*\b(white|bright)|\bbrighten(s|ing)?\b/, patch: { captions: { animation: 'REVEAL' } }, says: 'Words brighten as spoken' },
  { pattern: /\b(emoji|emojis|symbols?|icons?)\b/, patch: { captions: { emoji: true } }, says: 'Symbols after key words' },
  { pattern: /\b(key ?words?|important words)\b/, patch: { captions: { keywordHighlight: true } }, says: 'Key words highlighted' },
  { pattern: /\b(pop|popping)\b/, patch: { captions: { animation: 'POP' } }, says: 'Spoken word pops' },
  { pattern: /\b(bounce|bouncy|bouncing)\b/, patch: { captions: { animation: 'BOUNCE' } }, says: 'Captions bounce in' },
  { pattern: /\b(word by word|one word at a time|typewriter)\b/, patch: { captions: { animation: 'WORD_BY_WORD' } }, says: 'Words appear as spoken' },
  { pattern: /\bkaraoke\b/, patch: { captions: { animation: 'KARAOKE' } }, says: 'Words fill as spoken' },
  { pattern: /\b(no animation|static captions|plain captions)\b/, patch: { captions: { animation: 'NONE' } }, says: 'No caption animation' },
  { pattern: /\byellow\b/, patch: { captions: { highlightColor: '#FFE600' } }, says: 'Yellow highlight' },
  { pattern: /\bgreen\b/, patch: { captions: { highlightColor: '#4ADE80' } }, says: 'Green highlight' },
  { pattern: /\bblue\b(?! tint)/, patch: { captions: { highlightColor: '#38BDF8' } }, says: 'Blue highlight' },
  { pattern: /\b(pink|magenta)\b/, patch: { captions: { highlightColor: '#FF4FD8' } }, says: 'Pink highlight' },
  { pattern: /\bred\b/, patch: { captions: { highlightColor: '#FF4D4D' } }, says: 'Red highlight' },
  { pattern: /\b(warm|warmer|cosy|cozy|golden)\b/, patch: { color: { profile: 'WARM', intensity: 60 } }, says: 'Warm colours' },
  { pattern: /\b(cooler|cold|blue tint)\b|\bcool (colou?rs?|tones?|look)\b/, patch: { color: { profile: 'COOL', intensity: 60 } }, says: 'Cool colours' },
  { pattern: /\b(vivid|vibrant|saturated|colou?rful)\b/, patch: { color: { profile: 'VIVID', intensity: 60 } }, says: 'Vivid colours' },
  { pattern: /\b(black and white|black & white|b&w|monochrome|greyscale|grayscale) (punch[- ]?ins?|zooms?|zoomed( in)?|zooming( in)?)\b|\b(punch[- ]?ins?|zooms?|zoomed( in)?|zooming( in)?) (in |go |turn |turns )?(black and white|black & white|b&w|monochrome|greyscale|grayscale)\b|\b(black and white|black & white|b&w|monochrome|greyscale|grayscale) (while|when) (punch[- ]?ins?|zooms?|zoomed( in)?|zooming( in)?)/,
    patch: { motion: { monoPunchIns: true } }, says: 'Black and white while zoomed in' },
  { pattern: /\b(words?|text|captions?|titles?)\b[^.]*\bbehind (me|him|her|them|the (speaker|person|guest|host|subject|creator))\b/, patch: { motion: { depthWords: { look: 'LIGHT', limit: 3 } } }, says: 'Strong words behind the speaker' },
  { pattern: /\b(full[- ]?screen|whole[- ]?screen) (words?|text|cards?|titles?)\b|\bword cards?\b/, patch: { templates: { wordCards: { look: 'CUT', limit: 3, font: 'Anton' } } }, says: 'Strong lines on full-screen cards' },
  { pattern: /\b(blur|dim|darken)(s|red|med|ed|ring|ming|ing)?\b[^.]*\b(background|picture|video|screen|room)\b[^.]*\b(words?|lines?|text|quotes?)\b/, patch: { templates: { wordCards: { look: 'VEIL', limit: 3, font: 'Instrument Serif' } } }, says: 'Picture dims behind the strongest lines' },
  { pattern: /\b(video|speaker|picture|me) in(side)? a (rounded )?(frame|card)\b|\bframed (video|speaker|picture)\b|\btitle above the (video|speaker|picture)\b/, patch: { templates: { canvas: { font: 'Noto Sans', uppercase: false } }, captions: { position: 'BOTTOM' } }, says: 'Speaker in a frame, title above' },
  { pattern: /(?<!\b(punch[- ]?ins?|zooms?|zoomed( in)?|zooming( in)?) (in |go |turn |turns )?)\b(black and white|black & white|b&w|monochrome|greyscale|grayscale)\b(?! (punch[- ]?ins?|zooms?|zoomed( in)?|zooming( in)?)| (while|when) )/, patch: { color: { profile: 'MONO', intensity: 100 } }, says: 'Black and white' },
  { pattern: /\b(film look|cinematic|movie look)\b/, patch: { color: { profile: 'FILM', intensity: 70 } }, says: 'Film look' },
  { pattern: /\b(brighter|too dark|exposure)\b/, patch: { color: { profile: 'NATURAL', intensity: 70 } }, says: 'Automatic exposure' },
  { pattern: /\b(original colou?rs?|no colou?r grading)\b/, patch: { color: { profile: 'NONE', lut: null } }, says: 'Original colours' },
  { pattern: /\b(teal and orange|teal & orange|orange and teal|blockbuster)\b/, patch: { color: { lut: 'TEAL_ORANGE', lutStrength: 80 } }, says: 'Teal and orange grade' },
  { pattern: /\bgolden hour\b/, patch: { color: { lut: 'GOLDEN_HOUR', lutStrength: 80 } }, says: 'Golden hour grade' },
  { pattern: /\b(bleach bypass|gritty)\b/, patch: { color: { lut: 'BLEACH_BYPASS', lutStrength: 80 } }, says: 'Bleach bypass grade' },
  { pattern: /\b(faded|matte|vintage|retro)\b/, patch: { color: { lut: 'FADED_MATTE', lutStrength: 80 } }, says: 'Faded matte grade' },
  { pattern: /\bcross[- ]?process(ed)?\b/, patch: { color: { lut: 'CROSS_PROCESS', lutStrength: 80 } }, says: 'Cross process grade' },
  { pattern: /\bnoir\b/, patch: { color: { lut: 'NOIR', lutStrength: 100 } }, says: 'Noir grade' },
  { pattern: /\b(no|remove|without)\b[^.]*\b(grade|grading|lut)\b/, patch: { color: { lut: null } }, says: 'No colour grade' },
  { pattern: /\b(no|without|remove|turn off)\b[^.]*\b(sound effects?|sfx|whooshes)\b/, patch: { audio: { sfx: 'OFF' } }, says: 'No sound effects' },
  { pattern: /\b(more|add|punchy|louder)\b[^.]*\b(sound effects?|sfx)\b/, patch: { audio: { sfx: 'PUNCHY' } }, says: 'More sound effects' },
  { pattern: /\b(noise|noisy|hiss|denoise)\b/, patch: { audio: { denoise: true } }, says: 'Background noise removed' },
  { pattern: /\b(clearer voice|voice clarity|clear audio|muffled)\b/, patch: { audio: { voiceEq: true, compress: true } }, says: 'Clearer voice' },
  { pattern: /\b(no|without|fewer|less|stop)\b[^.]*\b(zooms?|punch[- ]?ins?)\b/, patch: { motion: { punchIns: 0 } }, says: 'No zooms' },
  { pattern: /\b(more|add|lots of)\b[^.]*\b(zooms?|punch[- ]?ins?)\b/, patch: { motion: { punchIns: 3 } }, says: 'More zooms' },
  { pattern: /\b(calm|calmer|minimal|subtle)\b/, patch: { audio: { sfx: 'OFF' }, motion: { punchIns: 0 } }, says: 'Calmer edit' },
  { pattern: /\b(energetic|hype|high energy|exciting|more energy)\b/, patch: { audio: { sfx: 'PUNCHY' }, motion: { punchIns: 2 } }, says: 'More energy' },
  { pattern: /\b(viral|fast[- ]paced?|dynamic edit|clip channel|tik ?tok style|shorts style)\b/,
    patch: { captions: { animation: 'HIGHLIGHT' }, audio: { sfx: 'PUNCHY' }, motion: { zoomRhythm: 'FAST', removePauses: true } }, says: 'Fast short-form pacing' },
  { pattern: /\b(reframe|reframing|jump zooms?|zoom (on|every) (each|every) (line|phrase|sentence))\b/, patch: { motion: { zoomRhythm: 'FAST' } }, says: 'Reframe on every phrase' },
  { pattern: /\b(no|without|stop)\b[^.]*\breframing\b|\b(still|steady|locked) (framing|camera|shot)\b/, patch: { motion: { zoomRhythm: 'OFF' } }, says: 'Still framing' },
  { pattern: /\b(colou?rful captions|changing colou?rs?|different colou?rs?)\b/, patch: { captions: { animation: 'HIGHLIGHT' } }, says: 'Each phrase in its own colour' },
  { pattern: /\b(no|without|remove|cut|drop)\b[^.]*\b(filler words?|fillers|ums?|uhs?)\b/, patch: { motion: { removeFillers: true } }, says: 'Filler words removed' },
  { pattern: /\bcold open\b|\b(open|start)s? with (the|a) (best|strongest|peak|key) (line|moment|bit)\b/, patch: { motion: { coldOpen: true } }, says: 'Opens with a repeat of the peak line' },
  { pattern: /\b(square|1:1|1x1)\b/, patch: { format: 'SQUARE_1_1' }, says: 'Square clips' },
  { pattern: /\b(landscape|horizontal|widescreen|16:9|16x9)\b/, patch: { format: 'LANDSCAPE_16_9' }, says: 'Landscape clips' },
  { pattern: /\b(4:5|4x5|portrait feed|instagram feed)\b/, patch: { format: 'PORTRAIT_4_5' }, says: '4:5 feed clips' },
  { pattern: /\b(vertical|9:16|9x16|portrait)\b(?! feed)/, patch: { format: 'VERTICAL_9_16' }, says: 'Vertical clips' },
];

function mergePatch(into: EditingStylePatch, patch: EditingStylePatch): EditingStylePatch {
  return {
    captions: { ...into.captions, ...patch.captions },
    audio: { ...into.audio, ...patch.audio },
    color: { ...into.color, ...patch.color },
    motion: { ...into.motion, ...patch.motion },
    ...(patch.templates || into.templates ? { templates: { ...into.templates, ...patch.templates } } : {}),
    ...(patch.format ?? into.format ? { format: patch.format ?? into.format } : {}),
  };
}

/** The plain-language planner used when no model is set up: known phrases map to known changes. */
export function planWithRules(instructions: string) {
  const text = instructions.toLowerCase();
  let patch: EditingStylePatch = {};
  const changes: string[] = [];
  for (const rule of RULES) {
    if (!rule.pattern.test(text)) continue;
    patch = mergePatch(patch, rule.patch);
    changes.push(rule.says);
  }
  return { patch, changes };
}

const PLANNER_PROMPT = `You turn a person's request about how a short vertical video clip should look and sound into a change
to its editing style. Answer with JSON only: {"patch": {...}, "changes": ["short plain-English description of each change"]}.
The patch may contain only these keys, each optional:
captions: { enabled: boolean, font: one of ${CAPTION_FONTS.join(' | ')}, sizePx: 32-110, bold: boolean,
  textColor: "#RRGGBB", highlightColor: "#RRGGBB", outlineColor: "#RRGGBB", outlinePx: 0-12, shadowPx: 0-8,
  background: boolean, backgroundColor: "#RRGGBB", backgroundOpacity: 0-100, position: TOP | MIDDLE | BOTTOM,
  uppercase: boolean, wordsPerLine: 1-6, lines: 1-3, animation: one of ${CAPTION_ANIMATIONS.join(' | ')},
  keywordHighlight: boolean, emoji: boolean, starWord: boolean,
  accent: null or { font: one of ${CAPTION_FONTS.join(' | ')}, italic: boolean, scalePct: 100-220, glow: boolean, ownLine: boolean,
    uppercase: boolean } (how the one key word of each caption is set apart, e.g. a big gold italic serif word in bold sans captions) }
audio: { denoise: boolean, voiceEq: boolean, compress: boolean, sfx: one of ${SFX_PROFILES.join(' | ')} }
color: { profile: one of ${COLOR_PROFILES.join(' | ')}, intensity: 0-100, lut: one of ${LUT_IDS.join(' | ')} or null, lutStrength: 0-100 }
motion: { punchIns: 0-4, punchInZoomPct: 105-130, removeFillers: boolean, removePauses: boolean,
  coldOpen: boolean (only when the person asks to open with the best line repeated; the clip then plays in order),
  zoomRhythm: OFF | STEADY | FAST (framing cuts between zooms on every phrase; FAST is the short-form clip-channel pace),
  monoPunchIns: boolean (the picture turns black and white while punched in on an emphatic line),
  depthWords: { look: LIGHT | NEON | MONO | POSTER | CLEAN, limit: 1-4 } (strong spoken words stand behind the person; LIGHT dims the room and the
    word glows, MONO turns the room black and white, POSTER turns the room into the highlight colour, NEON makes the word a neon sign, CLEAN paints it on the wall) }
templates: { wordCards: { look: CUT | VEIL, limit: 1-4, font: one of the fonts above } (strong phrases take the whole frame; CUT is a flat colour,
    VEIL blurs and dims the picture), canvas: { font: one of the fonts above, uppercase: boolean } (the speaker in a rounded frame on the
    captions' backgroundColor, the title above; needs captions position BOTTOM) }
format: one of ${OUTPUT_FORMATS.join(' | ')} (the clip's shape; only when the person asks for one)
Change only what the person asked for. If the request asks for something not listed (music, B-roll, logos,
transitions), leave it out and do not mention it in changes.`;

/** Validate a model answer; anything outside the schema is rejected rather than guessed. */
export function parseModelPlan(content: string) {
  let answer: unknown;
  try { answer = JSON.parse(content); } catch { return null; }
  if (!answer || typeof answer !== 'object') return null;
  const { patch, changes } = answer as { patch?: unknown; changes?: unknown };
  const parsed = EditingStylePatchSchema.safeParse(patch ?? {});
  if (!parsed.success) return null;
  return {
    patch: parsed.data,
    changes: Array.isArray(changes) ? changes.filter((c): c is string => typeof c === 'string').map((c) => c.slice(0, 120)).slice(0, 12) : [],
  };
}

/** Ask the model for a style change. Null when no model is set up or its answer does not fit the schema. */
async function planWithModel(instructions: string, base: EditingStyleSpec) {
  const config = getHighlightLlmConfig();
  if (!config) return null;
  const response = await fetch(`${config.baseUrl}/chat/completions`, {
    method: 'POST', redirect: 'error',
    headers: { Authorization: `Bearer ${config.apiKey}`, 'Content-Type': 'application/json' },
    body: JSON.stringify({
      model: config.model, temperature: 0, response_format: { type: 'json_object' },
      messages: [
        { role: 'system', content: PLANNER_PROMPT },
        { role: 'user', content: `Current style: ${JSON.stringify(base)}\n\nRequest: ${instructions}` },
      ],
    }),
    signal: AbortSignal.timeout(30_000),
  });
  if (!response.ok) throw new Error(`Edit planning failed (${response.status})`);
  const body = await response.json() as { choices?: { message?: { content?: string } }[] };
  return parseModelPlan(body.choices?.[0]?.message?.content ?? '');
}

/**
 * Turn free-text instructions into a full style: the model when one is set up (falling back to the
 * phrase rules if it fails or answers outside the schema), otherwise the rules.
 */
export async function planStyle(instructions: string, base: EditingStyleSpec = DEFAULT_EDITING_STYLE_SPEC) {
  let plan: { patch: EditingStylePatch; changes: string[] } | null = null;
  let plannedBy: 'MODEL' | 'RULES' = 'RULES';
  try {
    plan = await planWithModel(instructions, base);
    if (plan) plannedBy = 'MODEL';
  } catch (error) {
    console.warn('Edit planner model unavailable; using phrase rules', error instanceof Error ? error.message : 'UnknownError');
  }
  plan ??= planWithRules(instructions);
  let spec: EditingStyleSpec;
  try {
    spec = applyStylePatch(base, plan.patch);
  } catch {
    plan = planWithRules(instructions);
    plannedBy = 'RULES';
    spec = applyStylePatch(base, plan.patch);
  }
  return { spec, changes: plan.changes, plannedBy, understood: plan.changes.length > 0 };
}
