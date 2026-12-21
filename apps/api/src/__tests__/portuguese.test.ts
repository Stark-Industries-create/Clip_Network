import { describe, expect, it } from 'vitest';
import { chooseStatCards, emojiFor, fillerRanges, isFillerWord, keywordsOf, starIndex, withoutFillers, type TimedSpeechCue } from '@clip-network/clip-engine';
import { classifyHook, looksPortuguese, topKeywords } from '@clip-network/shared';
import { hookStrength, isFillerLine } from '../engines/editing/clip-context.js';
import { contentSpark } from '../engines/editing/content-signal.js';

/** A cue whose words are evenly spread over its time, as the recogniser gives them. */
function cue(text: string, startSec = 0, endSec = 4): TimedSpeechCue {
  const tokens = text.split(' ');
  const step = (endSec - startSec) / tokens.length;
  return {
    startSec, endSec, text,
    words: tokens.map((token, i) => ({ text: token, startSec: startSec + i * step, endSec: startSec + (i + 1) * step - 0.05 })),
  };
}

describe('Portuguese speech', () => {
  it('is recognised from its words, and English is not', () => {
    expect(looksPortuguese('Então, você não vai acreditar no que aconteceu comigo.')).toBe(true);
    expect(looksPortuguese('So you will not believe what happened to me.')).toBe(false);
    expect(looksPortuguese('Que')).toBe(false);
  });

  it('cuts Portuguese hesitations only in Portuguese speech, and never the verb "é"', () => {
    expect(isFillerWord('Hum,', true)).toBe(true);
    expect(isFillerWord('ahn', true)).toBe(true);
    expect(isFillerWord('éé', true)).toBe(true);
    expect(isFillerWord('é', true)).toBe(false);
    expect(isFillerWord('hum')).toBe(false);
    // As a callback, an index is not a language.
    expect(['um', 'hmm'].every(isFillerWord)).toBe(true);
    const pt = cue('Hum, então eu não sabia que isso é verdade');
    expect(fillerRanges([pt])).toHaveLength(1);
    expect(withoutFillers([pt])[0]!.text).toBe('Então eu não sabia que isso é verdade');
    // "hum" in English speech is left alone.
    expect(fillerRanges([cue('I hum the song when you are not there')])).toEqual([]);
  });

  it('puts Portuguese numbers on stat cards, with reais and "por cento"', () => {
    const cards = chooseStatCards([
      cue('em 3 anos eu ganhei R$50 mil', 0, 4),
      cue('e 70 por cento das pessoas desistem', 5, 9),
      cue('foram 10 milhões de visualizações', 10, 14),
    ], 16).map((card) => card.text);
    expect(cards).toEqual(['3 ANOS', '70%', '10 MILHÕES']);
    expect(chooseStatCards([cue('custa R$ 50 por mês', 0, 3)], 5).map((card) => card.text)).toEqual(['R$50']);
  });

  it('never stars or searches on Portuguese function words', () => {
    expect(starIndex(['você', 'não', 'sabia', 'disso'])).toBe(2);
    expect(keywordsOf('Porque você precisa entender o mercado financeiro')).toEqual(['precisa', 'entender', 'mercado', 'financeiro']);
    expect(topKeywords('mercado mercado porque porque porque você você')).toEqual(['mercado']);
  });

  it('gives Portuguese words their emoji', () => {
    expect(emojiFor('dinheiro')).toBe('1f4b0');
    expect(emojiFor('Kkkkk')).toBe('1f602');
    expect(emojiFor('parabéns!')).toBe('1f389');
  });

  it('reads Portuguese openings for hook type and strength', () => {
    expect(classifyHook('Por que ninguém fala disso?')).toBe('QUESTION');
    expect(classifyHook('Em 3 anos eu fiz 1 milhão')).toBe('NUMBER');
    expect(classifyHook('O segredo que ninguém sabe')).toBe('REVEAL');
    expect(classifyHook('Então, uma vez eu estava em casa')).toBe('STORY_OPEN');
    expect(hookStrength('Você já pensou por que ninguém fala disso?')).toBeGreaterThan(hookStrength('Fala galera, hoje eu vou mostrar uma coisa'));
    expect(hookStrength('Fala galera, hoje eu vou mostrar uma coisa')).toBeLessThan(0);
  });

  it('treats Portuguese backchannel as filler lines, but not a reaction or a real line', () => {
    expect(isFillerLine('Tá bom. Né.')).toBe(true);
    expect(isFillerLine('Então, tipo assim')).toBe(true);
    expect(isFillerLine('É muito difícil')).toBe(false);
  });

  it('scores Portuguese laughter, surprise and stakes', () => {
    expect(contentSpark('kkkkk meu deus')).toBe(7);
    expect(contentSpark('rsrs')).toBe(4);
    expect(contentSpark('ganhei R$ 10 mil')).toBe(2);
    expect(contentSpark('a gente conversou sobre o projeto')).toBe(0);
  });
});
