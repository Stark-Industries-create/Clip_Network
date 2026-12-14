import { describe, expect, it } from 'vitest';
import {
  captionsInUnsafeBands, reviewFinishedRender, scoreViralPotential, VERTICAL_FRAME, type EditCheck,
} from '@clip-network/clip-engine';
import { parseBboxFrames, parseFreezeDetect } from '../engines/editing/clip-qa.js';

const quiet = { durationSec: 30, frame: VERTICAL_FRAME, black: [], freeze: [], captionBoxes: null };
const byId = (checks: EditCheck[]) => Object.fromEntries(checks.map((check) => [check.id, check]));

describe('reviewFinishedRender', () => {
  it('passes a clip at the house loudness with no dead picture', () => {
    const checks = byId(reviewFinishedRender({ ...quiet, loudness: { integratedLufs: -14.2, truePeakDbtp: -1.6 } }));
    expect(checks.LOUDNESS).toMatchObject({ ok: true, value: -14.2, detail: 'Loudness -14.2 LUFS, true peak -1.6 dBTP.' });
    expect(checks.DEAD_PICTURE).toMatchObject({ ok: true, value: 0 });
    expect(checks.SAFE_ZONE).toBeUndefined();
  });

  it('flags quiet audio, peaks that distort and silence', () => {
    expect(byId(reviewFinishedRender({ ...quiet, loudness: { integratedLufs: -20, truePeakDbtp: -3 } })).LOUDNESS)
      .toMatchObject({ ok: false, value: -20 });
    expect(byId(reviewFinishedRender({ ...quiet, loudness: { integratedLufs: -14, truePeakDbtp: 0.4 } })).LOUDNESS!.detail)
      .toContain('Peaks may distort');
    expect(byId(reviewFinishedRender({ ...quiet, loudness: { integratedLufs: null, truePeakDbtp: null } })).LOUDNESS)
      .toMatchObject({ ok: false, detail: 'No measurable sound in the finished clip.' });
  });

  it('reports the longest black or frozen stretch with its time, and ignores a short hold', () => {
    const loudness = { integratedLufs: -14, truePeakDbtp: -2 };
    const dead = byId(reviewFinishedRender({
      ...quiet, loudness,
      black: [{ startSec: 10, endSec: 10.5, durationSec: 0.5 }],
      freeze: [{ startSec: 3, endSec: 4.5, durationSec: 1.5 }, { startSec: 20, endSec: 23.2, durationSec: 3.2 }],
    })).DEAD_PICTURE;
    expect(dead).toMatchObject({ ok: false, value: 3.2, atSec: 20, detail: 'The picture freezes for 3.2 s at 0:20.' });
    const { freeze: _unused, ...noFreeze } = quiet;
    const unmeasured = byId(reviewFinishedRender({ ...noFreeze, loudness })).DEAD_PICTURE;
    expect(unmeasured!.detail).toBe('No black picture. Frozen picture was not measured.');
  });

  it('flags captions drawn in the Shorts player bottom band and passes captions above it', () => {
    const loudness = { integratedLufs: -14, truePeakDbtp: -2 };
    const low = [1, 1.5, 2].map((atSec) => ({ atSec, x1: 400, x2: 680, y1: 1561, y2: 1599 }));
    const high = [1, 1.5].map((atSec) => ({ atSec, x1: 400, x2: 680, y1: 1300, y2: 1400 }));
    expect(captionsInUnsafeBands(low, VERTICAL_FRAME)).toHaveLength(3);
    expect(byId(reviewFinishedRender({ ...quiet, loudness, captionBoxes: low })).SAFE_ZONE).toMatchObject({
      ok: false, value: 1.5, atSec: 1,
      detail: 'Captions sit under the Shorts title and channel name for about 1.5 s, from 0:01. Move them up a little.',
    });
    expect(byId(reviewFinishedRender({ ...quiet, loudness, captionBoxes: high })).SAFE_ZONE).toMatchObject({ ok: true, value: 0 });
    expect(byId(reviewFinishedRender({ ...quiet, loudness, captionBoxes: [{ atSec: 0, x1: 300, x2: 700, y1: 90, y2: 160 }] })).SAFE_ZONE!.detail)
      .toContain('under the Shorts top bar');
  });
});

