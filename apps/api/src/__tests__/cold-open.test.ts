import { describe, expect, it } from 'vitest';
import {
  COLD_OPEN_MAX_SEC, COLD_OPEN_MIN_SEC, editedDuration, finishedOrder, planColdOpen, planEditTimeline, planStoryBeats,
  type TimedSpeechCue,
} from '@clip-network/clip-engine';
import { shotsOnTimeline, sourceSegments, textsOnTimeline } from '../engines/editing/render-clip.js';
import { buildFcpxml, buildSrt, buildTimelineXml, exportCut } from '../engines/editing/timeline-export.js';

/** A sentence said from `startSec`, its words spread evenly with short gaps between them. */
function said(startSec: number, endSec: number, text: string): TimedSpeechCue {
  const parts = text.split(' ');
  const step = (endSec - startSec) / parts.length;
  const round = (value: number) => Math.round(value * 1000) / 1000;
  return {
    startSec, endSec, text,
    words: parts.map((word, index) => ({ startSec: round(startSec + index * step), endSec: round(startSec + (index + 1) * step - 0.04), text: word })),
  };
}

// A 13-second clip: an opening, a lead-in, the line with the most weight, and a closing line.
const cues: TimedSpeechCue[] = [
  said(0.5, 2.5, 'So I tried the new build today.'),
  said(3.0, 5.5, 'Nobody expected what happened next.'),
  said(6.0, 9.0, 'It actually won the whole tournament!'),
  said(9.6, 12.0, 'And that is the whole story.'),
];
const base = { durationSec: 13, cues, transitionSec: 0 };
const words = (list: readonly TimedSpeechCue[]) => list.flatMap((cue) => cue.words ?? []);

