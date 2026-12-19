import { execFileSync } from 'node:child_process';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { planSoundDesign, progressBarFilterParts, stickerFilterParts } from '@clip-network/clip-engine';

const hasFfmpeg = (() => {
  try { execFileSync('ffmpeg', ['-version'], { stdio: 'ignore' }); return true; } catch { return false; }
})();

/** Lines of `length` seconds with `gap` seconds of silence between them, from `at`. */
function lines(texts: string[], at = 1, length = 2.5, gap = 0.8) {
  return texts.map((text, i) => ({ startSec: at + i * (length + gap), endSec: at + i * (length + gap) + length, text }));
}

describe('Sound design', () => {
  const talk = lines([
    'We tested the new engine today.',
    'It ran for 90.',
    'Then it shook the whole stand.',
    'Nobody expected that.',
    'And that is the record.',
  ]);
  const durationSec = 18;
  const overlapsSpeech = (at: number, length: number) => talk.some((c) => c.startSec < at + length && c.endSec > at);
  const LENGTH: Record<string, number> = { POP: 0.14, WHOOSH: 0.35, BOOM: 0.65, CHIME: 0.45, RISER: 1.2 };

  it('places effects in pauses only, three seconds apart, at most five', () => {
    const cues = planSoundDesign({
      cues: talk, durationSec, keywords: ['record'], loudMoments: [6.85], punchIns: [7.6, 14.2], profile: 'PUNCHY',
    });
    expect(cues.length).toBeGreaterThan(0);
    expect(cues.length).toBeLessThanOrEqual(5);
    for (const cue of cues) {
      if (cue.preset !== 'RISER') expect(overlapsSpeech(cue.atSec, LENGTH[cue.preset]!)).toBe(false);
    }
    for (let i = 1; i < cues.length; i++) expect(cues[i]!.atSec - cues[i - 1]!.atSec).toBeGreaterThanOrEqual(3);
    expect(cues.map((c) => c.preset)).toContain('POP');
    // "It ran for 90." ends on a number: a chime may follow it, but the boom on the loud moment wins nearby.
    expect(cues.some((c) => c.preset === 'BOOM')).toBe(true);
  });

  it('drops a loud moment that falls on a word', () => {
    const cues = planSoundDesign({ cues: talk, durationSec, loudMoments: [talk[1]!.startSec + 0.5], profile: 'PUNCHY' });
    expect(cues.some((c) => c.preset === 'BOOM')).toBe(false);
  });

  it('keeps it to three of the quieter kinds when subtle', () => {
    const cues = planSoundDesign({ cues: talk, durationSec, keywords: ['record'], loudMoments: [6.85], punchIns: [14.2], profile: 'SUBTLE' });
    expect(cues.length).toBeLessThanOrEqual(3);
    expect(cues.every((c) => ['BOOM', 'POP', 'WHOOSH', 'CASH', 'SWIPE'].includes(c.preset))).toBe(true);
  });

  it('gives what appears on screen its own sound, even under speech', () => {
    const cues = planSoundDesign({ cues: talk, durationSec, profile: 'PUNCHY', events: [
      { kind: 'MONEY', atSec: 4.5 }, { kind: 'CARD', atSec: 11 }, { kind: 'CUTAWAY', atSec: 12.2 },
    ] });
    // The clink lands on the number, inside a spoken line; the swipe and whoosh lead what they bring in.
    expect(cues).toContainEqual({ preset: 'CASH', atSec: 4.5, gainDb: -14 });
    expect(cues).toContainEqual({ preset: 'SWIPE', atSec: 10.88, gainDb: -16 });
    // Sounds of the picture may sit close together (here 1.07 s apart).
    expect(cues).toContainEqual({ preset: 'WHOOSH', atSec: 11.95, gainDb: -16 });
  });

  it('allows more effects in a longer clip, up to ten', () => {
    const long = lines(Array.from({ length: 20 }, (_, i) => `Line ${i} goes on here.`), 1, 2.2, 0.8);
    const events = Array.from({ length: 30 }, (_, i) => ({ kind: 'STICKER' as const, atSec: 1 + i * 2 }));
    expect(planSoundDesign({ cues: long, durationSec: 20, profile: 'PUNCHY', events }).length).toBe(5);
    expect(planSoundDesign({ cues: long, durationSec: 40, profile: 'PUNCHY', events }).length).toBe(9);
    expect(planSoundDesign({ cues: long, durationSec: 62, profile: 'PUNCHY', events }).length).toBe(10);
  });

  it('adds a quiet riser into a closing line that follows a pause', () => {
    const cues = planSoundDesign({ cues: talk, durationSec, profile: 'PUNCHY' });
    const riser = cues.find((c) => c.preset === 'RISER');
    expect(riser).toBeDefined();
    expect(riser!.atSec + 1.2).toBeLessThanOrEqual(talk.at(-1)!.startSec);
    expect(riser!.gainDb).toBe(-20);
  });
});