describe('finished-render parsers', () => {
  it('reads freeze spans, closing one still open at the end', () => {
    const stderr = [
      '[freezedetect @ 0x1] lavfi.freezedetect.freeze_start: 2.5',
      '[freezedetect @ 0x1] lavfi.freezedetect.freeze_duration: 3',
      '[freezedetect @ 0x1] lavfi.freezedetect.freeze_end: 5.5',
      '[freezedetect @ 0x1] lavfi.freezedetect.freeze_start: 27',
    ].join('\n');
    expect(parseFreezeDetect(stderr, 30)).toEqual([
      { startSec: 2.5, endSec: 5.5, durationSec: 3 }, { startSec: 27, endSec: 30, durationSec: 3 },
    ]);
  });

  it('reads bbox frames and skips empty boxes', () => {
    const stderr = [
      '[Parsed_bbox_1 @ 0000] n:0 pts:0 pts_time:0 x1:482 x2:596 y1:1561 y2:1599 w:115 h:39 crop=115:39:482:1561',
      '[Parsed_bbox_1 @ 0000] n:3 pts:3 pts_time:1.5 x1:474 x2:605 y1:1561 y2:1599 w:132 h:39 crop=132:39:474:1561',
      '[Parsed_bbox_1 @ 0000] n:4 pts:4 pts_time:2 x1:10 x2:5 y1:20 y2:10 w:-4 h:-9',
    ].join('\n');
    expect(parseBboxFrames(stderr)).toEqual([
      { atSec: 0, x1: 482, x2: 596, y1: 1561, y2: 1599 }, { atSec: 1.5, x1: 474, x2: 605, y1: 1561, y2: 1599 },
    ]);
  });
});

describe('viral score from finished-render checks', () => {
  const plan: EditCheck[] = [
    { id: 'HOOK', ok: true, detail: '', value: 0.1, atSec: 0 },
    { id: 'FRAMING', ok: true, detail: '', value: 0 },
    { id: 'VISUAL_CHANGE', ok: true, detail: '', value: 3, atSec: 4 },
    { id: 'ENDING', ok: true, detail: '', value: 1, atSec: 29 },
    { id: 'CAPTION_PACE', ok: true, detail: '', value: 4 },
  ];
  const input = (extra: EditCheck[]) => ({ durationSec: 30, moment: null, checks: [...plan, ...extra], wordCount: 90 });
  const factor = (extra: EditCheck[], id: string) => scoreViralPotential(input(extra)).factors.find((f) => f.id === id)!;

  it('measures sound from loudness instead of leaving it missing', () => {
    expect(factor([], 'SOUND')).toMatchObject({ source: 'MISSING', score: null });
    expect(factor([{ id: 'LOUDNESS', ok: true, detail: '', value: -14.2 }], 'SOUND')).toMatchObject({ source: 'MEASURED', score: 100 });
    expect(factor([{ id: 'LOUDNESS', ok: false, detail: '', value: -20 }], 'SOUND').score).toBe(25);
    expect(factor([{ id: 'LOUDNESS', ok: false, detail: 'peaks', value: -14 }], 'SOUND').score).toBe(60);
  });

  it('marks down captions under the player title and a frozen picture, with timed weak spots', () => {
    const score = scoreViralPotential(input([
      { id: 'SAFE_ZONE', ok: false, detail: 'Captions sit under the Shorts title.', value: 12, atSec: 2 },
      { id: 'DEAD_PICTURE', ok: false, detail: 'The picture freezes for 3.0 s at 0:20.', value: 3, atSec: 20 },
    ]));
    expect(score.factors.find((f) => f.id === 'CAPTIONS')!.score).toBe(70);
    expect(score.weaknesses).toEqual(expect.arrayContaining([
      { factor: 'CAPTIONS', atSec: 2, detail: 'Captions sit under the Shorts title.' },
      { factor: 'VISUAL', atSec: 20, detail: 'The picture freezes for 3.0 s at 0:20.' },
    ]));
  });
});
