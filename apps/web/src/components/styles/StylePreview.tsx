'use client';

import React from 'react';
import type { EditingStyleSpec } from '@/lib/editing-style';

/** CSS stand-ins for the render's colour filters; close enough to compare styles, not an exact match. */
function cssFilter(color: EditingStyleSpec['color']) {
  const look = profileFilter(color);
  const grade = gradeFilter(color);
  return [look, grade].filter((part) => part !== 'none').join(' ') || 'none';
}

function gradeFilter(color: EditingStyleSpec['color']) {
  const k = color.lut ? (color.lutStrength ?? 100) / 100 : 0;
  switch (k > 0 ? color.lut : null) {
    case 'TEAL_ORANGE': return `contrast(${1 + 0.1 * k}) saturate(${1 + 0.15 * k}) sepia(${0.12 * k})`;
    case 'GOLDEN_HOUR': return `sepia(${0.3 * k}) brightness(${1 + 0.04 * k})`;
    case 'BLEACH_BYPASS': return `saturate(${1 - 0.5 * k}) contrast(${1 + 0.25 * k})`;
    case 'FADED_MATTE': return `contrast(${1 - 0.15 * k}) saturate(${1 - 0.12 * k}) brightness(${1 + 0.05 * k})`;
    case 'CROSS_PROCESS': return `contrast(${1 + 0.15 * k}) hue-rotate(${8 * k}deg) saturate(${1 + 0.2 * k})`;
    case 'NOIR': return `grayscale(${k}) contrast(${1 + 0.35 * k})`;
    default: return 'none';
  }
}

function profileFilter(color: EditingStyleSpec['color']) {
  const k = color.intensity / 100;
  switch (color.profile) {
    case 'NATURAL': return `contrast(${1 + 0.12 * k}) saturate(${1 + 0.12 * k}) brightness(${1 + 0.05 * k})`;
    case 'VIVID': return `contrast(${1 + 0.15 * k}) saturate(${1 + 0.5 * k})`;
    case 'WARM': return `sepia(${0.35 * k}) saturate(${1 + 0.2 * k})`;
    case 'COOL': return `hue-rotate(${-15 * k}deg) saturate(${1 - 0.1 * k})`;
    case 'MONO': return `grayscale(${k}) contrast(${1 + 0.12 * k})`;
    case 'FILM': return `contrast(${1 + 0.1 * k}) saturate(${1 - 0.15 * k}) sepia(${0.15 * k})`;
    default: return 'none';
  }
}

const SAMPLE = ['This', 'is', 'the', 'moment', 'everyone', 'waited', 'for'];
const SMALL_WORDS = new Set(['this', 'is', 'the', 'for']);

/**
 * The word a star-word style lights in the sample: the longest word that is not a small common word, the first on a
 * tie. For the full sample this is "everyone", the same word the renderer's starIndex picks.
 */
export function sampleStarWord(words: readonly string[]) {
  let best = -1;
  words.forEach((word, index) => {
    if (SMALL_WORDS.has(word.toLowerCase())) return;
    if (best < 0 || word.length > words[best]!.length) best = index;
  });
  return best;
}

/** A sample story headline: two lines, with the number lit as the renderer lights a headline's key word. */
const SAMPLE_HEADLINE: { text: string; lit?: boolean }[][] = [
  [{ text: 'The' }, { text: '3', lit: true }, { text: 'things' }],
  [{ text: 'nobody' }, { text: 'tells' }, { text: 'you' }],
];

/**
 * A small 9:16 frame showing a style's captions over a sample picture: font, size, colours, outline or
 * box, position and the highlighted word, plus a story headline when the style opens on one. Animations and sound
 * are described in words elsewhere.
 */
