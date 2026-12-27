import { availableParallelism } from 'node:os';
import { execFile } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { copyFile, readFile, writeFile } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';
import { cpuStepMs, groupWordsIntoCues, type TimedSpeechCue, type TimedWord } from '@clip-network/clip-engine';
import { spokenLanguageList } from '@clip-network/shared';

import { runPool } from '../../services/run-pool.js';

export { runPool };
const run = promisify(execFile);
interface SpeechTiming { start: number; end: number; text: string; language?: string }

/**
 * One line of FFmpeg's whisper filter output. FFmpeg does not escape quotes or backslashes inside the
 * spoken text, so a word like `"hello"` makes the line invalid JSON; the text is then read between its
 * `"text":"` marker and the closing `"}`. Lines that still cannot be read are skipped, not fatal.
 */
export function parseWhisperFilterLine(line: string): SpeechTiming | null {
  const trimmed = line.trim();
  if (!trimmed) return null;
  try {
    const parsed = JSON.parse(trimmed) as Partial<SpeechTiming>;
    if (typeof parsed.start === 'number' && typeof parsed.end === 'number' && typeof parsed.text === 'string') {
      return { start: parsed.start, end: parsed.end, text: parsed.text };
    }
  } catch { /* fall through to the lenient read */ }
  const start = /"start"\s*:\s*(-?\d+(?:\.\d+)?)/.exec(trimmed);
  const end = /"end"\s*:\s*(-?\d+(?:\.\d+)?)/.exec(trimmed);
  const textAt = trimmed.indexOf('"text":"');
  const textEnd = trimmed.lastIndexOf('"}');
  if (!start || !end || textAt < 0 || textEnd <= textAt) return null;
  return { start: Number(start[1]), end: Number(end[1]), text: trimmed.slice(textAt + 8, textEnd).replace(/\\"/g, '"') };
}
interface VadPhrase {
  offsets: { from: number; to: number };
  text: string;
}

export function readSpeechIntervals(log: string) {
  // This report comes from the whisper.cpp version pinned in Dockerfile.api.
  const total = /Final speech segments after filtering: (\d+)/.exec(log);
  const intervals = Array.from(log.matchAll(/VAD segment \d+: start = ([\d.]+), end = ([\d.]+)/g),
    ([, start, end]) => ({ start: Number(start), end: Number(end) }));
  if ((!total || Number(total[1]) !== intervals.length) && !(intervals.length === 0 && /no speech detected/i.test(log))) {
    throw new Error('Voice detector returned an incomplete interval list');
  }
  return intervals;
}

/** Silent stretches from an FFmpeg silencedetect log, in seconds. */
export function readSilences(log: string, durationSec: number) {
  const silences: { startSec: number; endSec: number }[] = [];
  let open: number | undefined;
  for (const match of log.matchAll(/silence_(start|end): (-?[0-9.]+)/g)) {
    const t = Math.max(0, Number(match[2]));
    if (match[1] === 'start') open = t;
    else if (open !== undefined) {
      silences.push({ startSec: open, endSec: Math.min(durationSec, t) });
      open = undefined;
    }
  }
  if (open !== undefined && open < durationSec) silences.push({ startSec: open, endSec: durationSec });
  return silences;
}

/**
 * Whisper word times are contiguous: each word starts where the last ended, even across a pause.
 * A word that runs into a detected silence ends where the silence starts, and a word that begins in
 * one starts where it ends. A word that spans a whole silence moves to the side holding most of it.
 * A quiet word can read as silence, so an edit that would leave a word shorter than MIN_WORD_SEC or
 * under 40% of its recognized length is skipped. Edits are in place.
 */
export function snapWordsToPauses(words: { startSec: number; endSec: number }[],
  silences: readonly { startSec: number; endSec: number }[]) {
  const MIN_WORD_SEC = 0.12;
  const apply = (word: { startSec: number; endSec: number }, startSec: number, endSec: number) => {
    const length = endSec - startSec;
    if (length >= MIN_WORD_SEC && length >= 0.4 * (word.endSec - word.startSec)) {
      word.startSec = startSec;
      word.endSec = endSec;
    }
  };
  for (const silence of silences) {
    for (const word of words) {
      const { startSec: a, endSec: b } = silence;
      if (word.startSec < a && word.endSec > b) {
        if (a - word.startSec >= word.endSec - b) apply(word, word.startSec, a);
        else apply(word, b, word.endSec);
      } else if (word.startSec < a && word.endSec > a) {
        apply(word, word.startSec, a);
      } else if (word.startSec >= a && word.startSec < b && word.endSec > b) {
        apply(word, b, word.endSec);
      }
    }
  }
  return words;
}

export function placeSpeechPhrase(phrase: VadPhrase, interval: { start: number; end: number }): SpeechTiming {
  const origin = Math.round(interval.start * 1000);
  return {
    start: origin + Math.max(0, phrase.offsets.from),
    end: Math.min(Math.round(interval.end * 1000), origin + phrase.offsets.to),
    text: phrase.text,
  };
}

/**
 * Label each cue with a voice using scripts/diarize.py. Labels are prefixed with `scope` so labels from
 * different analysis spans never look like the same person. If diarization is unavailable, cues are
 * returned unlabelled and framing falls back to face and mouth-motion evidence alone.
 */
export async function diarizeCues(directory: string, filename: string, cues: TimedSpeechCue[], scope: string,
  signal?: AbortSignal): Promise<TimedSpeechCue[]> {
  if (!cues.length || process.env['SPEAKER_DIARIZATION'] === 'off') return cues;
  try {
    await writeFile(join(directory, 'diarize-cues.json'), JSON.stringify(cues));
    const script = fileURLToPath(new URL('../../../scripts/diarize.py', import.meta.url));
    const { stdout } = await run(process.env['YOUTUBE_SOURCE_PYTHON'] || 'python3', [script, filename, 'diarize-cues.json'],
      { cwd: directory, timeout: cpuStepMs(120_000), maxBuffer: 1024 * 1024, signal });
    const labels = JSON.parse(stdout) as unknown;
    if (!Array.isArray(labels) || labels.length !== cues.length) throw new Error('Diarizer returned the wrong number of labels');
    return cues.map((cue, index) => {
      const label = labels[index];
      return typeof label === 'string' && /^S\d{1,2}$/.test(label) ? { ...cue, speaker: `${scope}:${label}` } : cue;
    });
  } catch (error) {
    if (signal?.aborted) throw error;
    console.warn('Speaker diarization unavailable', error instanceof Error ? error.message : 'unknown error');
    return cues;
  }
}

/**
 * Resolve the whisper language. English-only models (`*.en.bin`) can only decode English, so a request
 * for another language is reported instead of silently producing English-sounding text.
 */
export function resolveWhisperLanguage(model: string, requested = 'auto') {
  // A mix ('ne+en') is decoded with whisper's own detection, checked against the mix (see planIntervalLanguages).
  const languages = spokenLanguageList(requested);
  const language = languages.length === 1 ? languages[0]! : 'auto';
  if (/\.en(\.bin)?$/i.test(model)) {
    const other = languages.find(code => code !== 'en');
    if (other) {
      throw new Error(`The English-only whisper model cannot transcribe "${other}". Configure a multilingual model.`);
    }
    return 'en';
  }
  return language;
}

/** Speech intervals shorter than this take their neighbours' language when both neighbours agree. */
export const SHORT_INTERVAL_SEC = 1.5;

/**
 * The language to decode each speech interval in, for a recording set to a mix such as Nepali with English.
 * Whisper's own detection on each interval is kept when it is one of the mix; anything else becomes the main
 * language (Nepali is often heard as Hindi, and decoding in the wrong language makes whisper translate instead of
 * transcribe). A short interval (a word or two, where detection is least reliable) whose neighbours on both sides
 * agree on another language takes theirs. Pure.
 */
export function planIntervalLanguages(detected: readonly (string | null | undefined)[], lengthsSec: readonly number[],
  allowed: readonly string[]): string[] {
  const primary = allowed[0];
  if (!primary) throw new Error('A language mix needs at least one language');
  const kept = detected.map(code => (code && allowed.includes(code) ? code : primary));
  return kept.map((language, index) => {
    if ((lengthsSec[index] ?? 0) >= SHORT_INTERVAL_SEC) return language;
    const before = kept[index - 1];
    const after = kept[index + 1];
    return before && before === after && before !== language ? before : language;
  });
}

/** 1.5 s per second of audio and at least 150 s on a free server (cpuStepMs), at most 30 minutes. */
export function whisperTimeoutMs(durationSec: number) {
  return Math.min(30 * 60_000, cpuStepMs(Math.max(150_000, Math.round((Number.isFinite(durationSec) ? durationSec : 0) * 1500))));
}

/**
 * Cores this process may really use. Inside a container `availableParallelism()` reports every host core
 * even when `cpus:` limits the container, so the cgroup CPU quota (`cpu.max`, cgroup v2) is read as well.
 */
export function usableCores(quotaFile = '/sys/fs/cgroup/cpu.max') {
  const host = availableParallelism();
  try {
    const [quota, period] = readFileSync(quotaFile, 'utf8').trim().split(/\s+/);
    const cores = Number(quota) / Number(period);
    if (quota !== 'max' && Number.isFinite(cores) && cores > 0) return Math.max(1, Math.min(host, Math.floor(cores)));
  } catch { /* no cgroup v2 quota: not in a container, or no limit */ }
  return host;
}

/**
 * whisper.cpp threads (`WHISPER_THREADS`, 1-16). By default the cores this process may use (container CPU
 * limits included) shared between the worker's parallel jobs, at most 8: more threads than cores only
 * slows every job down.
 */
export function whisperThreads() {
  const jobs = Math.max(1, Number(process.env['WORKER_CONCURRENCY'] ?? 2) || 2);
  const fallback = Math.min(8, Math.max(1, Math.floor(usableCores() / jobs)));
  const value = Number(process.env['WHISPER_THREADS'] ?? fallback);
  return Number.isInteger(value) && value >= 1 && value <= 16 ? value : fallback;
}

/**
 * How the whisper threads of one analysis are split between parallel whisper processes. whisper.cpp
 * gains little from threads past a few cores, so several small processes finish windows sooner than one
 * large one. `WHISPER_THREADS_PER_PROCESS` (1-16, default 2) sets the size of each process.
 */
/**
 * Threads one recording scan may use in total (`WHISPER_SCAN_THREADS`, 1-32). By default every usable core,
 * less two for the render that runs beside it when the worker runs two or more jobs (the quick lane keeps one
 * slot for renders), but never fewer than two. Measured on 8 cores, a scan on all of them finished twice as fast
 * as on its 4-core share; on a 3-core worker, though, whisper's three spinning threads beside a two-thread render
 * made the precise pass 5-7x slower (341 s instead of 45-62 s for a 100 s moment), which is what kept analyses
 * of captioned videos at 10-80 minutes.
 */
export function scanThreadBudget(cores = usableCores(), concurrency = Number(process.env['WORKER_CONCURRENCY'] ?? 2) || 1) {
  const shared = concurrency >= 2 ? Math.max(Math.min(2, cores), cores - 2) : cores;
  const fallback = Math.min(32, shared);
  const value = Number(process.env['WHISPER_SCAN_THREADS'] || fallback);
  return Number.isInteger(value) && value >= 1 && value <= 32 ? value : fallback;
}

/**
 * `WHISPER_GPU=1` (set by the `inference-gpu` image) runs whisper.cpp on an NVIDIA GPU: the encoder, nearly all
 * of the decoding time, moves off the CPU. Without it every call passes `-ng` (CPU only), as before.
 */
export function whisperUsesGpu(env: NodeJS.ProcessEnv = process.env) {
  return ['1', 'true', 'on', 'yes'].includes((env['WHISPER_GPU'] ?? '').trim().toLowerCase());
}

/**
 * The device flags for every whisper-cli call. On the GPU flash attention stays off (`-nfa`): measured on 2 min
 * of a YouTube gaming broadcast (base model, RTX 3050) against the video's own captions, flash attention
 * recovered 60 % of the words with 122 extra (it skipped phrases), without it 71 % with 53 extra (CPU: 37 %,
 * 222 extra), at 4.3 s instead of 3.1 s (CPU 12.5 s).
 */
export function whisperDeviceArgs(env: NodeJS.ProcessEnv = process.env) {
  return whisperUsesGpu(env) ? ['-nfa'] : ['-ng'];
}

/**
 * Parallel whisper processes sharing one GPU (`WHISPER_GPU_PROCESSES`, 1-8, default 2): two keep the GPU busy
 * while the other loads its next file; more only queue on the same device and each holds its own model copy
 * in GPU memory.
 */
export function whisperGpuProcesses(env: NodeJS.ProcessEnv = process.env) {
  const value = Number(env['WHISPER_GPU_PROCESSES'] ?? 2);
  return Number.isInteger(value) && value >= 1 && value <= 8 ? value : 2;
}

export function whisperProcessPlan(budget = scanThreadBudget()) {
  // On a GPU the CPU threads only feed it: a few processes with a few threads each.
  if (whisperUsesGpu()) {
    const processes = whisperGpuProcesses();
    return { processes, threads: Math.max(1, Math.min(4, Math.floor(budget / processes))) };
  }
  const wanted = Number(process.env['WHISPER_THREADS_PER_PROCESS'] ?? 2);
  const perProcess = Number.isInteger(wanted) && wanted >= 1 && wanted <= 16 ? Math.min(wanted, budget) : Math.min(2, budget);
  const processes = Math.max(1, Math.floor(budget / perProcess));
  return { processes, threads: Math.max(1, Math.floor(budget / processes)) };
}

/**
 * `WHISPER_AUDIO_CTX=auto` decodes each clip-caption speech interval with an audio context sized to it instead
 * of whisper's full 30 s window. Measured on 22 s clips of a YouTube broadcast in the worker container (base
 * model, 2 processes x 2 threads): 9.3-20.8 s down to 4.8-9.1 s, the same words (87-98 % token match, the rest
 * mostly capitalisation and numbers), but word starts moved 31-104 ms on average and up to 1.2 s on one word.
 * Off by default for that reason; turn it on where caption speed matters more than exact word highlighting.
 */
export function audioContextMode() {
  return process.env['WHISPER_AUDIO_CTX']?.trim().toLowerCase() === 'auto' ? 'auto' : 'off';
}

/** whisper.cpp audio context (50 per second, plus 64 spare, in steps of 64) for audio this long, at most 1500. Pure. */
export function audioContextFor(seconds: number) {
  const needed = Math.ceil((Math.max(0, seconds) * 50 + 64) / 64) * 64;
  return Math.min(1500, needed);
}

/** `items` in `count` consecutive groups whose sizes differ by at most one. */
export function splitEvenly<T>(items: readonly T[], count: number): T[][] {
  const groups = Math.max(1, Math.min(count, items.length));
  const size = Math.floor(items.length / groups);
  const extra = items.length % groups;
  const out: T[][] = [];
  let at = 0;
  for (let i = 0; i < groups; i++) {
    const take = size + (i < extra ? 1 : 0);
    out.push(items.slice(at, at + take));
    at += take;
  }
  return out.filter((group) => group.length);
}

/** A stretch of speech this long is heard surely enough to keep a language of its own when none was set. */
export const SURE_LANGUAGE_SEC = 8;

/**
 * The language to decode each speech interval in when nobody knows the recording's language: the one most of the
 * speech is in, by time. Only a long stretch keeps another one. On a second or two of shouting whisper's guess
 * wanders ("Jaiyo!" from a crowd in an English clip came back as looping Chinese text). Pure.
 */
export function settleIntervalLanguages(detected: readonly (string | null | undefined)[], lengthsSec: readonly number[]): (string | null)[] {
  const time = new Map<string, number>();
  detected.forEach((code, index) => { if (code) time.set(code, (time.get(code) ?? 0) + (lengthsSec[index] ?? 0)); });
  const main = [...time].sort((a, b) => b[1] - a[1])[0]?.[0] ?? null;
  return detected.map((code, index) => (code && (lengthsSec[index] ?? 0) >= SURE_LANGUAGE_SEC ? code : main));
}

/**
 * The spoken language of an audio file as whisper detects it (`en`, `de`, ...), or null when it cannot tell.
 * Detecting once per recording and passing the code to every window is faster and steadier than `-l auto`
 * on each window, which can also flip language on a window full of game sounds.
 */
export async function detectSpokenLanguage(directory: string, filename: string, model: string, signal?: AbortSignal) {
  const cli = process.env['YOUTUBE_WHISPER_CLI']?.trim();
  if (!cli || /\.en(\.bin)?$/i.test(model)) return /\.en(\.bin)?$/i.test(model) ? 'en' : null;
  try {
    await run('ffmpeg', ['-y', '-hide_banner', '-loglevel', 'error', '-i', filename, '-t', '30', '-vn', '-ar', '16000', '-ac', '1',
      '-c:a', 'pcm_s16le', 'detect.wav'], { cwd: directory, timeout: cpuStepMs(60_000), signal });
    const { stderr } = await run(cli, ['-m', resolve(model), '-t', String(whisperThreads()), ...whisperDeviceArgs(), '-l', 'auto', '-dl',
      '-f', 'detect.wav'], { cwd: directory, timeout: cpuStepMs(120_000), maxBuffer: 1024 * 1024, signal });
    return parseDetectedLanguage(stderr);
  } catch (error) {
    if (signal?.aborted) throw error;
    return null;
  }
}

/** `whisper_full_with_state: auto-detected language: en (p = 0.97)`: the code, when the detection is sure enough. */
export function parseDetectedLanguage(log: string) {
  const match = /auto-detected language: ([a-z]{2,3}) \(p = ([0-9.]+)\)/.exec(log);
  return match && Number(match[2]) >= 0.5 ? match[1]! : null;
}

/**
 * Word-timed speech for an audio file. `precise` (the default, used for clip captions) decodes each speech
 * interval on its own so a phrase never borrows words across a pause, at one full whisper pass per
 * interval. `precise: false` (scanning whole recordings for moments) decodes the voice-detected speech in
 * one pass; whisper maps its times back to the original audio. Clip captions are re-timed precisely at
 * render, so the scan only needs times good enough to place moments, and runs several times faster.
 */
export async function transcribeSpeech(directory: string, filename: string, model: string, duration: number,
  signal?: AbortSignal, spokenLanguage = 'auto', precise = true,
  extra: { threads?: number; silences?: readonly { startSec: number; endSec: number }[] } = {}) {
  // Decoding time grows with the audio: a fixed limit killed whisper on longer recording chunks.
  const options = { cwd: directory, timeout: whisperTimeoutMs(duration), maxBuffer: 1024 * 1024, signal };
  const language = resolveWhisperLanguage(model, spokenLanguage);
  // Code-switched speech ('ne+en'): each speech interval is decoded in its own language (precise captions); the
  // quick scan, one pass over a whole window, keeps the main language so it stays steady.
  const mix = spokenLanguageList(spokenLanguage);
  const mixed = mix.length > 1 && language === 'auto';
  const cli = process.env['YOUTUBE_WHISPER_CLI']?.trim();
  let timings: SpeechTiming[] = [];
  if (cli) {
    const vad = process.env['YOUTUBE_WHISPER_VAD_MODEL']?.trim();
    if (!vad) throw new Error('A voice activity model is required for whisper-cli');
    await run('ffmpeg', ['-y', '-hide_banner', '-loglevel', 'error', '-protocol_whitelist', 'file',
      '-i', filename, '-vn', '-ar', '16000', '-ac', '1', '-c:a', 'pcm_s16le', 'speech.wav'], options);
    const args = ['-m', resolve(model), '-t', String(extra.threads ?? whisperThreads()), ...whisperDeviceArgs(), '-l', mixed ? mix[0]! : language];
    if (!precise) {
      // Greedy decoding (one beam): about a third faster than whisper-cli's five beams, and the scan only
      // places moments; clip captions are decoded again with the default beams.
      await run(cli, [...args, '-bs', '1', '-bo', '1', '-f', 'speech.wav', '--vad', '-vm', resolve(vad), '-ml', '1', '-sow', '-oj', '-np'], options);
      const result = JSON.parse(await readFile(join(directory, 'speech.wav.json'), 'utf8')) as { transcription: VadPhrase[] };
      // Where whisper joins speech segments, word times can overlap or step back slightly: keep them in
      // order, clipped to the audio, and drop words left with no length.
      let previousEnd = 0;
      timings = result.transcription
        .map((phrase) => placeSpeechPhrase(phrase, { start: 0, end: duration }))
        .sort((a, b) => a.start - b.start)
        .flatMap((timing) => {
          const start = Math.max(timing.start, previousEnd);
          const end = Math.min(timing.end, Math.round(duration * 1000));
          if (end - start < 20) return [];
          previousEnd = end;
          return [{ ...timing, start, end }];
        });
    }
    // Only the voice detector's intervals are wanted here: `-d 1` stops whisper after 1 ms of decoding
    // (the detector still reads the whole file), 0.2 s instead of 2.2 s on a 34 s clip.
    const { stderr } = precise ? await run(cli, [...args, '-d', '1', '-f', 'speech.wav', '--vad', '-vm', resolve(vad)], options) : { stderr: '' };
    const intervals = precise ? readSpeechIntervals(stderr) : [];
    const inputs: string[] = [];
    // Each speech interval as its own file (several cut at once).
    inputs.push(...await runPool(intervals, 4, async (interval, index) => {
      const input = `speech-${index}.wav`;
      await run('ffmpeg', ['-y', '-loglevel', 'error', '-ss', String(interval.start), '-i', 'speech.wav',
        '-af', `atrim=duration=${interval.end - interval.start},apad=pad_dur=1`, '-c:a', 'pcm_s16le', input], options);
      return input;
    }));
    if (precise) timings = [];
    if (precise && inputs.length) {
      // Decode each original audio interval independently. A phrase can never borrow words across a pause.
      // One word per segment (`-ml 1 -sow`) gives a time for every word; lines are rebuilt below.
      // whisper runs a full 30 s encoder pass per file, so time grows with the number of speech intervals:
      // the files are shared between several small whisper processes that run at once.
      // A job's share of the cores: renders of several clips run at once, and each taking every core made
      // all of them slower (two parallel renders on 8 cores: captions 23-38 s instead of 12-17 s).
      const plan = whisperProcessPlan(extra.threads ?? whisperThreads());
      // With a short audio context, files of similar length share a process so each gets a tight context.
      const lengthOf = (input: string) => intervals[inputs.indexOf(input)]!.end - intervals[inputs.indexOf(input)]!.start + 1;
      const shortContext = audioContextMode() === 'auto';
      const decodeGroup = (group: string[], code: string) => run(cli, ['-m', resolve(model), '-t', String(plan.threads), ...whisperDeviceArgs(),
        '-l', code, ...(shortContext ? ['-ac', String(audioContextFor(Math.max(...group.map(lengthOf))))] : []),
        '-ml', '1', '-sow', '-oj', '-np', ...group],
      { ...options, timeout: Math.max(options.timeout, Math.min(30 * 60_000, cpuStepMs(60_000 + group.length * 20_000))) });
      /** Files shared between at most `plan.processes` whisper processes, similar lengths together. */
      const decode = (files: string[], code: string) => {
        const sorted = shortContext ? [...files].sort((a, b) => lengthOf(a) - lengthOf(b)) : files;
        const split = splitEvenly(sorted, Math.min(plan.processes, sorted.length));
        return runPool(split, split.length, (group) => decodeGroup(group, code));
      };
      await decode(inputs, mixed ? 'auto' : language);
      const readResult = async (input: string) => JSON.parse(await readFile(join(directory, input + '.json'), 'utf8')) as {
        transcription: VadPhrase[]; result?: { language?: string };
      };
      let languages: string[] | null = null;
      if (mixed) {
        // whisper-cli reports the language it detected for each file in result.language.
        const detected = await Promise.all(inputs.map(async (input) => (await readResult(input)).result?.language));
        languages = planIntervalLanguages(detected, inputs.map((_, index) => intervals[index]!.end - intervals[index]!.start), mix);
        const planned = languages;
        // Intervals whose detection was outside the mix, or a lone short blip, are decoded again in their language.
        for (const code of mix) {
          const again = inputs.filter((_, index) => planned[index] === code && detected[index] !== code);
          if (again.length) await decode(again, code);
        }
      }
      if (!mixed && language === 'auto' && inputs.length > 1) {
        const detected = await Promise.all(inputs.map(async (input) => (await readResult(input)).result?.language));
        const settled = settleIntervalLanguages(detected, inputs.map((_, index) => intervals[index]!.end - intervals[index]!.start));
        for (const code of new Set(settled)) {
          const again = inputs.filter((_, index) => code && settled[index] === code && detected[index] !== code);
          if (again.length) await decode(again, code!);
        }
      }
      for (const [index, input] of inputs.entries()) {
        const result = await readResult(input);
        const code = languages?.[index];
        timings.push(...result.transcription.map((phrase) => ({ ...placeSpeechPhrase(phrase, intervals[index]!), ...(code ? { language: code } : {}) })));
      }
    }
  } else {
    await copyFile(resolve(model), join(directory, 'model.bin'));
    await run('ffmpeg', ['-hide_banner', '-loglevel', 'error', '-protocol_whitelist', 'file', '-i', filename, '-vn',
      '-af', `whisper=model=model.bin:language=${language}:queue=65:max_len=1:use_gpu=false:destination=timings.jsonl:format=json`,
      '-f', 'null', '-'], options);
    timings = (await readFile(join(directory, 'timings.jsonl'), 'utf8')).split(/\r?\n/)
      .flatMap((line) => {
        const timing = parseWhisperFilterLine(line);
        return timing ? [timing] : [];
      });
  }

  const words: TimedWord[] = [];
  for (const timing of timings) {
    const startSec = timing.start / 1000;
    const endSec = Math.min(duration, timing.end / 1000);
    const text = timing.text.trim();
    if (Number.isFinite(startSec) && Number.isFinite(endSec) && endSec > startSec && text) {
      words.push({ startSec, endSec, text, ...(timing.language ? { language: timing.language } : {}) });
    }
  }
  // Whisper word times run together across pauses. Trim them to the pauses the audio actually has
  // (measured here unless the caller already measured them for this audio).
  if (extra.silences) {
    snapWordsToPauses(words, extra.silences);
  } else {
    const { stderr: silenceLog } = await run('ffmpeg', ['-hide_banner', '-protocol_whitelist', 'file', '-i', filename, '-vn',
      '-af', 'silencedetect=n=-35dB:d=0.2', '-f', 'null', '-'], { ...options, maxBuffer: 4 * 1024 * 1024 });
    snapWordsToPauses(words, readSilences(silenceLog, duration));
  }
  // Caption lines carry their words, so captions can follow the speaker word by word.
  return groupWordsIntoCues(words);
}

