import { describe, expect, it } from 'vitest';
import { DEFAULT_EDITING_STYLE_SPEC } from '@clip-network/shared';
import { parseLoudnessLog, planCheckFixes, reviewMusicLevel, scoreViralPotential, type EditCheck } from '@clip-network/clip-engine';

describe('music level under the voice', () => {
  it('reads the last integrated loudness of a meter file, and nothing from a silent or missing one', () => {
    expect(parseLoudnessLog('frame:0 pts:0\nlavfi.r128.I=-70.000\nframe:1\nlavfi.r128.I=-24.512\nframe:2\nlavfi.r128.I=-23.900\n')).toBe(-23.9);
    expect(parseLoudnessLog('frame:0\nlavfi.r128.I=-70.000\n')).toBeNull();
    expect(parseLoudnessLog('')).toBeNull();
  });

  it('passes a bed well under the voice and flags one that competes with it', () => {
    expect(reviewMusicLevel({ voiceLufs: -16, musicLufs: -30.4 })).toMatchObject({ id: 'MUSIC_LEVEL', ok: true, value: 14.4 });
    expect(reviewMusicLevel({ voiceLufs: -16, musicLufs: -20 })).toMatchObject({ ok: false, value: 4 });
    expect(reviewMusicLevel({ voiceLufs: -16, musicLufs: null })).toBeNull();
  });

  it('lets a loud bed lower the sound factor, and says there is no bed when there is none', () => {
    const loud: EditCheck = { id: 'LOUDNESS', ok: true, detail: '', value: -14 };
    const sound = (checks: EditCheck[]) => scoreViralPotential({ durationSec: 30, moment: null, checks, wordCount: null })
      .factors.find((factor) => factor.id === 'SOUND')!;
    expect(sound([loud])).toMatchObject({ score: 100, evidence: expect.stringContaining('no music bed') });
    expect(sound([loud, reviewMusicLevel({ voiceLufs: -16, musicLufs: -20 })!]).score).toBe(52);
    expect(sound([loud, reviewMusicLevel({ voiceLufs: -16, musicLufs: -30 })!]).score).toBe(100);
  });

  it('turns the music down by what the gap lacks in the fix', () => {
    const style = structuredClone(DEFAULT_EDITING_STYLE_SPEC);
    style.audio.musicVolumeDb = -14;
    const plan = planCheckFixes({
      checks: [reviewMusicLevel({ voiceLufs: -16, musicLufs: -20 })!], clipDurationSec: 30, finishedDurationSec: 30,
      parts: null, transitionSec: 0, cuts: [], style, gameplay: false,
    });
    expect(plan.edits.style?.audio.musicVolumeDb).toBe(-20);
    expect(plan.fixes).toEqual([{ id: 'MUSIC_LEVEL', change: 'Turn the music down 6 dB.' }]);
  });
});
