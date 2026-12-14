import type { EditingStyleSpec } from '@clip-network/shared';
import { partOffsets, type TimeRange } from './edit-plan.js';
import type { EditCheck } from './edit-timeline.js';
import { MIN_MUSIC_GAP_LU } from './render-review.js';

/**
 * A one-click fix for an edit's flagged checks: the version edits that address only those checks, what each one
 * changes, and why the others are left to a person. Nothing here renders; the caller makes the new version from
 * `edits`, and the original stays.
 */

export interface CheckFixInput {
  checks: readonly EditCheck[];
  /** Length of the clip before cuts (clip seconds). */
  clipDurationSec: number;
  /** Length of the finished render, where the checks' times are. */
  finishedDurationSec: number;
  /** Kept parts of the clip on the finished timeline, in clip seconds (the version's timing); null: the whole clip. */
  parts: readonly TimeRange[] | null;
  transitionSec: number;
  /** Cuts the version already has (clip seconds). */
  cuts: readonly TimeRange[];
  /** The version's look; null is the plain caption preset. */
  style: EditingStyleSpec | null;
  gameplay: boolean;
}

export interface CheckFix { id: EditCheck['id']; change: string }
export interface CheckSkip { id: EditCheck['id']; reason: string }

export interface CheckFixPlan {
  /** Edits for the new version; empty when nothing can be fixed automatically. */
  edits: { cuts?: TimeRange[]; style?: EditingStyleSpec };
  fixes: CheckFix[];
  skipped: CheckSkip[];
}

/** Shortest clip a fix may leave (the editor's minimum). */
export const FIX_MIN_CLIP_SEC = 3;
/** Time kept before the first word and after the last one, so the cut does not clip the breath or the reaction. */
const HOOK_LEAD_SEC = 0.15;
const ENDING_TAIL_SEC = 0.6;
/** The music volume a style without one gets (media-plan.ts), and the quietest the style allows. */
const DEFAULT_MUSIC_VOLUME_DB = -18;
const MIN_MUSIC_VOLUME_DB = -30;
/** Words on screen at once that read comfortably. */
const COMFORTABLE_CAPTION_WORDS = 4;

const round2 = (value: number) => Math.round(value * 100) / 100;

/** Clip second shown at finished time `t`. */
export function finishedToClipSec(t: number, parts: readonly TimeRange[], transitionSec: number) {
  const offsets = partOffsets(parts, transitionSec);
  let index = 0;
  for (let i = 0; i < parts.length; i++) if (offsets[i]! <= t + 1e-6) index = i;
  const part = parts[index]!;
  return Math.min(part.endSec, Math.max(part.startSec, part.startSec + t - offsets[index]!));
}

/** Cuts in order with overlapping or touching ones joined. */
export function mergeCuts(cuts: readonly TimeRange[]): TimeRange[] {
  const merged: TimeRange[] = [];
  for (const cut of [...cuts].sort((a, b) => a.startSec - b.startSec)) {
    const last = merged.at(-1);
    if (last && cut.startSec <= last.endSec + 0.05) last.endSec = Math.max(last.endSec, cut.endSec);
    else merged.push({ ...cut });
  }
  return merged.map((cut) => ({ startSec: round2(cut.startSec), endSec: round2(cut.endSec) })).filter((cut) => cut.endSec - cut.startSec >= 0.05);
}

const kept = (duration: number, cuts: readonly TimeRange[]) => duration - cuts.reduce((sum, cut) => sum + cut.endSec - cut.startSec, 0);

