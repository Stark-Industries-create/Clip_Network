'use client';

import React, { useEffect, useState } from 'react';
import { highlightAccents, type CaptionLook } from '@/lib/editing-style';
import { usePrefersReducedMotion } from '@/components/home/HeroClip';
import { fontStack } from './studio-data';

/** Our own sample line, spoken at an even pace so each animation is easy to compare. */
const SAMPLE = 'We spent 3 years building this and the first test changed everything about how we work'.split(' ');
const WORD_SEC = 0.34;
/** Symbols the renderer adds after some words when "emojis" is on. */
const SYMBOLS: Record<string, string> = { everything: '★', test: '✓' };
const isKeyword = (word: string) => /\d/.test(word) || word.length >= 6;

/** Keyframes for the entrance animations; switched off for people who ask for less motion. */
const KEYFRAMES = `
@keyframes cn-cap-bounce { 0% { transform: translateY(18%) scale(.92); opacity: 0 } 60% { transform: translateY(-6%) scale(1.04); opacity: 1 } 100% { transform: none } }
@keyframes cn-cap-scale { 0% { transform: scale(.78); opacity: 0 } 100% { transform: none; opacity: 1 } }
@media (prefers-reduced-motion: reduce) { .cn-cap-anim { animation: none !important } }
`;

/**
 * A CSS stand-in for the renderer's captions: font, size, colours, outline or box, capitals, words per line
 * and the animation, played over a sample line. `scale` turns the style's pixel sizes (laid out for a
 * 1080-pixel-wide frame) into preview pixels. With reduced motion it shows one still phrase.
 */
export function CaptionPreview({ captions: c, scale, playing = true }: { captions: CaptionLook; scale: number; playing?: boolean }) {
  const reduced = usePrefersReducedMotion();
  const animated = playing && !reduced && c.animation !== 'NONE';
  const [tick, setTick] = useState(0);
  useEffect(() => {
    if (!playing || reduced) return;
    const timer = window.setInterval(() => setTick((t) => t + 1), WORD_SEC * 1000);
    return () => window.clearInterval(timer);
  }, [playing, reduced]);

  const perPhrase = Math.max(1, c.wordsPerLine * c.lines);
  const phrases = Math.ceil(SAMPLE.length / perPhrase);
  // Each phrase stays up for its words plus a short beat, then the next one starts.
  const steps = perPhrase + 1;
  const phrase = playing && !reduced ? Math.floor(tick / steps) % phrases : 0;
  const active = playing && !reduced ? Math.min(tick % steps, perPhrase - 1) : 1;
  const words = SAMPLE.slice(phrase * perPhrase, phrase * perPhrase + perPhrase);
  // HIGHLIGHT: each phrase takes the next accent; every other phrase without a key word is drawn wholly in it.
  const highlight = c.animation === 'HIGHLIGHT';
  const accent = highlightAccents(c.highlightColor)[phrase % highlightAccents(c.highlightColor).length]!;
  const wholePhrase = highlight && phrase % 2 === 1 && !words.some(isKeyword);
  const lines: string[][] = [];
  for (let i = 0; i < words.length; i += c.wordsPerLine) lines.push(words.slice(i, i + c.wordsPerLine));

  const outline = Math.max(0, c.outlinePx * scale * 1.2);
  const textShadow = [
    outline ? `0 0 ${outline}px ${c.outlineColor}, 0 0 ${outline}px ${c.outlineColor}, 0 0 ${outline / 2}px ${c.outlineColor}` : '',
    c.shadowPx ? `${c.shadowPx * scale * 1.5}px ${c.shadowPx * scale * 1.5}px 0 rgba(0,0,0,0.6)` : '',
  ].filter(Boolean).join(', ');
  const alpha = Math.round((c.backgroundOpacity / 100) * 255).toString(16).padStart(2, '0');
  const entrance = animated && (c.animation === 'BOUNCE' || c.animation === 'SCALE')
    ? `${c.animation === 'BOUNCE' ? 'cn-cap-bounce' : 'cn-cap-scale'} ${c.animation === 'BOUNCE' ? 380 : 260}ms ease-out both` : undefined;

  if (!c.enabled) return null;
  return (
    <div aria-hidden className="pointer-events-none select-none text-center" style={{
      fontFamily: fontStack(c.font), fontWeight: c.bold ? 700 : 400, fontSize: Math.max(8, c.sizePx * scale),
      lineHeight: 1.18, textTransform: c.uppercase ? 'uppercase' : 'none',
    }}>
      <style>{KEYFRAMES}</style>
      {/* A new key per phrase restarts the entrance animation. */}
      <div key={phrase} className="cn-cap-anim" style={{ animation: entrance }}>
        {lines.map((line, row) => (
          <div key={row}>
            <span style={{
              color: c.textColor, textShadow: c.background ? undefined : textShadow || undefined,
              background: c.background ? `${c.backgroundColor}${alpha}` : undefined,
              padding: c.background ? `${0.08 * c.sizePx * scale}px ${0.25 * c.sizePx * scale}px` : undefined,
              borderRadius: c.background ? 0.12 * c.sizePx * scale : undefined, boxDecorationBreak: 'clone', WebkitBoxDecorationBreak: 'clone',
            }}>
              {line.map((word, i) => {
                const index = row * c.wordsPerLine + i;
                const spoken = index === active;
                const hidden = (c.animation === 'WORD_BY_WORD' || highlight) && animated && index > active;
                const filled = c.animation === 'KARAOKE' ? index <= active : (c.animation === 'POP' || c.animation === 'WORD_BY_WORD') && spoken;
                const color = highlight ? (wholePhrase || (c.keywordHighlight && isKeyword(word)) ? accent : c.textColor)
                  : filled || (c.keywordHighlight && isKeyword(word)) ? c.highlightColor : c.textColor;
                return (
                  <React.Fragment key={i}>
                    {i > 0 && ' '}
                    <span style={{
                      color, visibility: hidden ? 'hidden' : undefined, display: 'inline-block',
                      transform: (c.animation === 'POP' || highlight) && spoken ? 'scale(1.14)' : undefined,
                      transition: reduced ? undefined : 'transform 120ms ease-out, color 120ms ease-out',
                    }}>
                      {word}{c.emoji && SYMBOLS[word] ? ` ${SYMBOLS[word]}` : ''}
                    </span>
                  </React.Fragment>
                );
              })}
            </span>
          </div>
        ))}
      </div>
    </div>
  );
}