export function StylePreview({ spec, className = '' }: { spec: EditingStyleSpec; className?: string }) {
  const height = 240;
  const scale = height / 1920;
  const c = spec.captions;
  const words = SAMPLE.slice(0, Math.min(SAMPLE.length, c.wordsPerLine * c.lines));
  const lines: string[][] = [];
  for (let i = 0; i < words.length; i += c.wordsPerLine) lines.push(words.slice(i, i + c.wordsPerLine));
  const outline = Math.max(0, c.outlinePx * scale * 1.4);
  const shadow = c.background ? '' : [
    outline ? `0 0 ${outline}px ${c.outlineColor}, 0 0 ${outline}px ${c.outlineColor}` : '',
    c.shadowPx ? `${c.shadowPx * scale * 2}px ${c.shadowPx * scale * 2}px 0 rgba(0,0,0,0.6)` : '',
  ].filter(Boolean).join(', ');
  const vertical = c.position === 'TOP' ? { top: `${220 * scale}px` } : c.position === 'MIDDLE' ? { bottom: `${740 * scale}px` } : { bottom: `${300 * scale}px` };
  const alpha = Math.round((c.backgroundOpacity / 100) * 255).toString(16).padStart(2, '0');
  // An accent always sets one word apart per page, like a star word.
  const starred = Boolean(c.starWord || c.accent);
  const star = starred ? sampleStarWord(words) : -1;
  const accent = c.accent ?? null;
  const story = spec.templates?.hookTitle && spec.templates.headline === 'STORY';
  const headlineShadow = '0 0 2px #000, 0 0 2px #000, 1px 1px 0 rgba(0,0,0,0.6)';
  return (
    <div className={`relative shrink-0 overflow-hidden rounded-md border border-border ${className}`} style={{ width: height * 9 / 16, height }} aria-hidden>
      <div className="absolute inset-0" style={{
        background: 'linear-gradient(160deg, #3b6aa0 0%, #c98b52 45%, #2f5d3a 75%, #1b2733 100%)', filter: cssFilter(spec.color),
      }} />
      {spec.color.profile === 'FILM' && <div className="absolute inset-0" style={{ boxShadow: 'inset 0 0 40px rgba(0,0,0,0.55)' }} />}
      {spec.templates?.sequence && (
        <div className="absolute inset-x-[7%] top-[10%] rounded bg-[#10131c] px-1 py-2 text-center font-bold leading-tight" style={{color:c.highlightColor}}>
          {spec.templates.sequence.trigger === 'MEASURE' ? <span className="text-lg">42%</span> :
            spec.templates.sequence.trigger === 'STEPS' ? <span className="text-xs">STEP 01</span> :
            <span className="text-xs"><span className="block text-white">WHAT</span><i>changed?</i></span>}
        </div>
      )}
      {spec.templates?.canvas && c.position === 'BOTTOM' && (
        <div className="absolute left-[6.5%] top-[20.2%] h-[48%] w-[87%] rounded-sm" style={{ boxShadow: `0 0 0 100vmax ${c.backgroundColor}` }} />
      )}
      {spec.templates?.progressBar && (
        <div className={`absolute inset-x-0 h-1 ${spec.templates.progressBar === 'TOP' ? 'top-0' : 'bottom-0'}`}>
          <div className="h-full w-3/5" style={{ background: c.highlightColor }} />
        </div>
      )}
      {story && (
        <div className="absolute inset-x-1 text-center font-bold uppercase leading-[1.05]" style={{
          top: `${230 * scale}px`, fontFamily: "'DejaVu Sans', sans-serif", fontSize: Math.max(9, 92 * scale), whiteSpace: 'nowrap',
          color: '#FFFFFF', textShadow: headlineShadow,
        }}>
          {SAMPLE_HEADLINE.map((line, row) => (
            <div key={row}>
              {line.map((word, index) => (
                <React.Fragment key={index}>
                  {index > 0 && ' '}
                  <span style={word.lit ? { color: c.highlightColor, fontSize: '1.12em' } : undefined}>{word.text}</span>
                </React.Fragment>
              ))}
            </div>
          ))}
        </div>
      )}
      {c.enabled && (
        <div className="absolute inset-x-2 text-center leading-tight" style={{
          ...vertical, fontFamily: `'${c.font}', sans-serif`, fontWeight: c.bold ? 700 : 400, fontSize: Math.max(7, c.sizePx * scale * 1.3),
          textTransform: c.uppercase ? 'uppercase' : 'none',
        }}>
          {lines.map((line, row) => (
            <div key={row}>
              <span style={{
                color: c.textColor, textShadow: shadow || undefined,
                background: c.background ? `${c.backgroundColor}${alpha}` : undefined, padding: c.background ? '1px 4px' : undefined,
                boxDecorationBreak: 'clone',
              }}>
                {line.map((word, index) => {
                  // A star-word style lights one word per caption page; other styles light the spoken word and key words.
                  const position = row * c.wordsPerLine + index;
                  const isStar = position === star;
                  const highlighted = starred
                    ? isStar
                    : (row === 0 && index === 1 && c.animation !== 'NONE') || (c.keywordHighlight && word.length >= 6);
                  return (
                    <React.Fragment key={index}>
                      {index > 0 && ' '}
                      <span style={{
                        color: highlighted ? c.highlightColor : c.textColor,
                        // As the renderer: an accent at its own size; a plain star word larger only in still and entrance animations.
                        fontSize: isStar && (accent || ['NONE', 'SCALE', 'BOUNCE'].includes(c.animation)) ? `${(accent?.scalePct ?? 118) / 100}em` : undefined,
                        // REVEAL draws the words still to come dimmed; the sample is read up to its second word.
                        opacity: c.animation === 'REVEAL' && position > 1 ? 0.35 : undefined,
                        ...(isStar && accent ? {
                          fontFamily: `'${accent.font}', serif`, fontStyle: accent.italic ? 'italic' : undefined,
                          textTransform: accent.uppercase ? 'uppercase' as const : undefined,
                          textShadow: accent.glow && !c.background ? `0 0 6px ${c.highlightColor}, 0 0 12px ${c.highlightColor}` : undefined,
                          display: accent.ownLine ? 'block' : undefined,
                        } : {}),
                      }}>{word}</span>
                      {c.emoji && word === 'moment' && ' ★'}
                    </React.Fragment>
                  );
                })}
              </span>
            </div>
          ))}
        </div>
      )}
    </div>
  );
}