describe('Progress bar', () => {
  it('refuses colours that are not #RRGGBB', () => {
    expect(() => progressBarFilterParts('v', 'out', { position: 'TOP', color: 'red;drawtext', durationSec: 4 })).toThrow();
  });

  it.skipIf(!hasFfmpeg)('fills a quarter, half and three quarters of the width at those points of the clip', () => {
    const dir = mkdtempSync(join(tmpdir(), 'progress-bar-'));
    try {
      const graph = ['[0:v]null[v]', ...progressBarFilterParts('v', 'out', { position: 'BOTTOM', color: '#FFE600', durationSec: 4 })].join(';');
      execFileSync('ffmpeg', ['-v', 'error', '-y', '-f', 'lavfi', '-i', 'color=c=black:s=1080x1920:r=30:d=4',
        '-filter_complex', graph, '-map', '[out]', 'bar.mp4'], { cwd: dir });
      const lit = (at: number) => {
        const raw = execFileSync('ffmpeg', ['-v', 'error', '-ss', String(at), '-i', 'bar.mp4', '-frames:v', '1',
          '-vf', 'crop=1080:12:0:1908,scale=1080:1,format=gray', '-f', 'rawvideo', '-'], { cwd: dir });
        return [...raw].filter((v) => v > 100).length / 1080;
      };
      expect(lit(1)).toBeCloseTo(0.25, 1);
      expect(lit(2)).toBeCloseTo(0.5, 1);
      expect(lit(3)).toBeCloseTo(0.75, 1);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});

describe('Sound design for fast talkers', () => {
  it('still whooshes into a zoom with no pause before it, quieter, under the words', () => {
    const nonstop = [{ startSec: 0.5, endSec: 6, text: 'This keeps going without a single break at all' }, { startSec: 6.05, endSec: 12, text: 'And this is the big line.' }];
    const cues = planSoundDesign({ cues: nonstop, durationSec: 12, punchIns: [6.05], profile: 'PUNCHY' });
    expect(cues.find((c) => c.preset === 'WHOOSH')).toMatchObject({ atSec: 5.65, gainDb: -22 });
  });
});

describe('Emoji stickers', () => {
  it('picks emoji words as they are said, 2.5 s apart, at most four, never past the end', async () => {
    const { chooseStickers, emojiFor, STICKER_CODES } = await import('@clip-network/clip-engine');
    expect(emojiFor('FIRE!')).toBe('1f525');
    expect(emojiFor('table')).toBeNull();
    expect(STICKER_CODES).toHaveLength(16);
    const cue = (startSec: number, words: [string, number][]) => ({
      startSec, endSec: startSec + words.length * 0.5, text: words.map(([w]) => w).join(' '),
      words: words.map(([text, at]) => ({ text, startSec: at, endSec: at + 0.4 })),
    });
    const stickers = chooseStickers([
      cue(0, [['this', 0], ['is', 0.5], ['fire', 1.0]]),
      cue(2, [['money', 2.0], ['love', 4.0]]),
      cue(6, [['win', 6.0], ['crazy', 9.0], ['dead', 12.0], ['party', 14.8]]),
    ], 15);
    expect(stickers.map((s) => [s.code, s.atSec])).toEqual([['1f525', 1], ['2764', 4], ['1f92f', 9], ['1f480', 12]]);
    expect(stickers.every((s) => s.atSec + s.durationSec <= 15)).toBe(true);
  });

  it('leaves the plain symbols out of the captions when stickers are drawn', async () => {
    const { buildStyledAss } = await import('@clip-network/clip-engine');
    const { BUILT_IN_EDITING_STYLES } = await import('@clip-network/shared');
    const look = { ...BUILT_IN_EDITING_STYLES[0]!.spec.captions, emoji: true, animation: 'NONE' as const };
    const cues = [{ startSec: 0, endSec: 2, text: 'this is fire' }];
    expect(buildStyledAss(cues, look)).toContain('★');
    expect(buildStyledAss(cues, look, { stickers: true })).not.toContain('★');
  });

  it.skipIf(!hasFfmpeg)('draws a sticker for its moment only, popping up into place', () => {
    const dir = mkdtempSync(join(tmpdir(), 'sticker-'));
    try {
      execFileSync('ffmpeg', ['-v', 'error', '-y', '-f', 'lavfi', '-i', 'color=c=red:s=72x72', '-frames:v', '1', 'red.png'], { cwd: dir });
      const graph = ['[0:v]null[v]', ...stickerFilterParts('v', 'out', [{ file: 'red.png', atSec: 1, durationSec: 1, x: 455, y: 1250, sizePx: 170 }])].join(';');
      execFileSync('ffmpeg', ['-v', 'error', '-y', '-f', 'lavfi', '-i', 'color=c=black:s=1080x1920:r=30:d=3',
        '-filter_complex', graph, '-map', '[out]', 'st.mp4'], { cwd: dir });
      const redAt = (at: number) => {
        const raw = execFileSync('ffmpeg', ['-v', 'error', '-ss', String(at), '-i', 'st.mp4', '-frames:v', '1',
          '-vf', 'crop=10:10:535:1330,format=rgb24', '-f', 'rawvideo', '-'], { cwd: dir });
        return raw[0]! > 150 && raw[1]! < 80;
      };
      expect(redAt(0.5)).toBe(false);
      expect(redAt(1.5)).toBe(true);
      expect(redAt(2.5)).toBe(false);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