describe('cold open', () => {
  it('is off unless asked for', () => {
    const plan = planEditTimeline(base)!;
    expect(plan.coldOpen).toBeNull();
    expect(plan.cut).toBe(false);
    expect(plan.segments).toEqual(plan.parts);
    expect(plan.durationSec).toBe(13);
    expect(plan.toFinished(6)).toBe(6);
  });

  it('repeats the peak line first, then plays the whole clip in order', () => {
    const peak = planStoryBeats(cues, 13).find((beat) => beat.kind === 'PEAK')!;
    expect(peak.text).toBe('It actually won the whole tournament!');
    const plan = planEditTimeline({ ...base, coldOpen: true })!;
    const teaser = plan.coldOpen!;
    expect(teaser).toHaveLength(1);
    const length = teaser[0]!.endSec - teaser[0]!.startSec;
    expect(length).toBeGreaterThanOrEqual(COLD_OPEN_MIN_SEC);
    expect(length).toBeLessThanOrEqual(COLD_OPEN_MAX_SEC);
    // It starts just before the peak line's first word and ends just after its last (the whole line fits).
    expect(teaser[0]!.startSec).toBeCloseTo(6 - 0.08, 3);
    expect(teaser[0]!.endSec).toBeCloseTo(8.96 + 0.12, 3);
    expect(plan.segments).toEqual([...teaser, { startSec: 0, endSec: 13 }]);
    expect(plan.bodyOffsetSec).toBeCloseTo(length, 3);
    expect(plan.durationSec).toBeCloseTo(13 + length, 3);
    // A clip time maps to its place in the clip, never the copy in front.
    expect(plan.toFinished(6.5)).toBeCloseTo(6.5 + length, 3);
    expect(plan.toFinished(0)).toBeCloseTo(length, 3);
  });

  it('shows the repeated words twice, word for word, and everything else once in order', () => {
    const plan = planEditTimeline({ ...base, coldOpen: true })!;
    const finished = words(plan.finishedCues!);
    const original = words(cues);
    const teaserWords = finished.filter((word) => word.startSec < plan.bodyOffsetSec);
    // The repeat is a run of the peak line's own words, unchanged.
    const at = original.findIndex((word) => word.text === teaserWords[0]!.text && word.startSec >= 6);
    expect(teaserWords.map((word) => word.text)).toEqual(original.slice(at, at + teaserWords.length).map((word) => word.text));
    expect(teaserWords[0]!.startSec).toBeCloseTo(0.08, 3);
    // After the repeat, every word once, in the original order and timing.
    const body = finished.slice(teaserWords.length);
    expect(body.map((word) => word.text)).toEqual(original.map((word) => word.text));
    body.forEach((word, index) => expect(word.startSec).toBeCloseTo(original[index]!.startSec + plan.bodyOffsetSec, 3));
    expect(plan.beats.find((beat) => beat.kind === 'PEAK')!.startSec).toBeCloseTo(6 + plan.bodyOffsetSec, 2);
  });

  it('ends a long peak line at a clause break or the limit, never past four seconds', () => {
    const long = [...cues.slice(0, 2), said(6.0, 11.5, 'It won, and then they handed me the biggest trophy ever made!'), said(12.0, 14.0, 'That was it really.')];
    const plan = planEditTimeline({ durationSec: 15, cues: long, coldOpen: true })!;
    const teaser = plan.coldOpen!;
    const length = teaser.reduce((sum, part) => sum + part.endSec - part.startSec, 0);
    expect(length).toBeLessThanOrEqual(COLD_OPEN_MAX_SEC + 0.001);
    expect(length).toBeGreaterThanOrEqual(COLD_OPEN_MIN_SEC);
    const teaserText = words(plan.finishedCues!).filter((word) => word.startSec < plan.bodyOffsetSec).map((word) => word.text);
    expect(teaserText[0]).toBe('It');
  });

  it('keeps the repeat inside the kept parts when pauses are cut, and plays every join the same way', () => {
    // Pause plan: the gap between sentences comes out, and so does a hesitation inside the peak line.
    const pauseParts = [{ startSec: 0.4, endSec: 2.6 }, { startSec: 2.9, endSec: 5.6 }, { startSec: 5.9, endSec: 7.2 }, { startSec: 7.5, endSec: 12.2 }];
    const plan = planEditTimeline({ ...base, pauseParts, sound: pauseParts, coldOpen: true, transitionSec: 0.2 })!;
    const teaser = plan.coldOpen!;
    expect(teaser.length).toBeGreaterThanOrEqual(1);
    for (const piece of teaser) expect(pauseParts.some((part) => piece.startSec >= part.startSec - 1e-6 && piece.endSec <= part.endSec + 1e-6)).toBe(true);
    expect(plan.segments).toEqual([...teaser, ...plan.parts]);
    expect(plan.blendSec).toBe(0.2);
    expect(plan.durationSec).toBeCloseTo(editedDuration(plan.segments, 0.2), 3);
    // Every word after the repeat lands where the kept parts put it, shifted by the repeat.
    const plain = planEditTimeline({ ...base, pauseParts, sound: pauseParts, transitionSec: 0.2 })!;
    expect(plan.toFinished(8)).toBeCloseTo(plain.toFinished(8)! + plan.bodyOffsetSec, 3);
    expect(plan.toFinished(7.3)).toBeNull();
  });

  it('is left out when the clip has no peak line or the line is too short to repeat', () => {
    expect(planEditTimeline({ durationSec: 6, cues: cues.slice(0, 2), coldOpen: true })!.coldOpen).toBeNull();
    expect(planEditTimeline({ durationSec: 13, cues: null, coldOpen: true })!.coldOpen).toBeNull();
    expect(planColdOpen({ parts: [{ startSec: 0, endSec: 13 }], blendSec: 0, bodyCues: cues, beats: [], bodyDurationSec: 13 })).toBeNull();
    // A peak line shorter than the minimum runs on into the words right after it, in order.
    const short = [said(0.5, 2.5, 'So I tried the new build today.'), said(3.0, 5.5, 'Nobody expected what happened next.'),
      said(6.0, 6.9, 'We won it all!'), said(7.0, 9.0, 'Every single round.'), said(9.6, 12.0, 'And that is the whole story.')];
    const plan = planEditTimeline({ durationSec: 13, cues: short, coldOpen: true })!;
    const text = words(plan.finishedCues!).filter((word) => word.startSec < plan.bodyOffsetSec).map((word) => word.text);
    expect(text.slice(0, 4)).toEqual(['We', 'won', 'it', 'all!']);
    expect(text.length).toBeGreaterThan(4);
  });

  it('lays out a stored cut the same way as the plan (finishedOrder)', () => {
    const plan = planEditTimeline({ ...base, coldOpen: true })!;
    const order = finishedOrder(plan.parts, plan.coldOpen, 0);
    expect(order.segments).toEqual(plan.segments);
    expect(order.durationSec).toBeCloseTo(plan.durationSec, 3);
    expect(order.remap(cues)).toEqual(plan.finishedCues);
    // During the blend into the clip, the cold open's caption makes way for the clip's first one.
    const joined = finishedOrder([{ startSec: 0, endSec: 9 }], [{ startSec: 6, endSec: 8 }], 0.2)
      .remap([{ startSec: 0, endSec: 2, text: 'why' }, { startSec: 6, endSec: 8, text: 'life' }]);
    expect(joined[0]).toMatchObject({ text: 'life', startSec: 0, endSec: 1.8 });
    expect(joined[1]).toMatchObject({ text: 'why', startSec: 1.8 });
    expect(finishedOrder(plan.parts, null, 0.2)).toMatchObject({ segments: plan.parts, bodyOffsetSec: 0, blendSec: 0 });
  });
});