export function planCheckFixes(input: CheckFixInput): CheckFixPlan {
  const fixes: CheckFix[] = [];
  const skipped: CheckSkip[] = [];
  const parts = input.parts?.length ? input.parts : [{ startSec: 0, endSec: input.clipDurationSec }];
  const toClip = (t: number) => finishedToClipSec(t, parts, input.transitionSec);
  let cuts = mergeCuts(input.cuts);
  let style: EditingStyleSpec | null = input.style ? structuredClone(input.style) : null;
  let styleChanged = false;

  /** Adds a cut (clip seconds) when the clip stays long enough. */
  const addCut = (id: EditCheck['id'], cut: TimeRange, change: string) => {
    const next = mergeCuts([...cuts, cut]);
    if (cut.endSec - cut.startSec < 0.05) return;
    if (kept(input.clipDurationSec, next) < FIX_MIN_CLIP_SEC) {
      skipped.push({ id, reason: `Cutting it would leave under ${FIX_MIN_CLIP_SEC} s of clip.` });
      return;
    }
    cuts = next;
    fixes.push({ id, change });
  };

  for (const check of input.checks) {
    if (check.ok) continue;
    switch (check.id) {
      case 'HOOK': {
        if (check.value === undefined) { skipped.push({ id: check.id, reason: 'The first word was not timed.' }); break; }
        const end = check.value - HOOK_LEAD_SEC;
        addCut(check.id, { startSec: toClip(0), endSec: toClip(end) }, `Start ${round2(end).toFixed(1)} s later, on the first word.`);
        break;
      }
      case 'ENDING': {
        if (check.atSec === undefined) { skipped.push({ id: check.id, reason: 'The last word was not timed.' }); break; }
        const from = check.atSec + ENDING_TAIL_SEC;
        if (from >= input.finishedDurationSec) break;
        addCut(check.id, { startSec: toClip(from), endSec: input.clipDurationSec },
          `End ${ENDING_TAIL_SEC} s after the last word (${round2(input.finishedDurationSec - from).toFixed(1)} s shorter).`);
        break;
      }
      case 'VISUAL_CHANGE': {
        if (input.gameplay) { skipped.push({ id: check.id, reason: 'Gameplay keeps its whole picture. Add a cutaway in the editor.' }); break; }
        if (!style) { skipped.push({ id: check.id, reason: 'The plain caption preset does not reframe. Pick an editing style.' }); break; }
        const rhythm = style.motion.zoomRhythm ?? 'OFF';
        if (rhythm === 'FAST') { skipped.push({ id: check.id, reason: 'It already reframes as often as it can. Add a cutaway in the editor.' }); break; }
        style.motion.zoomRhythm = rhythm === 'OFF' ? 'STEADY' : 'FAST';
        styleChanged = true;
        fixes.push({ id: check.id, change: rhythm === 'OFF' ? 'Reframe with the speech, phrase by phrase.' : 'Reframe more often.' });
        break;
      }
      case 'CAPTION_PACE': {
        if (!style?.captions.enabled) { skipped.push({ id: check.id, reason: 'Captions are off.' }); break; }
        const lines = style.captions.lines;
        const wordsPerLine = Math.max(1, Math.floor(COMFORTABLE_CAPTION_WORDS / lines));
        style.captions.wordsPerLine = wordsPerLine;
        styleChanged = true;
        fixes.push({ id: check.id, change: `Show up to ${wordsPerLine * lines} words at once.` });
        break;
      }
      case 'MUSIC_LEVEL': {
        if (!style || check.value === undefined) { skipped.push({ id: check.id, reason: 'The music level was not measured.' }); break; }
        // Down by what the gap lacks, plus 2 dB so the next render clears it (ducking varies with the speech).
        const current = style.audio.musicVolumeDb ?? DEFAULT_MUSIC_VOLUME_DB;
        const next = Math.max(MIN_MUSIC_VOLUME_DB, Math.round(current - (MIN_MUSIC_GAP_LU - check.value) - 2));
        if (next >= current) { skipped.push({ id: check.id, reason: 'The music is already as quiet as it goes. Pick other music in the editor.' }); break; }
        style.audio.musicVolumeDb = next;
        styleChanged = true;
        fixes.push({ id: check.id, change: `Turn the music down ${current - next} dB.` });
        break;
      }
      case 'FRAMING':
        skipped.push({ id: check.id, reason: 'Needs a crop or framing choice in the editor.' });
        break;
      case 'DEAD_PICTURE':
        skipped.push({ id: check.id, reason: 'Cutting it would also cut what is said. Trim it in the editor.' });
        break;
      case 'LOUDNESS':
      case 'SAFE_ZONE':
        skipped.push({ id: check.id, reason: 'Set at render. A new version measures it again.' });
        break;
    }
  }
  if (!styleChanged) style = null;
  const cutsChanged = fixes.some((fix) => fix.id === 'HOOK' || fix.id === 'ENDING');
  return {
    edits: { ...(cutsChanged ? { cuts } : {}), ...(style ? { style } : {}) },
    fixes, skipped,
  };
}
