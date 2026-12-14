import { VIRAL_PACE_STYLE_ID, type EditingStyle, type EditingStyleSpec } from '../../lib/editing-style';

/**
 * The few styles the clip page offers (the editor has them all): the short-form edit first, then three that
 * cover the other common looks, then the workspace's own styles, at most five in all so the choice stays quick.
 */
const FEATURED = [VIRAL_PACE_STYLE_ID, 'builtin:high-energy', 'builtin:podcast-premium', 'builtin:clean-minimal'];
export const MAX_CHOICES = 5;

export function featuredStyles(styles: readonly EditingStyle[], currentId: string | null) {
  const byId = new Map(styles.map((style) => [style.id, style]));
  const list = [...FEATURED.flatMap((id) => byId.get(id) ?? []), ...styles.filter((style) => !style.builtIn)].slice(0, MAX_CHOICES);
  // The clip's own style always shows, so the person can see what it has now.
  const current = currentId ? byId.get(currentId) : undefined;
  if (current && !list.includes(current)) list[Math.min(list.length, MAX_CHOICES - 1)] = current;
  return list;
}

/** What a style does to the edit, in a few short plain phrases (shown under the preview). */
export function editHighlights(spec: EditingStyleSpec): string[] {
  const rhythm = spec.motion.zoomRhythm ?? 'OFF';
  return [
    rhythm !== 'OFF' ? 'Starts on the first word' : null,
    rhythm === 'FAST' ? 'Reframes on every phrase' : rhythm === 'STEADY' ? 'Reframes every few seconds'
      : spec.motion.punchIns ? `${spec.motion.punchIns} zoom ${spec.motion.punchIns === 1 ? 'punch-in' : 'punch-ins'}` : 'Still framing',
    spec.motion.removePauses ? 'Pauses cut' : null,
    spec.audio.sfx === 'PUNCHY' ? 'Sound effects' : spec.audio.sfx === 'SUBTLE' ? 'Quiet sound effects' : null,
    spec.captions.enabled && spec.captions.emoji ? 'Emoji' : null,
  ].filter((item): item is string => item !== null);
}

/**
 * The preview's zoom at a moment (in ticks of 340 ms, the caption preview's word pace): a stand-in for the
 * render's framing. FAST cuts every four ticks through tight, wide, punched-in and wide; STEADY every eight
 * between tight and wide; punch-ins zoom for four ticks in every twelve; otherwise the frame holds.
 */
export function previewZoom(spec: EditingStyleSpec, tick: number) {
  const rhythm = spec.motion.zoomRhythm ?? 'OFF';
  const punch = spec.motion.punchInZoomPct / 100;
  if (rhythm === 'FAST') return [1.12, 1, punch, 1][Math.floor(tick / 4) % 4]!;
  if (rhythm === 'STEADY') return Math.floor(tick / 8) % 2 === 0 ? 1.08 : 1;
  if (spec.motion.punchIns > 0) return tick % 12 >= 8 ? punch : 1;
  return 1;
}

/**
 * The body that makes a new version of a clip in another editing style (POST /api/v1/clips/:id/versions). The
 * style is an edit like any other, so it goes inside `edits`; the API refuses unknown top-level fields.
 */
export function styleVersionRequest(baseVersion: number, editingStyleId: string) {
  return { baseVersion, edits: { editingStyleId } };
}
