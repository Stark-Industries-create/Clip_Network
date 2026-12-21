import { execFileSync } from 'node:child_process';
import { describe, expect, it } from 'vitest';
import {
  buildStyledAss, highlightAccents, isEmphatic, monoPunchFilter, phrasePages, planSoundDesign, planZoomRhythm, punchShotRanges, punchShotStarts, speechTrim,
  zoomShotsFilter, type TimedSpeechCue,
} from '@clip-network/clip-engine';
import { applyStylePatch, builtInEditingStyle, EditingStyleSpecSchema, VIRAL_PACE_STYLE_ID } from '@clip-network/shared';
import { planWithRules } from '../engines/editing/editing-styles.js';

const hasFfmpeg = (() => {
  try { execFileSync('ffmpeg', ['-version'], { stdio: 'ignore' }); return true; } catch { return false; }
})();

/** Lines of `length` seconds with `gap` seconds of silence between them, from `at`, with even word timings. */
function talk(texts: string[], at = 0.6, length = 2, gap = 0.3): TimedSpeechCue[] {
  return texts.map((text, i) => {
    const startSec = at + i * (length + gap);
    const words = text.split(' ');
    return {
      startSec, endSec: startSec + length, text,
      words: words.map((word, w) => ({ startSec: startSec + (w * length) / words.length, endSec: startSec + ((w + 1) * length) / words.length, text: word })),
    };
  });
}

const lines = talk([
  'I genuinely cannot go anywhere.', 'Everybody knows me everywhere.', 'I am so worldwide!', 'I mean this is what I asked for.',
  'All it takes is one person.', 'And then the whole street turns up.', 'It was 300 people!', 'That is crazy to me.',
]);
const duration = Number((lines.at(-1)!.endSec + 1.5).toFixed(3));
const tag = (hex: string) => `&H${hex.slice(5, 7)}${hex.slice(3, 5)}${hex.slice(1, 3)}&`.toUpperCase();

