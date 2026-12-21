import type { StoryBeat, TemplateLook } from '@clip-network/shared';
import { starIndex } from './styled-edit.js';
import { timedWords, type TimedSpeechCue } from './caption-engine.js';
import type { SfxCue } from './sfx-engine.js';
import type { ContextPanel } from './context-panels.js';

export type StudioBeat = Pick<StoryBeat, 'kind' | 'text' | 'startSec' | 'endSec'>;
type Recipe = NonNullable<TemplateLook['studio']>;
type Tools = {
  assTime: (seconds: number) => string;
  assText: (text: string) => string;
  roundedRect: (width: number, height: number, radius: number) => string;
  overrideColour: (hex: string) => string;
};

const paper = '#FFF8E9';
const dark = '#10131C';
const serif = '\\fnNoto Serif\\i1\\b0';
const rise = '\\fscx88\\fscy88\\t(0,180,\\fscx100\\fscy100)';
const wipe = '\\fscx1\\t(0,260,\\fscx100)';

export function redOpeningEnd(duration: number) {
  return Math.min(3.15, duration * 0.4);
}

/** Use only detected close-ups. Preserve a wide opener and leave a short reaction shot at the peak. */
export function redPodcastShots<T extends { start: number; end: number }>(
  shots: readonly T[], duration: number, peak?: number,
): T[] {
  if (duration < 8) return [...shots];
  const opening = redOpeningEnd(duration);
  return shots.flatMap(shot => {
    const start = Math.max(shot.start, opening);
    const spans = peak !== undefined && peak > opening + 1.5 && peak < duration - 2.5
      ? [[start, Math.min(peak, shot.end)], [Math.max(start, peak + 1.35), shot.end]] as const
      : [[start, shot.end]] as const;
    return spans.flatMap(([a, b]) => b - a >= 0.35 ? [{ ...shot, start: a, end: b }] : []);
  });
}

export function redPodcastSound(duration: number, peak?: number): SfxCue[] {
  if (duration < 8) return [];
  const cues: SfxCue[] = [
    { preset: 'BOOM', atSec: 0.36, gainDb: -10 },
    { preset: 'WHOOSH', atSec: Number((redOpeningEnd(duration) - 0.16).toFixed(3)), gainDb: -15 },
  ];
  if (peak !== undefined && peak > redOpeningEnd(duration) + 1.5 && peak < duration - 2.5) {
    cues.push({ preset: 'BOOM', atSec: peak, gainDb: -12 });
  }
  return cues;
}

