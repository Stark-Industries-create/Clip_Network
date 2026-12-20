import { describe, expect, it } from 'vitest';
import { builtInEditingStyle, EditingStyleSpecSchema } from '@clip-network/shared';
import { buildTemplateAss } from '../edit-plan.js';
import { redPodcastShots, redPodcastSound } from '../studio-scenes.js';

const input = {
  title: 'Growing food in space', creatorName: 'NASA', durationSec: 10,
  beats: [{ kind: 'PEAK' as const, text: 'grow our own nutrition.', startSec: 4, endSec: 7 }],
  speech: [{ text: 'nutrition.', startSec: 6, endSec: 7 }],
};
const pulse = builtInEditingStyle('builtin:studio-pulse')!.spec.templates!;

describe('studio arrangements', () => {
  it('uses the same edit points for wide shots and effects', () => {
    const shots = [{ start: 0, end: 14, center: 0.3 }];
    expect(redPodcastShots(shots, 14, 8)).toEqual([
      { start: 3.15, end: 8, center: 0.3 }, { start: 9.35, end: 14, center: 0.3 },
    ]);
    expect(redPodcastSound(14, 8).map(c => c.atSec)).toEqual([0.36, 2.99, 8]);
    expect(redPodcastSound(5)).toEqual([]);
    expect(redPodcastShots([], 14, 8)).toEqual([]);
  });
  it('keeps channel attribution distinct from the speaker', () => {
    const red = EditingStyleSpecSchema.parse(builtInEditingStyle('builtin:studio-red')!.spec);
    expect(red.audio.pulseScore).toBe(true);
    expect(buildTemplateAss(red.templates, input)).toContain('CHANNEL');
    expect(buildTemplateAss(red.templates, { ...input, durationSec: 5 })).toBeNull();
  });
  it.each(['ink', 'pulse', 'air'])('validates and renders %s', id => {
    const spec = EditingStyleSpecSchema.parse(builtInEditingStyle('builtin:studio-' + id)!.spec);
    const result = buildTemplateAss(spec.templates, input)!;
    expect(result).toMatch(/growing food/i);
    expect(result).toMatch(/nutrition/i);
    expect(result).toContain('NASA');
    expect(result).not.toMatch(/NaN|undefined/);
  });
  it('anchors the full card to speech and skips it without a peak', () => {
    expect(buildTemplateAss(pulse, input)).toContain('0:00:06.00,0:00:07.00');
    expect(buildTemplateAss(pulse, { ...input, beats: [] })).not.toContain('NUTRITION');
  });
  it('preserves old styles, alternate frames and manual overlays', () => {
    expect(buildTemplateAss(undefined, input)).toBeNull();
    expect(buildTemplateAss(pulse, input, { width: 1920, height: 1080 })).toBeNull();
    expect(buildTemplateAss(pulse, { ...input, captionPosition: 'TOP' })).toBeNull();
    expect(buildTemplateAss({ ...pulse, hookTitle: true }, input)).not.toContain('NUTRITION');
  });
  it('keeps titles clear of the seam and removes ASS commands', () => {
    const ass = buildTemplateAss(pulse, { ...input, seamCaptions: true, creatorName: '{\\pos(1,2)}' })!;
    expect(ass).toContain('pos(540,630)');
    expect(ass).not.toContain('\\pos(1,2)');
  });
  it('reserves the centre and keeps a repeated keyword with its phrase', () => {
    const ass = buildTemplateAss(pulse, { ...input, beats: [
      { kind: 'PEAK', startSec: 4, endSec: 7, text: 'And people buy from people.' },
    ] })!;
    expect(ass).toContain('pos(540,270)');
    expect(ass).toContain('PEOPLE BUY FROM');
  });
});