describe('cold open in the render', () => {
  it('plays the repeat first, then every kept part, from where the clip starts in the source', () => {
    const pauseParts = [{ startSec: 0.4, endSec: 5.6 }, { startSec: 5.9, endSec: 12.2 }];
    const plan = planEditTimeline({ ...base, pauseParts, sound: pauseParts, coldOpen: true })!;
    const segments = sourceSegments(plan, 100);
    expect(segments[0]).toEqual({ startSec: 100 + plan.coldOpen![0]!.startSec, endSec: 100 + plan.coldOpen![0]!.endSec });
    expect(segments.slice(plan.coldOpen!.length)).toEqual(pauseParts.map((part) => ({ startSec: 100 + part.startSec, endSec: 100 + part.endSec })));
    // The render's length check compares the MP4 with this: the repeat plus the kept parts.
    const played = segments.reduce((sum, part) => sum + part.endSec - part.startSec, 0);
    expect(plan.durationSec).toBeCloseTo(played, 3);
  });

  it('frames the repeat as the clip frames that moment, and keeps text boxes in their place', () => {
    const plan = planEditTimeline({ ...base, coldOpen: true })!;
    const by = plan.bodyOffsetSec;
    const shots = shotsOnTimeline([{ start: 0, end: 5, center: 0.3 }, { start: 5, end: 13, center: 0.7 }], plan);
    // The repeat (inside the second shot) shows the second speaker, then the clip proper starts on the first.
    expect(shots[0]).toMatchObject({ start: 0, center: 0.7 });
    expect(shots[0]!.end).toBeCloseTo(by, 3);
    expect(shots.slice(1)).toEqual([{ start: by, end: 5 + by, center: 0.3 }, { start: 5 + by, end: 13 + by, center: 0.7 }]);
    const texts = textsOnTimeline([{ id: 't', text: 'Hi', startSec: 1, endSec: 3, x: 540, y: 400, preset: 'BOLD', sizePx: 80 } as never], plan.parts, plan.blendSec, undefined, by);
    expect(texts[0]).toMatchObject({ startSec: 1 + by, endSec: 3 + by });
  });
});

describe('cold open in the timeline export', () => {
  it('puts the repeat first in the sequence and its words twice in the captions, lined up with the clip', () => {
    const plan = planEditTimeline({ ...base, coldOpen: true })!;
    const { segments, captions } = exportCut(plan.parts, plan.coldOpen, cues);
    expect(segments).toEqual(plan.segments);
    expect(captions).toEqual(plan.finishedCues);
    const sequence = { name: 'Clip', width: 1080, height: 1920, sourceFileName: 'clip-source.mp4', clipInSec: 10, parts: segments };
    const xml = buildTimelineXml(sequence);
    const items = [...xml.matchAll(/<clipitem id="video-(\d+)">.*?<start>(\d+)<\/start><end>(\d+)<\/end><in>(\d+)<\/in><out>(\d+)<\/out>/g)]
      .map((match) => ({ start: Number(match[2]), end: Number(match[3]), in: Number(match[4]), out: Number(match[5]) }));
    expect(items).toHaveLength(2);
    // First the repeat, from the peak line's place in the source; then the whole clip, butted after it.
    expect(items[0]!.in).toBe(Math.round((10 + plan.coldOpen![0]!.startSec) * 30));
    expect(items[1]).toMatchObject({ start: items[0]!.end, in: 300, out: 690 });
    // The sequence is as long as the finished clip, to the frame.
    expect(Math.abs(items[1]!.end / 30 - plan.durationSec)).toBeLessThan(1 / 30 + 0.001);
    const fcp = buildFcpxml(sequence);
    expect([...fcp.matchAll(/<asset-clip /g)]).toHaveLength(2);
    const srt = buildSrt(captions!);
    expect(srt.split('\n\n')[0]).toContain('It actually won the whole tournament!');
    expect(srt.match(/It actually won the whole tournament!/g)).toHaveLength(2);
  });

  it('exports a cut without a cold open as before', () => {
    const { segments, captions } = exportCut([{ startSec: 0, endSec: 13 }], null, cues);
    expect(segments).toEqual([{ startSec: 0, endSec: 13 }]);
    expect(captions).toEqual(cues);
  });
});