// Explicit anchors keep the typography independent of libass collision avoidance.
function components(out: string[], from: number, to: number, accent: string, tools: Tools) {
  const { assTime, roundedRect, overrideColour } = tools;
  function emit(layer: number, x: number, y: number, color: string, tags: string, body: string, delay = 0) {
    if (!body || to - from - delay < 0.25) return;
    const pos = tags.includes('\\move(') ? '' : `\\pos(${x},${y})`;
    out.push(`Dialogue: ${layer},${assTime(from + delay)},${assTime(to)},TemplateStat,,0,0,0,,` +
      `{\\an5${pos}\\q2\\fsp0\\fad(75,110)\\c${overrideColour(color)}${tags}}${body}`);
  }
  function box(x: number, y: number, w: number, h: number, r: number, color: string, tags = '') {
    emit(0, x, y, color, tags + '\\p1', roundedRect(w, h, r));
  }
  function label(text: string, y: number, size: number, color: string, tags = '', delay = 0) {
    const fit = Math.min(size, Math.floor(880 / Math.max(1, Array.from(text).length)));
    emit(2, 540, y, color, `\\fs${fit}` + tags, text, delay);
  }
  return {
    instrument: (text: string, credit: string, measure=false) => {
      const ms=Math.round((to-from)*1000);
      emit(2,540,158,paper,'\\fs46\\fsp4\\move(540,182,540,158,0,210)',text.toUpperCase());
      emit(2,540,787,paper,'\\fs26\\bord1',credit);
      if (measure) {
        // Unnumbered ticks show the span without inventing a measurement.
        for (const dir of [-1,1]) {
          emit(1,540,657,accent,'\\move(540,657,'+(540+dir*248)+',657,140,610)\\p1',roundedRect(5,54,1));
        }
        box(540,657,496,4,1,accent,'\\fscx1\\t(140,610,\\fscx100)');
        for (let i=-9;i<=9;i++) {
          const h=i%5===0?26:13;
          emit(1,540+i*25,657+h/2,paper,'\\p1',roundedRect(3,h,1),0.61+0.024*(i+9));
        }
        return;
      }
      // Four focus brackets settle as the lens moves. Follow with a measured lateral scan.
      for (const dx of [-1,1]) for (const dy of [-1,1]) {
        const x=540+dx*177, y=486+dy*139;
        const edge=(a:number,b:number,w:number,h:number) =>
          emit(1,a,b,accent,'\\move('+(a+dx*125)+','+(b+dy*63)+','+a+','+b+',130,610)\\p1',roundedRect(w,h,2));
        edge(x-dx*21,y,46,5);
        edge(x,y-dy*21,5,46);
      }
      emit(1,540,486,paper,'\\1a&H8A&\\move(365,486,715,486,620,1320)\\p1',roundedRect(2,270,1));
      emit(1,56,758,accent,'\\an4\\fscx1\\t(0,'+ms+',1,\\fscx100)\\p1',roundedRect(968,6,2));
    },
    contextLabel: (text: string) => {
      const ms = Math.round((to - from) * 1000);
      // The label and playhead sit outside the media, leaving screenshot text intact.
      emit(2, 540, 173, paper, '\\fs46\\fsp2\\move(540,192,540,173,0,200)', text);
      emit(1, 56, 782, accent, '\\an4\\fscx1\\t(0,' + ms + ',1,\\fscx100)\\p1', roundedRect(968, 6, 3));
      emit(2, 540, 785, accent, '\\move(56,785,1024,785,0,' + ms + ')\\blur4\\p1', roundedRect(18, 18, 9));
    },
    glowTitle: (lead: string, focus: string) => {
      label(lead, 348, 65, paper, '\\bord2\\3c&H191919&\\blur3');
      const tags = serif + '\\bord9\\3a&H66&\\3c' + overrideColour(accent) + '\\blur21';
      label(focus, 485, 158, accent, tags + rise, 0.36);
    },
    sourceTag: (name: string) => {
      box(174, 1072, 8, 85, 3, accent);
      emit(2, 200, 1047, paper, '\\an4\\fs26\\fsp3\\bord2\\3c&H101010&', 'CHANNEL');
      emit(2, 200, 1093, paper, '\\an4\\fs42\\fsp1\\bord2\\3c&H101010&\\blur2', name);
    },
    backdrop: () => box(540, 960, 1080, 1920, 0, '#111056'),
    panel: (y: number, h: number) => box(540, y, 950, h, 32, dark, '\\1a&H19&'),
    rule: (y: number) => box(540, y, 195, 7, 3, accent, wipe),
    headline: (text: string, y: number) => label(text.toUpperCase(), y, 90, paper, rise),
    italic: (text: string, y: number) => label(text, y, 92, accent, serif, 0.11),
    badge: (text: string, y: number) => {
      box(540, y, 790, 98, 49, accent, rise);
      label(text, y, 49, dark, rise);
    },
    keyword: (text: string, y: number) => label(text.toUpperCase(), y, 176, accent, rise),
    quotation: (text: string, y: number) => {
      emit(2, 540, y - 40, accent, serif + '\\fs116', '“');
      label(text, y + 24, 62, paper, serif);
    },
    credit: (name: string, y: number) => label(name, y, 49, paper, '\\fsp1'),
    brackets: () => {
      for (const x of [90, 990]) box(x, 754, 10, 210, 4, paper);
    },
    track: (index: number, total: number) => {
      for (let i = 0; i < total; i++) box(540 + (i - (total - 1) / 2) * 72, 380, 56, 8, 4, i === index ? accent : paper);
    },
    outline: (text: string) => label(text.toUpperCase(), 554, 125, paper, '\\1a&HFF&\\3a&H00&\\3c&HFFFFFF&\\bord2'),
  };
}

export function sequenceEvents(scenes: readonly import('./sequence.js').SequenceScene[], accent: string, tools: Tools) {
  const out: string[] = [];
  for (const scene of scenes) {
    const draw = components(out,scene.startSec,scene.endSec,accent,tools);
    const text = tools.assText(scene.text);
    if (scene.kind === 'QUESTION') {
      const words = text.split(' ');
      const split = words.reduce((best,_,i) => {
        const distance = (n:number) => Math.abs(words.slice(0,n).join(' ').length - text.length/2);
        return i && distance(i)<distance(best) ? i : best;
      },1);
      draw.glowTitle(words.slice(0,split).join(' '),words.slice(split).join(' '));
    } else if (scene.kind === 'MEASURE') {
      const [value,...units] = text.split(' ');
      draw.panel(340,310);
      draw.keyword(value!,units.length ? 295 : 340);
      if (units.length) draw.credit(units.join(' ').toUpperCase(),423);
      draw.rule(470);
    } else {
      draw.badge(text,285);
      draw.track((scene.step ?? 1)-1,scenes.length);
    }
  }
  return out;
}