describe('Zoom rhythm', () => {
  it('cuts the framing on phrases, opens tight and punches in on emphatic lines', () => {
    const shots = planZoomRhythm(lines, duration, { rhythm: 'FAST', punchZoom: 1.25 });
    // Shots cover the clip end to end without gaps or overlaps.
    expect(shots[0]!.startSec).toBe(0);
    expect(shots.at(-1)!.endSec).toBe(duration);
    shots.slice(1).forEach((shot, i) => expect(shot.startSec).toBe(shots[i]!.endSec));
    // The hook opens close, and every boundary is a visible change.
    expect(shots[0]!.zoom).toBeGreaterThan(1);
    shots.slice(1).forEach((shot, i) => expect(shot.zoom).not.toBe(shots[i]!.zoom));
    // "Everybody knows me everywhere." (short, key words) is the first punch-in; punch-ins keep 6 s apart on FAST.
    const punches = shots.filter((shot) => shot.zoom === 1.25);
    expect(punches[0]!.startSec).toBeCloseTo(lines[1]!.startSec, 3);
    expect(punches.length).toBeGreaterThanOrEqual(2);
    punches.slice(1).forEach((shot, i) => expect(shot.startSec - punches[i]!.startSec).toBeGreaterThanOrEqual(6));
    expect(punchShotStarts(shots)).toEqual(punches.map((shot) => shot.startSec));
    // Black and white punch-ins cover exactly those shots, before the zoom (where t is the clip's time).
    expect(punchShotRanges(shots)).toEqual(punches.map(({ startSec, endSec }) => ({ startSec, endSec })));
    const mono = monoPunchFilter(punchShotRanges(shots))!;
    expect(mono).toBe(`hue=s=0:enable='${punches.map((p) => `between(t,${p.startSec},${p.endSec})`).join('+')}'`);
    expect(monoPunchFilter([])).toBeNull();
  });

  it('is deterministic, slower when STEADY and off when OFF or silent', () => {
    const fast = planZoomRhythm(lines, duration, { rhythm: 'FAST', punchZoom: 1.25 });
    expect(planZoomRhythm(lines, duration, { rhythm: 'FAST', punchZoom: 1.25 })).toEqual(fast);
    // Quick 1.4 s phrases: FAST cuts on each, STEADY holds shots of at least 2.2 s.
    const quick = talk(lines.map((line) => line.text), 0.3, 1.2, 0.2);
    const quickEnd = quick.at(-1)!.endSec + 1;
    const steady = planZoomRhythm(quick, quickEnd, { rhythm: 'STEADY', punchZoom: 1.25 });
    expect(steady.length).toBeLessThan(planZoomRhythm(quick, quickEnd, { rhythm: 'FAST', punchZoom: 1.25 }).length);
    steady.forEach((shot) => expect(shot.endSec - shot.startSec).toBeGreaterThanOrEqual(2.2 - 1e-9));
    expect(planZoomRhythm(lines, duration, { rhythm: 'OFF', punchZoom: 1.25 })).toEqual([]);
    expect(planZoomRhythm(lines, duration, { rhythm: undefined, punchZoom: 1.25 })).toEqual([]);
    expect(planZoomRhythm([], duration, { rhythm: 'FAST', punchZoom: 1.25 })).toEqual([]);
  });

  it('splits a long phrase at a word start', () => {
    const long = talk(['one two three four five six seven eight nine ten eleven twelve'], 0, 8);
    const shots = planZoomRhythm(long, 8.5, { rhythm: 'FAST', punchZoom: 1.2 });
    expect(shots.length).toBeGreaterThan(1);
    const starts = long[0]!.words!.map((word) => Number(word.startSec.toFixed(3)));
    shots.slice(1).forEach((shot) => expect(starts).toContain(shot.startSec));
  });

  it('tells emphatic lines from plain ones', () => {
    expect(isEmphatic('I am so worldwide!')).toBe(true);
    expect(isEmphatic('It was 300 people')).toBe(true);
    expect(isEmphatic('Relax.')).toBe(false);
    expect(isEmphatic('One person, honestly.', ['person'])).toBe(true);
    expect(isEmphatic('I mean this is what I asked for.')).toBe(false);
  });

  it('renders as one zoompan that only zooms inside the zoomed shots', () => {
    expect(zoomShotsFilter([{ startSec: 0, endSec: 3, zoom: 1 }])).toBeNull();
    const filter = zoomShotsFilter([{ startSec: 0, endSec: 1.5, zoom: 1.12 }, { startSec: 1.5, endSec: 3, zoom: 1 }, { startSec: 3, endSec: 4, zoom: 1.25 }])!;
    expect(filter).toContain("z='1+0.120*gte(it,0)*lt(it,1.5)+0.250*gte(it,3)*lt(it,4)'");
    expect(filter).toContain('s=1080x1920');
  });

  it.runIf(hasFfmpeg)('runs in FFmpeg and changes the picture between shots', () => {
    const filter = zoomShotsFilter([{ startSec: 0.5, endSec: 1, zoom: 1.3 }], { width: 108, height: 192 })!;
    // A test card: full frame at 0.25 s, zoomed at 0.75 s, so the two frames differ.
    const frameAt = (t: number) => execFileSync('ffmpeg', ['-hide_banner', '-loglevel', 'error', '-f', 'lavfi', '-i', 'testsrc2=s=108x192:r=30:d=1',
      '-vf', `fps=30,${filter}`, '-ss', String(t), '-frames:v', '1', '-f', 'rawvideo', '-pix_fmt', 'gray', '-'], { maxBuffer: 1 << 20 });
    expect(frameAt(0.25).equals(frameAt(0.75))).toBe(false);
  });
});

describe('Hook and loop trim', () => {
  it('starts on the first word and ends just after the last', () => {
    expect(speechTrim(lines, duration)).toEqual([
      { startSec: 0, endSec: 0.52 },
      { startSec: Number((lines.at(-1)!.endSec + 0.3).toFixed(3)), endSec: duration },
    ]);
  });

  it('leaves short silences and wordless clips alone, and never cuts the whole clip', () => {
    expect(speechTrim(talk(['Straight in.'], 0.1), 2.4)).toEqual([]);
    expect(speechTrim([{ startSec: 1, endSec: 2, text: '' }], 5)).toEqual([]);
    expect(speechTrim(talk(['Hi'], 3, 0.4), 4)).toEqual([]);
  });
});

