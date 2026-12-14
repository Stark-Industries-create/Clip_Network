import { describe, expect, it } from 'vitest';
import { mapRetentionRisk } from '@clip-network/clip-engine';

/** One cue per word, `perSec` words a second from `from` to `to`. */
function words(from: number, to: number, perSec = 3) {
  const cues = [];
  for (let t = from; t < to - 1e-9; t += 1 / perSec) cues.push({ startSec: t, endSec: t + 0.9 / perSec, text: 'word' });
  return cues;
}

describe('mapRetentionRisk', () => {
  it('keeps a lively clip quiet: steady speech and a picture change every few seconds', () => {
    const risk = mapRetentionRisk({ durationSec: 12, finishedCues: words(0.1, 11.6), visualChanges: [3, 6, 9] });
    expect(risk.bins).toHaveLength(12);
    expect(risk.moments).toEqual([]);
    expect(Math.max(...risk.bins)).toBeLessThan(50);
  });

  it('marks a late first word as the riskiest opening', () => {
    const risk = mapRetentionRisk({ durationSec: 10, finishedCues: words(2.5, 9.5), visualChanges: [3, 6] });
    expect(risk.moments[0]).toMatchObject({ startSec: 0, endSec: 2, level: 'MEDIUM', reasons: ['LATE_START'] });
  });

  it('finds a pause in the middle and a long still picture, and a tail after the last word', () => {
    const cues = [...words(0, 6), ...words(10, 16)];
    const risk = mapRetentionRisk({ durationSec: 20, finishedCues: cues, visualChanges: [], silence: [{ startSec: 6.2, endSec: 9.8 }] });
    const pause = risk.moments.find((moment) => moment.startSec <= 7 && moment.endSec >= 9);
    expect(pause?.reasons).toEqual(expect.arrayContaining(['NO_SPEECH', 'SILENCE', 'STILL_PICTURE']));
    expect(pause?.level).toBe('HIGH');
    expect(risk.moments.at(-1)).toMatchObject({ endSec: 20, level: 'HIGH' });
    expect(risk.moments.at(-1)!.reasons).toContain('AFTER_LAST_WORD');
  });

  it('flags measured black or frozen picture even with speech over it', () => {
    const risk = mapRetentionRisk({
      durationSec: 8, finishedCues: words(0, 8), visualChanges: [2, 4, 6], deadPicture: [{ startSec: 3, endSec: 4.5 }],
    });
    expect(risk.moments).toEqual([{ startSec: 3, endSec: 5, level: 'MEDIUM', reasons: ['DEAD_PICTURE'] }]);
  });

  it('judges only the picture without timed words, and rounds the last partial second up', () => {
    const risk = mapRetentionRisk({ durationSec: 9.4, finishedCues: null, visualChanges: [] });
    expect(risk.bins).toHaveLength(10);
    expect(risk.bins.slice(0, 4).every((bin) => bin === 0)).toBe(true);
    expect(risk.bins.at(-1)).toBe(31);
    expect(risk.moments.every((moment) => moment.reasons.every((reason) => reason === 'STILL_PICTURE'))).toBe(true);
  });
});
