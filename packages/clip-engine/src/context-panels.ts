import { timedWords, type TimedSpeechCue } from './caption-engine.js';
import type { SfxCue } from './sfx-engine.js';
import { keywordsOf } from './edit-plan.js';

export interface ContextAsset { id: string; tags: readonly string[]; still: boolean }
export interface ContextPanel {
  credit?: string;
  measure?: boolean;
  atSec: number; durationSec: number; label: string; still: boolean;
}
export interface ContextMatch extends ContextPanel { assetId: string }

const tokens = (s: string) => s.toLowerCase().normalize('NFKC').match(/[\p{L}\p{M}\p{N}]+/gu) ?? [];
const weak = new Set('have this were that with what your they them from will when like been would there about which their these into then just more'.split(' '));

export interface VisualSpan { start: number; end: number; motion: number }

/** Index cutaways by the words actually spoken around them. No generated claims or outside footage. */
export function indexEpisodeVisuals(spans: readonly VisualSpan[], transcript: readonly TimedSpeechCue[],
  offset: number, clipStart: number, clipEnd: number) {
  const avoid = new Set('everything anything something another number first second third point important different think people really right world because person literally every would could should using said then also more want talk tell going know provides none side move'.split(' '));
  const words = transcript.filter(c => spans.some(s => c.endSec >= s.start + offset - 0.5 && c.startSec <= s.end + offset))
    .flatMap(timedWords);
  return spans.flatMap((span, index) => {
    const { start, end, motion } = span;
    if (![start,end,motion].every(Number.isFinite) || end - start < 1.2 || start < 0 ||
        (start + offset < clipEnd && end + offset > clipStart)) return [];
    const local = words.filter(w => w.startSec >= start + offset - 0.45 && w.startSec < end + offset);
    const keys = local.map(w => keywordsOf(w.text).find(k => !avoid.has(k) && !weak.has(k)));
    const tags = [...new Set(keys.flatMap((k,i) => !k ? [] :
      keys[i+1] ? [k, k + ' ' + keys[i+1]] : [k]))];
    if (!tags.length) return [];
    const anchors = new Map<string, number>();
    for (const tag of tags) {
      const word = local[keys.indexOf(tag.split(' ')[0])];
      if (word) anchors.set(tag, Math.max(start + 0.1, Math.min(end - 0.15, word.startSec - offset + 0.48)));
    }
    return [{ id: 'source-' + index, tags, anchors, still: motion < 7 || end - start < 2, start, end }];
  });
}

/** Exact contiguous phrases, including phrases crossing recognition cue boundaries. */
export function planContextPanels(cues: readonly TimedSpeechCue[], assets: readonly ContextAsset[],
  duration: number, limit = 3): ContextMatch[] {
  if (duration < 8 || limit <= 0) return [];
  const words = cues.flatMap(timedWords).flatMap(w => tokens(w.text).map(text => ({ ...w, text })));
  const candidates: (ContextMatch & { score: number })[] = [];
  for (const asset of assets) {
    for (const tag of asset.tags) {
      const parts = tokens(tag);
      if (!parts.length || (parts.length === 1 && (parts[0]!.length < 3 || weak.has(parts[0]!)))) continue;
      for (let i = 0; i < words.length; i++) {
        const word = words[i]!;
        if (word.startSec < 3.6 || word.startSec > duration - 3.2 || word.text !== parts[0]) continue;
        if (!parts.every((part, j) => words[i + j]?.text === part &&
          (!j || words[i + j]!.startSec - words[i + j - 1]!.endSec < 0.5))) continue;
        const atSec = Math.round((word.startSec - 0.18) * 100) / 100;
        candidates.push({ assetId: asset.id, label: tag, still: asset.still, atSec,
          durationSec: Math.min(asset.still ? 3.1 : 3.6, duration - atSec - 1.3),
          score: parts.length * 10 + Math.min(tag.length, 20) / 10 });
      }
    }
  }
  const result: ContextMatch[] = [];
  while (result.length < Math.min(3, limit)) {
    const score = (m: typeof candidates[number]) => m.score + (result.some(r => r.still === m.still) ? 0 : 4);
    const best = candidates.filter(m => !result.some(r => r.assetId === m.assetId ||
      r.label.toLowerCase() === m.label.toLowerCase() || Math.abs(r.atSec - m.atSec) < 5))
      .sort((a,b) => score(b) - score(a) || a.atSec - b.atSec || a.assetId.localeCompare(b.assetId))[0];
    if (!best) break;
    const { assetId, atSec, durationSec, label, still } = best;
    result.push({ assetId, atSec, durationSec, label, still });
  }
  return result.sort((a,b) => a.atSec - b.atSec);
}

export function contextSound(base: readonly SfxCue[], panels: readonly ContextPanel[]): SfxCue[] {
  const keep = base.filter(c => !panels.some(p => Math.abs(p.atSec - c.atSec) < 0.6));
  return [...keep, ...panels.map((p): SfxCue => ({
    atSec: p.atSec - (p.still ? 0.12 : 0.23), preset: p.still ? 'SWIPE' : 'WHOOSH', gainDb: -16,
  }))].sort((a,b) => a.atSec - b.atSec);
}