export function studioEvents(recipe: Recipe, input: {
  title: string; creatorName: string; durationSec: number; beats?: readonly StudioBeat[];
  highlightColor?: string | undefined;
  speech?: readonly TimedSpeechCue[];
  seamCaptions?: boolean;
  sourceStory?: boolean;
  panels?: readonly ContextPanel[];
}, tools: Tools): string[] {
  const { durationSec: duration, beats = [] } = input;
  if (duration < 2) return [];
  const out: string[] = [];
  const clean = (s: string) => tools.assText(s).replace(/[\u0000-\u001f]/g, '');
  const scene = (start: number, end: number) =>
    components(out, start, end, input.highlightColor ?? paper, tools);
  const title = clean(input.title);
  const openingEnd = Math.min(2.65, duration * 0.4);
  const open = scene(0, openingEnd);
  // Keep the lower face clear on tight crops. The panel starts beneath the 144px top exclusion.
  const y = input.seamCaptions ? 630 : 270;
  // Leave long or complex-script titles to the regular caption renderer.
  const fits = (s: string) => !!s && s.length <= 42 && /^[\p{Script=Latin}\p{N}\p{P}\p{Z}\p{Sc}]+$/u.test(s);
  if (recipe === 'RED') {
    if (duration < 8) return [];
    const end = redOpeningEnd(duration);
    const question = !input.sourceStory && input.panels?.length && (!fits(title) || /\b(that|this|it|and|the|of|to)$/i.test(title))
      ? input.speech?.map(c => clean(c.text.replace(/>>/g,'').trim()))
        .find(q => fits(q) && /^(what|why|how|when|where|who)\b.+\?$/i.test(q) && q.split(' ').length >= 3)
      : undefined;
    const hook = question?.replace(/ though\?$/i, '?') || title;
    if (fits(hook)) {
      const parts = hook.split(' ');
      const focus = parts.pop()!;
      scene(0, end).glowTitle(parts.join(' '), focus);
    }
    const name = clean(input.creatorName);
    const panels = input.panels ?? [];
    const busy = (start: number, stop: number) => panels.some(p => p.atSec < stop && p.atSec + p.durationSec > start);
    for (const p of panels) {
      const label = clean(p.label);
      if (p.credit) {
        scene(p.atSec,p.atSec+p.durationSec).instrument(label,clean(p.credit),p.measure);
        continue;
      }
      scene(p.atSec, p.atSec + p.durationSec).contextLabel(fits(label) && label.length <= 24 ? label.toUpperCase() : '');
    }
    if (input.sourceStory) return out;
    if (fits(name) && name.length <= 24 && !busy(end + 0.35, end + 2.4)) scene(end + 0.35, end + 2.4).sourceTag(name);
    const peak = beats.find(b => b.kind === 'PEAK');
    if (peak && peak.startSec > end + 1.5 && peak.startSec < duration - 2.5 && !busy(peak.startSec, peak.startSec + 1.35)) {
      const line = clean(peak.text);
      if (fits(line)) {
        const card = scene(peak.startSec, peak.startSec + 1.35);
        card.headline(line, 405);
        card.rule(480);
      }
    }
    return out;
  }
  if (fits(title)) {
    const words = title.split(' ');
    const cut = Math.ceil(words.length / 2);
    if (recipe === 'AIR' && title.length <= 24) open.badge(title, y);
    else {
      open.panel(y, 230);
      const first = words.slice(0, cut).join(' ');
      const last = words.slice(cut).join(' ');
      open.headline(first, last ? y - 45 : y);
      if (last) {
        if (recipe === 'INK') open.italic(last, y + 40);
        else open.badge(last.toUpperCase(), y + 47);
      }
    }
  }
  const peak = beats.find(b => b.kind === 'PEAK');
  if (peak && peak.startSec >= openingEnd && peak.startSec < duration - 1.8) {
    const words = clean(peak.text).split(' ');
    // Prefer the last occurrence when the same word frames a phrase.
    const best = starIndex(words);
    const normalize = (s: string) => s.replace(/^[“"']+|[.!?,;:”"']+$/g, '').toLowerCase();
    const index = best < 0 ? -1 : words.map(normalize).lastIndexOf(normalize(words[best]!));
    const key = words[index]?.replace(/^[“"']+|[.!?,;:”"']+$/g, '') ?? '';
    const lead = words.slice(Math.max(0, index - 3), index).join(' ');
    const phrase = [lead, key].filter(Boolean).join(' ');
    const spoken = input.speech?.filter(c => c.endSec > peak.startSec && c.startSec < peak.endSec)
      .flatMap(timedWords).filter(w => w.startSec >= peak.startSec && w.startSec < peak.endSec &&
        normalize(w.text) === normalize(key)).at(-1);
    const end = Math.min(peak.endSec, duration - 1.6);
    const start = Math.max(peak.startSec, Math.min(spoken?.startSec ?? peak.startSec, end - 0.85));
    if (fits(key) && end - start >= 0.55) {
      const mid = scene(start, Math.min(end, start + (recipe === 'PULSE' ? 1.05 : 2.1)));
      if (recipe === 'PULSE') {
        mid.backdrop();
        if (fits(lead)) mid.outline(lead);
        mid.brackets();
        mid.keyword(key, 754);
        mid.track(beats.indexOf(peak), beats.length);
      } else if (recipe === 'INK') {
        mid.panel(y, 210);
        mid.quotation(fits(phrase) ? phrase : key, y);
      } else mid.badge(fits(phrase) ? phrase : key, y);
    }
  }
  const creator = clean(input.creatorName);
  if (duration >= 6 && fits(creator) && creator.length <= 30) {
    const close = scene(duration - 1.5, duration);
    close.panel(y, 150);
    close.credit(creator, y);
    close.rule(y + 50);
  }
  return out;
}
