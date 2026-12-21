import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { SPOKEN_LANGUAGE_CHOICES, SpokenLanguageSchema, spokenLanguageList } from '@clip-network/shared';
import { groupWordsIntoCues } from '@clip-network/clip-engine';
import { planIntervalLanguages, resolveWhisperLanguage, SHORT_INTERVAL_SEC } from '../engines/editing/speech-timing.js';
import { captionLanguages } from '../engines/editing/recording-analysis.js';
import { transcribeWithApi } from '../integrations/hosted-transcription.js';

// Code-switched speech (Nepali with English, Portuguese with English): a recording set to a mix is recognised
// stretch by stretch in whichever language each stretch is in, instead of forcing one language on all of it.

describe('spoken language settings', () => {
  it('reads one language, a mix (main one first) and nothing for auto or bad values', () => {
    expect(spokenLanguageList('pt')).toEqual(['pt']);
    expect(spokenLanguageList('ne+en')).toEqual(['ne', 'en']);
    expect(spokenLanguageList('ne+en+hi')).toEqual(['ne', 'en', 'hi']);
    expect(spokenLanguageList('ne+ne')).toEqual(['ne']);
    expect(spokenLanguageList('auto')).toEqual([]);
    expect(spokenLanguageList('ne+en+hi+pt')).toEqual([]);
    expect(spokenLanguageList('NE+en')).toEqual([]);
    expect(spokenLanguageList(null)).toEqual([]);
  });

  it('accepts every offered choice and rejects anything else', () => {
    for (const choice of SPOKEN_LANGUAGE_CHOICES) expect(SpokenLanguageSchema.safeParse(choice.code).success).toBe(true);
    expect(SPOKEN_LANGUAGE_CHOICES.map(c => c.code)).toEqual(expect.arrayContaining(['pt', 'ne+en', 'pt+en']));
    for (const bad of ['ne+', '+en', 'ne en', 'ne+en+hi+pt', 'english']) expect(SpokenLanguageSchema.safeParse(bad).success).toBe(false);
  });
});

describe('whisper language for a mix', () => {
  it('lets whisper detect per stretch on a multilingual model, and refuses an English-only model', () => {
    expect(resolveWhisperLanguage('/opt/clip-models/base.bin', 'ne+en')).toBe('auto');
    expect(resolveWhisperLanguage('/opt/clip-models/base.bin', 'pt')).toBe('pt');
    expect(() => resolveWhisperLanguage('/opt/clip-models/base.en.bin', 'ne+en')).toThrow(/English-only.*"ne"/);
  });

  it('keeps detections inside the mix and decodes anything else in the main language', () => {
    // Nepali is often detected as Hindi; Hindi is not in the mix, so that stretch is decoded as Nepali.
    expect(planIntervalLanguages(['ne', 'en', 'hi', null, 'ne'], [4, 5, 3, 3, 6], ['ne', 'en']))
      .toEqual(['ne', 'en', 'ne', 'ne', 'ne']);
  });

  it('gives a short blip its neighbours language when they agree, and keeps a real switch', () => {
    const short = SHORT_INTERVAL_SEC - 0.5;
    // A one-word stretch detected as English between two Nepali stretches is Nepali.
    expect(planIntervalLanguages(['ne', 'en', 'ne'], [5, short, 5], ['ne', 'en'])).toEqual(['ne', 'ne', 'ne']);
    // A long English stretch between Nepali stays English.
    expect(planIntervalLanguages(['ne', 'en', 'ne'], [5, 4, 5], ['ne', 'en'])).toEqual(['ne', 'en', 'ne']);
    // Neighbours that disagree, or a short stretch at the edge, keep its own detection.
    expect(planIntervalLanguages(['ne', 'en', 'pt'], [5, short, 5], ['pt', 'en', 'ne'])).toEqual(['ne', 'en', 'pt']);
    expect(planIntervalLanguages(['en', 'ne'], [short, 5], ['ne', 'en'])).toEqual(['en', 'ne']);
  });
});

describe('caption lines for mixed speech', () => {
  it('starts a new line where the language changes and labels lines with one language', () => {
    const cues = groupWordsIntoCues([
      { startSec: 0, endSec: 0.4, text: 'मैले', language: 'ne' },
      { startSec: 0.4, endSec: 0.8, text: 'भने', language: 'ne' },
      { startSec: 0.85, endSec: 1.2, text: 'machine', language: 'en' },
      { startSec: 1.2, endSec: 1.6, text: 'learning', language: 'en' },
    ]);
    expect(cues.map(c => [c.text, c.language])).toEqual([['मैले भने', 'ne'], ['machine learning', 'en']]);
    expect(cues[1]!.words!.every(w => w.language === 'en')).toBe(true);
  });

  it('groups words without a language exactly as before', () => {
    const cues = groupWordsIntoCues([{ startSec: 0, endSec: 0.4, text: 'olá' }, { startSec: 0.4, endSec: 0.8, text: 'pessoal' }]);
    expect(cues).toEqual([{ startSec: 0, endSec: 0.8, text: 'olá pessoal', words: [
      { startSec: 0, endSec: 0.4, text: 'olá' }, { startSec: 0.4, endSec: 0.8, text: 'pessoal' }] }]);
  });
});

describe('platform captions and hosted transcription for a mix', () => {
  afterEach(() => vi.restoreAllMocks());

  it('reads the main language caption track', () => {
    expect(captionLanguages('ne+en')).toBe('ne,ne-orig');
    expect(captionLanguages('pt+en', 'en-US')).toBe('pt,pt-orig');
  });

  it('sends no language to the hosted service for a mix, and the single language otherwise', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'asr-mix-'));
    const file = join(dir, 'window.m4a');
    writeFileSync(file, Buffer.from([0, 1, 2, 3]));
    const forms: FormData[] = [];
    vi.spyOn(globalThis, 'fetch').mockImplementation(async (_url, init) => {
      forms.push(init!.body as FormData);
      return Response.json({ words: [{ word: 'olá', start: 0, end: 0.5 }] });
    });
    const asr = { baseUrl: 'https://asr.example/v1', apiKey: 'k', model: 'whisper-large-v3-turbo' };
    try {
      await transcribeWithApi(asr, file, 60, 'pt+en');
      await transcribeWithApi(asr, file, 60, 'pt');
      expect(forms[0]!.get('language')).toBeNull();
      expect(forms[1]!.get('language')).toBe('pt');
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
