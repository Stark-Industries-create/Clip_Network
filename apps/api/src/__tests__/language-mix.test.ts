import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { SPOKEN_LANGUAGE_CHOICES, SpokenLanguageSchema, spokenLanguageList } from '@clip-network/shared';
import { groupWordsIntoCues } from '@clip-network/clip-engine';
import { planIntervalLanguages, resolveWhisperLanguage, settleIntervalLanguages, SHORT_INTERVAL_SEC, transcribeSpeech } from '../engines/editing/speech-timing.js';
import { captionLanguages } from '../engines/editing/recording-analysis.js';
import { heardInWrongScript } from '../engines/editing/render-clip.js';
import { transcribeWithApi } from '../integrations/hosted-transcription.js';

// Code-switched speech (Nepali with English, Portuguese with English): a recording set to a mix is recognised
// stretch by stretch in whichever language each stretch is in, instead of forcing one language on all of it.

/**
 * A stand-in for ffmpeg and whisper-cli at the process boundary. The voice detector reports three speech stretches;
 * whisper with `-l auto` detects Nepali, Hindi and English for them, and with a forced language reports that one.
 * Each decode writes the JSON whisper-cli writes, with a word naming the file and the language it was decoded in.
 */
const whisper = vi.hoisted(() => ({ calls: [] as { command: string; args: string[] }[], autoDetects: ['ne', 'hi', 'en'] }));
vi.mock('node:child_process', async (importOriginal) => {
  const actual = await importOriginal<typeof import('node:child_process')>();
  const { promisify } = await import('node:util');
  const { writeFileSync: write } = await import('node:fs');
  const { join: joinPath } = await import('node:path');
  const fake = async (command: string, args: string[], options: { cwd: string }) => {
    whisper.calls.push({ command, args });
    if (command !== 'fake-whisper-cli') return { stdout: '', stderr: '' };
    if (args.includes('-d')) {
      return { stdout: '', stderr: [0, 1, 2].map(i => `VAD segment ${i}: start = ${i * 3}.00, end = ${i * 3 + 2}.50`).join('\n')
        + '\nFinal speech segments after filtering: 3\n' };
    }
    const code = args[args.indexOf('-l') + 1]!;
    for (const file of args.slice(args.indexOf('-np') + 1)) {
      const index = Number(/speech-(\d+)\.wav/.exec(file)![1]);
      const language = code === 'auto' ? whisper.autoDetects[index]! : code;
      write(joinPath(options.cwd, file + '.json'), JSON.stringify({
        result: { language }, transcription: [{ offsets: { from: 0, to: 600 }, text: ` ${file}:${language}` }],
      }));
    }
    return { stdout: '', stderr: '' };
  };
  return { ...actual, execFile: Object.assign(() => { throw new Error('only the promise form is used'); }, { [promisify.custom]: fake }) };
});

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

describe('a recording whose language nobody set', () => {
  it('follows most of the speech, and keeps a long stretch in its own language', () => {
    expect(settleIntervalLanguages(['en', 'zh', 'en'], [3, 2, 1.5])).toEqual(['en', 'en', 'en']);
    expect(settleIntervalLanguages(['es', 'en', 'pt'], [20, 12, 1])).toEqual(['es', 'en', 'es']);
    expect(settleIntervalLanguages([null, undefined], [2, 2])).toEqual([null, null]);
  });

  it('spots saved caption lines in the wrong script, and nothing else', () => {
    const english = { text: 'was doing at home.' };
    const chinese = { text: '再来一支再来一支再来' };
    expect(heardInWrongScript([english, chinese], 'auto')).toBe(true);
    expect(heardInWrongScript([chinese], 'en')).toBe(true);
    expect(heardInWrongScript([english, { text: '100% ¡Olé!' }], 'en')).toBe(false);
    // A Chinese or Hindi recording with an English word, and a mix a person chose, are as they should be.
    expect(heardInWrongScript([chinese, { text: 'OK' }], 'zh')).toBe(false);
    expect(heardInWrongScript([chinese, { text: 'OK' }], 'auto')).toBe(false);
    expect(heardInWrongScript([english, { text: 'मैले भने' }], 'ne+en')).toBe(false);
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

describe('transcribing a mix, at the process boundary', () => {
  const saved = { ...process.env };
  let dir = '';
  beforeEach(() => {
    whisper.calls.length = 0;
    dir = mkdtempSync(join(tmpdir(), 'mix-'));
    Object.assign(process.env, { YOUTUBE_WHISPER_CLI: 'fake-whisper-cli', YOUTUBE_WHISPER_VAD_MODEL: '/models/vad.bin',
      WHISPER_THREADS: '4', WHISPER_THREADS_PER_PROCESS: '2', WHISPER_AUDIO_CTX: '' });
  });
  afterEach(() => {
    process.env = { ...saved };
    rmSync(dir, { recursive: true, force: true });
  });
  const decodes = () => whisper.calls.filter(c => c.command === 'fake-whisper-cli' && !c.args.includes('-d'))
    .map(c => ({ language: c.args[c.args.indexOf('-l') + 1], files: c.args.slice(c.args.indexOf('-np') + 1) }));

  it('detects per stretch, decodes again only the stretch outside the mix, and labels every line', async () => {
    const cues = await transcribeSpeech(dir, 'clip.wav', '/models/base.bin', 9, undefined, 'ne+en', true, { silences: [] });
    // First pass: every stretch with whisper's detection, shared between at most two processes.
    const all = decodes();
    expect(all.slice(0, 2).every(d => d.language === 'auto')).toBe(true);
    expect(all.slice(0, 2).flatMap(d => d.files).sort()).toEqual(['speech-0.wav', 'speech-1.wav', 'speech-2.wav']);
    // Second pass: only the stretch heard as Hindi, in the main language.
    expect(all.slice(2)).toEqual([{ language: 'ne', files: ['speech-1.wav'] }]);
    expect(cues.map(c => [c.text, c.language, c.startSec])).toEqual([
      ['speech-0.wav:ne', 'ne', 0], ['speech-1.wav:ne', 'ne', 3], ['speech-2.wav:en', 'en', 6]]);
  });

  it('settles one language when none is known, so a short shout is not decoded in another', async () => {
    whisper.autoDetects.splice(0, 3, 'en', 'zh', 'en');
    const cues = await transcribeSpeech(dir, 'clip.wav', '/models/base.bin', 9, undefined, 'auto', true, { silences: [] });
    whisper.autoDetects.splice(0, 3, 'ne', 'hi', 'en');
    expect(decodes().slice(2)).toEqual([{ language: 'en', files: ['speech-1.wav'] }]);
    expect(cues.map(c => c.text)).toEqual(['speech-0.wav:en', 'speech-1.wav:en', 'speech-2.wav:en']);
  });

  it('decodes a single language exactly as before: one pass, forced language, no labels', async () => {
    const cues = await transcribeSpeech(dir, 'clip.wav', '/models/base.bin', 9, undefined, 'pt', true, { silences: [] });
    expect(decodes().map(d => d.language)).toEqual(['pt', 'pt']);
    expect(decodes().flatMap(d => d.files).sort()).toEqual(['speech-0.wav', 'speech-1.wav', 'speech-2.wav']);
    expect(cues.every(c => c.language === undefined)).toBe(true);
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
