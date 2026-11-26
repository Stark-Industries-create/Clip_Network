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

/**
 * A small 9:16 frame showing a style's captions over a sample picture: font, size, colours, outline or
 * box, position and the highlighted word. Animations and sound are described in words elsewhere.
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
  const vertical = c.position === 'TOP' ? { top: `${220 * scale}px` } : c.position === 'MIDDLE' ? { top: '50%', transform: 'translateY(-50%)' } : { bottom: `${300 * scale}px` };
  const alpha = Math.round((c.backgroundOpacity / 100) * 255).toString(16).padStart(2, '0');
  return (
    <div className={`relative shrink-0 overflow-hidden rounded-md border border-border ${className}`} style={{ width: height * 9 / 16, height }} aria-hidden>
      <div className="absolute inset-0" style={{
        background: 'linear-gradient(160deg, #3b6aa0 0%, #c98b52 45%, #2f5d3a 75%, #1b2733 100%)', filter: cssFilter(spec.color),
      }} />
      {spec.color.profile === 'FILM' && <div className="absolute inset-0" style={{ boxShadow: 'inset 0 0 40px rgba(0,0,0,0.55)' }} />}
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
                  const highlighted = (row === 0 && index === 1 && c.animation !== 'NONE') || (c.keywordHighlight && word.length >= 6);
                  return (
                    <React.Fragment key={index}>
                      {index > 0 && ' '}
                      <span style={{ color: highlighted ? c.highlightColor : c.textColor }}>{word}</span>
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