describe('HIGHLIGHT captions', () => {
  const look = builtInEditingStyle(VIRAL_PACE_STYLE_ID)!.spec.captions;

  it('pages follow phrases: a page ends at punctuation, a pause or the word limit', () => {
    const words = [
      { text: 'All', startSec: 0, endSec: 0.2 }, { text: 'it', startSec: 0.2, endSec: 0.3 }, { text: 'takes,', startSec: 0.3, endSec: 0.6 },
      { text: 'one', startSec: 0.6, endSec: 0.8 }, { text: 'person', startSec: 1.5, endSec: 1.9 },
    ];
    expect(phrasePages(words, 6).map((page) => page.map((w) => w.text))).toEqual([['All', 'it', 'takes,'], ['one'], ['person']]);
    expect(phrasePages(words.slice(0, 2), 1)).toHaveLength(2);
  });

  it('reveals words as spoken, pops the spoken word and rotates the accent per phrase', () => {
    const ass = buildStyledAss(talk(['Everybody knows me.', 'Relax right now.', 'It was 300 people!']), { ...look, emoji: false });
    const events = ass.split('\n').filter((line) => line.startsWith('Dialogue:'));
    // One event per word.
    expect(events).toHaveLength(3 + 3 + 4);
    // The first event shows only the first word, popping; the rest wait hidden in their place.
    expect(events[0]).toMatch(/\\fscx122\\fscy122\\t\(0,110,\\fscx100\\fscy100\)\}EVERYBODY.*\\alpha&HFF&\}KNOWS.*\\alpha&HFF&\}ME\./);
    const [, second, third] = highlightAccents(look.highlightColor);
    // The second phrase has no key word: it is drawn wholly in the second accent.
    expect(events[5]).toContain(`\\c${tag(second!)}`);
    // The third phrase is white with its number in the third accent.
    expect(events.at(-1)).toContain(`\\c${tag(third!)}}300`);
    expect(events.at(-1)).toContain(`\\c${tag(look.textColor)}}IT`);
  });

  it('leaves the other animations unchanged', () => {
    const karaoke = buildStyledAss(talk(['Everybody knows me.']), { ...look, animation: 'KARAOKE' });
    expect(karaoke).toContain('\\kf');
    expect(karaoke).not.toContain('\\alpha&HFF&');
  });
});

describe('Viral pace style', () => {
  it('is a valid built-in style with the short-form settings', () => {
    const style = builtInEditingStyle(VIRAL_PACE_STYLE_ID)!;
    expect(EditingStyleSpecSchema.parse(style.spec)).toEqual(style.spec);
    expect(style.spec.motion).toMatchObject({ zoomRhythm: 'FAST', removePauses: true, removeFillers: true });
    expect(style.spec.captions).toMatchObject({ animation: 'HIGHLIGHT', position: 'MIDDLE', emoji: true });
  });

  it('styles saved before zoom rhythm still parse and keep still framing', () => {
    const old = builtInEditingStyle('builtin:high-energy')!.spec;
    expect(old.motion.zoomRhythm).toBeUndefined();
    expect(applyStylePatch(old, { motion: { zoomRhythm: 'STEADY' } }).motion.zoomRhythm).toBe('STEADY');
  });

  it('plain-language requests turn it on', () => {
    expect(planWithRules('make it viral and fast paced').patch).toMatchObject({
      captions: { animation: 'HIGHLIGHT' }, motion: { zoomRhythm: 'FAST', removePauses: true },
    });
    expect(planWithRules('keep a steady camera').patch.motion).toMatchObject({ zoomRhythm: 'OFF' });
  });

  it('opens with a low hit under the first word and whooshes into punch-ins', () => {
    const shots = planZoomRhythm(lines, duration, { rhythm: 'FAST', punchZoom: 1.25 });
    const sfx = planSoundDesign({ cues: lines, durationSec: duration, punchIns: punchShotStarts(shots), profile: 'PUNCHY', hookHit: true });
    expect(sfx[0]).toEqual({ preset: 'BOOM', atSec: 0, gainDb: -18 });
    expect(sfx.some((cue) => cue.preset === 'WHOOSH')).toBe(true);
    expect(sfx.some((cue) => cue.preset === 'POP')).toBe(false);
  });
});
