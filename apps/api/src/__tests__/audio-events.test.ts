import { mkdtempSync, readFileSync, rmSync, writeFileSync, mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import {
  audioEventPeaks, audioEventsConfig, detectAudioEvents, parseAudioEvents, type AudioEvent,
} from '../engines/editing/audio-events.js';

describe('parseAudioEvents', () => {
  it('drops malformed entries, clamps scores and sorts by time', () => {
    const stdout = JSON.stringify({ events: [
      { t: 12, kind: 'APPLAUSE', score: 1.4 },
      { t: 3, kind: 'LAUGHTER', score: 0.7 },
      { t: 5, kind: 'SNORING', score: 0.9 },
      { t: -1, kind: 'LAUGHTER', score: 0.9 },
      { t: '7', kind: 'LAUGHTER', score: 0.9 },
      { t: 8, kind: 'CHEERING', score: null },
      null, 'junk',
      { t: 9, kind: 'SCREAMING', score: -0.2 },
    ] });
    expect(parseAudioEvents(stdout)).toEqual([
      { t: 3, kind: 'LAUGHTER', score: 0.7 },
      { t: 9, kind: 'SCREAMING', score: 0 },
      { t: 12, kind: 'APPLAUSE', score: 1 },
    ]);
  });

  it('rejects output that is not an events object', () => {
    expect(() => parseAudioEvents('not json')).toThrow(/invalid JSON/);
    expect(() => parseAudioEvents('null')).toThrow(/no events/);
    expect(() => parseAudioEvents('{"events":{}}')).toThrow(/no events/);
    expect(parseAudioEvents('{"events":[]}')).toEqual([]);
  });
});

describe('audioEventPeaks', () => {
  const event = (t: number, kind: AudioEvent['kind'], score: number): AudioEvent => ({ t, kind, score });

  it('returns the strongest moment of each reaction cluster', () => {
    const events = [
      event(10, 'LAUGHTER', 0.6), event(12, 'LAUGHTER', 0.9), event(17, 'APPLAUSE', 0.95),
      event(40, 'CHEERING', 0.7), event(44, 'SCREAMING', 0.8),
    ];
    // 17 s applause weighs 0.855 < 0.9 laughter at 12 s; 40 s cheering 0.63 vs screaming 0.64.
    expect(audioEventPeaks(events)).toEqual([12, 44]);
  });

  it('drops weak events and splits groups past the gap', () => {
    const events = [event(30, 'LAUGHTER', 0.8), event(5, 'LAUGHTER', 0.8), event(20, 'SCREAMING', 0.6)];
    // Screaming 0.6 x 0.8 = 0.48 falls below 0.5, so 5 s and 30 s are separate moments.
    expect(audioEventPeaks(events)).toEqual([5, 30]);
    expect(audioEventPeaks(events, { gapSec: 30 })).toEqual([5]);
    expect(audioEventPeaks(events, { minScore: 0.4, gapSec: 15 })).toEqual([5]);
    expect(audioEventPeaks([])).toEqual([]);
  });
});

describe('audioEventsConfig', () => {
  it('is off unless enabled', () => {
    expect(audioEventsConfig({})).toBeNull();
    expect(audioEventsConfig({ AUDIO_EVENTS_ENABLED: 'false' })).toBeNull();
  });

  it('picks the interpreter, model and threshold from the environment', () => {
    const base = audioEventsConfig({ AUDIO_EVENTS_ENABLED: 'true' });
    expect(base).toMatchObject({ python: 'python3', minScore: 0.3 });
    expect(base?.model).toBeUndefined();
    expect(base?.script.replace(/\\/g, '/')).toMatch(/apps\/api\/scripts\/audio-events\.py$/);
    expect(readFileSync(base!.script, 'utf8')).toContain('yamnet');

    expect(audioEventsConfig({ AUDIO_EVENTS_ENABLED: 'true', PYTHON: '/usr/bin/python3.11' })?.python).toBe('/usr/bin/python3.11');
    expect(audioEventsConfig({
      AUDIO_EVENTS_ENABLED: 'true', PYTHON: 'py', AUDIO_EVENTS_PYTHON: '/opt/tf/bin/python',
      AUDIO_EVENTS_MODEL: '/models/yamnet', AUDIO_EVENTS_MIN_SCORE: '0.45',
    })).toMatchObject({ python: '/opt/tf/bin/python', model: '/models/yamnet', minScore: 0.45 });
    expect(audioEventsConfig({ AUDIO_EVENTS_ENABLED: 'true', AUDIO_EVENTS_MIN_SCORE: 'abc' })?.minScore).toBe(0.3);
  });
});

describe('detectAudioEvents', () => {
  let directory: string;

  beforeAll(() => {
    mkdirSync(join(process.cwd(), 'data'), { recursive: true });
    directory = mkdtempSync(join(process.cwd(), 'data', 'audio-events-test-'));
    // A stand-in sidecar: echoes its arguments back as events so the call contract is checked.
    writeFileSync(join(directory, 'fake.mjs'), `
const [wav, ...rest] = process.argv.slice(2);
const flag = (name) => rest[rest.indexOf(name) + 1];
if (wav.endsWith('broken.wav')) { process.stderr.write('Traceback\\nValueError: bad wav\\n'); process.exit(3); }
const offset = Number(flag('--offset'));
const model = rest.includes('--model') ? flag('--model') : null;
console.log(JSON.stringify({ events: [
  { t: offset + 4, kind: 'APPLAUSE', score: Number(flag('--min-score')) },
  { t: offset + 1, kind: model === 'local-yamnet' ? 'LAUGHTER' : 'CHEERING', score: 0.9 },
] }));
`);
  });

  afterAll(() => rmSync(directory, { recursive: true, force: true }));

  it('runs the sidecar and returns its events', async () => {
    const config = { python: process.execPath, script: join(directory, 'fake.mjs'), model: 'local-yamnet', minScore: 0.35 };
    await expect(detectAudioEvents(join(directory, 'audio.wav'), config, { offsetSec: 100 })).resolves.toEqual([
      { t: 101, kind: 'LAUGHTER', score: 0.9 },
      { t: 104, kind: 'APPLAUSE', score: 0.35 },
    ]);
    const { model: _model, ...noModel } = config;
    expect((await detectAudioEvents('audio.wav', noModel))[0]).toEqual({ t: 1, kind: 'CHEERING', score: 0.9 });
  });

  it('throws with the last stderr line when the sidecar fails', async () => {
    const config = { python: process.execPath, script: join(directory, 'fake.mjs'), minScore: 0.3 };
    await expect(detectAudioEvents('broken.wav', config)).rejects.toThrow(/\(3\): ValueError: bad wav/);
  });
});
