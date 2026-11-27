import { execFileSync } from 'node:child_process';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { planSoundDesign, progressBarFilterParts } from '@clip-network/clip-engine';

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

  it('keeps it to two of the strongest kinds when subtle', () => {
    const cues = planSoundDesign({ cues: talk, durationSec, keywords: ['record'], loudMoments: [6.85], punchIns: [14.2], profile: 'SUBTLE' });
    expect(cues.length).toBeLessThanOrEqual(2);
    expect(cues.every((c) => ['BOOM', 'POP', 'WHOOSH'].includes(c.preset))).toBe(true);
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

  it('fills a quarter, half and three quarters of the width at those points of the clip', () => {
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
