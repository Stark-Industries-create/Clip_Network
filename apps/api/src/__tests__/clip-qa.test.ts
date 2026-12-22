import { execFileSync } from 'node:child_process';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import {
  assessClipQa, parseBlackDetect, parseEbur128Summary, parseSilenceDetect, QA_THRESHOLDS, runClipQa, wordErrorRate,
  type ClipQaMeasurements,
} from '../engines/editing/clip-qa.js';

let hasFfmpeg = true;
try { execFileSync('ffmpeg', ['-version'], { stdio: 'ignore' }); } catch { hasFfmpeg = false; }

const SAMPLE_STDERR = `Input #0, mov,mp4,m4a,3gp,3g2,mj2, from 'clip.mp4':
  Duration: 00:00:12.00, start: 0.000000, bitrate: 1200 kb/s
[Parsed_silencedetect_0 @ 000001ede9c2c0c0] silence_start: 0
[Parsed_silencedetect_0 @ 000001ede9c2c0c0] silence_end: 1.000042 | silence_duration: 1.000042
[Parsed_ebur128_1 @ 000001ede9c2c1c0] t: 0.1       TARGET:-23 LUFS    M: -70.0 S:-120.7     I: -70.0 LUFS       LRA:   0.0 LU  FTPK: -inf dBFS  TPK: -inf dBFS
[blackdetect @ 0x55d1c0] black_start:0 black_end:1.2 black_duration:1.2
[Parsed_silencedetect_0 @ 000001ede9c2c0c0] silence_start: 5.5
[Parsed_silencedetect_0 @ 000001ede9c2c0c0] silence_end: 9.1 | silence_duration: 3.6
[blackdetect @ 0x55d1c0] black_start:6.4 black_end:7.9 black_duration:1.5
[Parsed_silencedetect_0 @ 000001ede9c2c0c0] silence_start: 10.2
[Parsed_ebur128_1 @ 000001ede9c2c1c0] Summary:

  Integrated loudness:
    I:         -16.3 LUFS
    Threshold: -26.4 LUFS

  Loudness range:
    LRA:         5.2 LU
    Threshold: -36.5 LUFS
    LRA low:   -19.6 LUFS
    LRA high:  -14.4 LUFS

  True peak:
    Peak:       -1.1 dBFS
[out#0/null @ 000001ede7b91a00] video:50KiB audio:375KiB subtitle:0KiB other streams:0KiB global headers:0KiB muxing overhead: unknown
`;

const clean: ClipQaMeasurements = {
  durationSec: 30,
  black: [],
  silence: [],
  loudness: { integratedLufs: -14, loudnessRangeLu: 4, truePeakDbtp: -1.5 },
  captionWer: null,
};
const codes = (measurements: Partial<ClipQaMeasurements>) => assessClipQa({ ...clean, ...measurements }).map((issue) => issue.code);

describe('Clip QA parsers', () => {
  it('read black spans', () => {
    expect(parseBlackDetect(SAMPLE_STDERR)).toEqual([
      { startSec: 0, endSec: 1.2, durationSec: 1.2 },
      { startSec: 6.4, endSec: 7.9, durationSec: 1.5 },
    ]);
    expect(parseBlackDetect('nothing here')).toEqual([]);
  });

  it('read silent spans and run an unterminated silence to the clip end', () => {
    expect(parseSilenceDetect(SAMPLE_STDERR, 12)).toEqual([
      { startSec: 0, endSec: 1.000042, durationSec: 1 },
      { startSec: 5.5, endSec: 9.1, durationSec: 3.6 },
      { startSec: 10.2, endSec: 12, durationSec: 1.8 },
    ]);
  });

  it('read the final ebur128 summary, not the per-frame lines', () => {
    expect(parseEbur128Summary(SAMPLE_STDERR)).toEqual({ integratedLufs: -16.3, loudnessRangeLu: 5.2, truePeakDbtp: -1.1 });
    expect(parseEbur128Summary('no summary')).toEqual({ integratedLufs: null, loudnessRangeLu: null, truePeakDbtp: null });
    expect(parseEbur128Summary('Summary:\n I: -70.0 LUFS\n LRA: 0.0 LU\n True peak:\n Peak: -inf dBFS').truePeakDbtp).toBeNull();
  });
});

describe('Word error rate', () => {
  it('is 0 for identical text, ignoring case and punctuation', () => {
    expect(wordErrorRate('Hello, world!', 'hello world')).toBe(0);
  });
  it('counts one substitution', () => {
    expect(wordErrorRate('the quick brown fox', 'the quick red fox')).toBe(0.25);
  });
  it('keeps Devanagari vowel signs inside their words', () => {
    expect(wordErrorRate('नमस्ते दुनिया', 'नमस्ते दुनिया।')).toBe(0);
    expect(wordErrorRate('मेरो नाम राम हो', 'मेरो नाम श्याम हो')).toBe(0.25);
  });
  it('handles empty text', () => {
    expect(wordErrorRate('', '')).toBe(0);
    expect(wordErrorRate('', 'extra words')).toBe(1);
    expect(wordErrorRate('two words', '')).toBe(1);
  });
});

describe('Clip QA assessment', () => {
  it('passes a clean clip', () => {
    expect(assessClipQa(clean)).toEqual([]);
  });

  it('flag black at the start and elsewhere', () => {
    expect(codes({ black: [{ startSec: 0, endSec: 0.4, durationSec: 0.4 }] })).toEqual(['BLACK_START']);
    expect(codes({ black: [{ startSec: 0, endSec: 0.2, durationSec: 0.2 }] })).toEqual([]);
    expect(codes({ black: [{ startSec: 10, endSec: 11.2, durationSec: 1.2 }] })).toEqual(['BLACK_SEGMENT']);
    expect(codes({ black: [{ startSec: 10, endSec: 10.5, durationSec: 0.5 }] })).toEqual([]);
    expect(assessClipQa({ ...clean, black: [{ startSec: 0, endSec: 1, durationSec: 1 }] })[0])
      .toEqual({ code: 'BLACK_START', severity: 'FIX', message: 'The clip opens on a black frame.' });
  });

  it('flag silence at the start, at the end and long silence in the middle', () => {
    expect(codes({ silence: [{ startSec: 0.1, endSec: 1.3, durationSec: 1.2 }] })).toEqual(['SILENT_START']);
    expect(codes({ silence: [{ startSec: 28, endSec: 30, durationSec: 2 }] })).toEqual(['SILENT_END']);
    expect(codes({ silence: [{ startSec: 29, endSec: 30, durationSec: 1 }] })).toEqual([]);
    expect(codes({ silence: [{ startSec: 10, endSec: 13.5, durationSec: 3.5 }] })).toEqual(['LONG_SILENCE']);
    expect(codes({ silence: [{ startSec: 10, endSec: 12, durationSec: 2 }] })).toEqual([]);
    expect(assessClipQa({ ...clean, silence: [{ startSec: 10, endSec: 14, durationSec: 4 }] })[0]!.severity).toBe('REVIEW');
  });

  it('flag loudness and clipping', () => {
    expect(codes({ loudness: { integratedLufs: -30, loudnessRangeLu: 3, truePeakDbtp: -6 } })).toEqual(['TOO_QUIET']);
    expect(codes({ loudness: { integratedLufs: -6, loudnessRangeLu: 3, truePeakDbtp: -0.5 } })).toEqual(['TOO_LOUD']);
    expect(codes({ loudness: { integratedLufs: -14, loudnessRangeLu: 3, truePeakDbtp: 0.4 } })).toEqual(['CLIPPING']);
    expect(codes({ loudness: { integratedLufs: null, loudnessRangeLu: null, truePeakDbtp: null } })).toEqual([]);
  });

  it('flag captions that differ from the transcript for review', () => {
    expect(assessClipQa({ ...clean, captionWer: 0.5 })).toEqual([
      { code: 'CAPTION_MISMATCH', severity: 'REVIEW', message: 'The captions differ from the transcript (50% of words).' },
    ]);
    expect(codes({ captionWer: 0.3 })).toEqual([]);
  });

  it('accept custom thresholds', () => {
    expect(assessClipQa({ ...clean, captionWer: 0.2 }, { ...QA_THRESHOLDS, maxCaptionWer: 0.1 }).map((issue) => issue.code))
      .toEqual(['CAPTION_MISMATCH']);
  });
});

describe('Clip QA on a real file', () => {
  it.skipIf(!hasFfmpeg)('find the black, silent opening of a rendered clip', async () => {
    const directory = mkdtempSync(join(tmpdir(), 'clip-network-qa-test-'));
    try {
      const file = join(directory, 'clip.mp4');
      // 1 s of black and silence, then 3 s of red with a tone.
      execFileSync('ffmpeg', ['-y', '-v', 'error',
        '-f', 'lavfi', '-i', 'color=c=black:s=320x240:r=30:d=1', '-f', 'lavfi', '-i', 'color=c=red:s=320x240:r=30:d=3',
        '-f', 'lavfi', '-i', 'anullsrc=r=48000:cl=mono', '-f', 'lavfi', '-i', 'sine=frequency=440:duration=3:sample_rate=48000',
        '-filter_complex', '[0:v][1:v]concat=n=2:v=1:a=0[v];[2:a]atrim=0:1[s];[s][3:a]concat=n=2:v=0:a=1[a]',
        '-map', '[v]', '-map', '[a]', '-c:v', 'libx264', '-preset', 'ultrafast', '-c:a', 'aac', file]);
      const { measurements, issues } = await runClipQa(file, {
        durationSec: 4, referenceText: 'one two three four', captionText: 'one two three four', ffmpegPath: 'ffmpeg',
      });
      expect(measurements.black[0]).toMatchObject({ startSec: 0 });
      expect(measurements.black[0]!.durationSec).toBeCloseTo(1, 1);
      expect(measurements.silence[0]!.startSec).toBe(0);
      expect(measurements.loudness.integratedLufs).toBeLessThan(-10);
      expect(measurements.loudness.truePeakDbtp).toBeLessThan(0);
      expect(measurements.captionWer).toBe(0);
      expect(issues.map((issue) => issue.code)).toEqual(expect.arrayContaining(['BLACK_START', 'SILENT_START']));
      expect(issues.map((issue) => issue.code)).not.toContain('CLIPPING');

      // A moment picked for its loud reactions has no transcript yet, so there is nothing to compare captions with.
      const noTranscript = await runClipQa(file, { durationSec: 4, referenceText: ' ', captionText: 'she said it', ffmpegPath: 'ffmpeg' });
      expect(noTranscript.measurements.captionWer).toBeNull();
      expect(noTranscript.issues.map((issue) => issue.code)).not.toContain('CAPTION_MISMATCH');
      const wrongWords = await runClipQa(file, { durationSec: 4, referenceText: 'one two three four', captionText: 'she said it', ffmpegPath: 'ffmpeg' });
      expect(wrongWords.issues.map((issue) => issue.code)).toContain('CAPTION_MISMATCH');

      await expect(runClipQa(join(directory, 'missing.mp4'), { durationSec: 4 })).rejects.toThrow(/missing\.mp4/);
      await expect(runClipQa(join(directory, 'missing.mp4'), { durationSec: 4 })).rejects.not.toThrow(directory);
    } finally {
      rmSync(directory, { recursive: true, force: true });
    }
  }, 60_000);
});
