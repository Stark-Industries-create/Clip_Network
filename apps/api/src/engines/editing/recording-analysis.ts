import { execFile } from 'node:child_process';
import { mkdir, mkdtemp, readdir, readFile, rm, stat } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { basename, join } from 'node:path';
import { promisify } from 'node:util';
import { cpuStepMs, groupWordsIntoCues, SENTENCE_END, timedWords, type TimedSpeechCue, type TimedWord } from '@clip-network/clip-engine';
import { hostedTranscriptionPaused, noteHostedFailure, transcribeWithApi, type HostedTranscriptionConfig } from '../../integrations/hosted-transcription.js';
import { LLM_CLIP_LINE_SLACK_SEC, LLM_CLIP_MAX_SEC, LLM_CLIP_MIN_SEC, rankWithLlm, type HighlightLlmConfig, type LlmPick } from '../../integrations/llm-highlights.js';
import { createPresignedS3Url, type S3StorageConfig } from '../../integrations/storage.js';
import { UnreadableMediaError } from './media-errors.js';
import { AUTO_CLIP_LENGTHS, longestClipSec, spokenLanguageList, type ClipLengths } from '@clip-network/shared';
import { timeCaptionWords } from './caption-alignment.js';
import { classifySegment, clipsAllowedThisRun, clipSlots, padToPauses, realtimeFactor, selectHighlight, selectHighlights, type SelectedHighlight } from './source-automation.js';
import { detectSpokenLanguage, diarizeCues, readSilences, snapWordsToPauses, transcribeSpeech, whisperProcessPlan } from './speech-timing.js';
import { runPool } from '../../services/run-pool.js';
import { extendForContext, shiftCue, spokenText, trimFillerEdges, withFlow } from './clip-context.js';
import { readRecordingSignals } from './youtube-source.js';
import { AUDIO_SOURCE_PRINTS, downloadAudioRanges, fallbackAudioArgs, parseAudioSource } from './fast-audio.js';
import { downloadHlsMedia, hlsAudioPlaylist } from './fast-section.js';
import { recordStages } from '../../services/stage-stats.js';
import { bestPerStretch, captionFirstPassRefines, contiguousRuns, firstPassTopWindows, firstPassWindows, firstPassWorthIt, MAX_LOCAL_REFINES, refinedCacheName, refinesNeeded } from './first-pass.js';
import { replaySlices, type ReplaySlice } from './viewer-interest.js';
import { shareableMedia, shareScan, type ScanPlan } from './shared-scan.js';
import { audioEventPeaks, audioEventsConfig, detectAudioEvents } from './audio-events.js';
import { cascadeEnabled, discoverHighlights, discoveryTierFor, modelPrices, type CascadeCost } from '../discovery/cascade.js';
import { getJudgeConfig } from '../discovery/judge.js';
import type { PrismaClient } from '@prisma/client';
import { isYouTubeBlocked, noteYouTubeBlocked, YOUTUBE_BLOCKED_REASON, YOUTUBE_RETRY_AFTER_BLOCK_MS, youTubeAccessArgs, youTubeProxied } from './yt-dlp-access.js';
import { fetchLiveAudioWindow, LiveBlockedError, NotLiveError } from './live-fetch.js';

/** A pause this long in caption audio is treated as the end of a sentence. */
const CAPTION_SENTENCE_PAUSE_SEC = 0.45;

const run = promisify(execFile);

/** Whisper runs on audio windows of this length so each call stays well inside its timeout. */
const WHISPER_WINDOW_SEC = 120;
/** Hosted transcription windows: ten minutes of mono 32 kbps audio is about 2.4 MB per upload. */
const HOSTED_WINDOW_SEC = 600;
/** Audio signals and diarization run per window so a long stream never loads into memory at once. */
const SIGNAL_WINDOW_SEC = 600;
/** Audio context kept around each candidate when it is re-transcribed for exact sentence edges. */
const REFINE_CONTEXT_SEC = 20;
/** Names words a hosted service heard. The render does not reuse them yet: their timing is still to be compared with whisper's. */
const HOSTED_SPEECH = 'hosted';

/** A moment's precise transcript in the analysis's seconds: which model heard it, and the stretch it has every word of. */
interface RefinedSpeech {
  absolute: TimedSpeechCue[];
  localPauses: { startSec: number; endSec: number }[];
  model: string;
  span: { startSec: number; endSec: number };
}

/** What a transcript of [from, to] holds whole: a word may be cut in half where the audio was, except at the recording's own ends. Pure. */
export function wholeWordsSpan(from: number, to: number, durationSec: number) {
  return { startSec: from <= 0 ? 0 : from + 1, endSec: to >= durationSec ? durationSec : to - 1 };
}

export interface AnalysisCost {
  /** CAPTIONS: the platform's own transcript. WHISPER: the full recording was transcribed here. */
  transcriptSource: 'CAPTIONS' | 'WHISPER';
  /** Who transcribes audio for this workspace's plan (transcriptionRouteFor); unused when captions cover it. */
  transcriptionRoute?: TranscriptionRoute;
  /** LLM: moments chosen by the language model. RULES: the built-in ranking. CASCADE: the discovery cascade (DISCOVERY_CASCADE=on). */
  rankedBy: 'LLM' | 'RULES' | 'CASCADE';
  /** Stage counts, model use, dollars and timings of the discovery cascade, when it ran. */
  discovery?: CascadeCost;
  /**
   * Rankers that were configured but failed, so a cheaper one ranked instead (CASCADE, then LLM, then RULES).
   * Recorded so a silent quality drop shows up in the analysis cost and the ANALYSIS_STEPS log.
   */
  rankingFallbacks?: { ranker: 'CASCADE' | 'LLM'; reason: string }[];
  /** Laughter, applause and cheering moments found in the audio (AUDIO_EVENTS_ENABLED=true). */
  audioEventPeaks?: number;
  recordingSec: number;
  wallSec: number;
  audioBytes: number;
  /** Seconds of audio that went through local whisper (whole recording, or candidate windows only). */
  whisperAudioSec: number;
  /** Seconds of audio sent to the hosted transcription API. */
  hostedAsrSec: number;
  llmInputTokens: number;
  llmOutputTokens: number;
  captionWords: number;
  /** Refined moments that kept the platform caption words, timed by the recognizer (caption-alignment.ts). */
  captionWordsKept?: number;
  candidatesRefined: number;
  /** Language whisper detected once for the recording, when it was not set on the creator. */
  detectedLanguage?: string | null;
  /** Windows transcribed, windows left out as near-silent, and parallel whisper processes used. */
  windowsTranscribed?: number;
  windowsSkipped?: number;
  /** Windows other workers transcribed (shared-scan.ts). */
  windowsHelped?: number;
  /** Windows a long recording's energy gate left untranscribed (transcriptionBudget). */
  windowsGated?: number;
  /** Windows a first pass transcribed (first-pass.ts). */
  firstPassWindows?: number;
  /** A quick first pass on a recording without a whisper scan: how many moments it refined (first-pass.ts). */
  firstPassRefined?: number;
  /** The audio came in parallel byte ranges (fast-audio.ts) rather than through yt-dlp. */
  audioRanged?: boolean;
  whisperProcesses?: number;
  /** Wall time per step in milliseconds (meta, captions, audio, signals, transcribe, diarize, rank, refine, write). */
  stepsMs?: Record<string, number>;
  /** Wall time of each transcribed window in milliseconds; windows reloaded from saved progress are left out. */
  windowMs?: number[];
}

/** Collects wall time per named step: each call charges the time since the previous call to `name`. */
export function stepTimer(start = Date.now()) {
  const steps: Record<string, number> = {};
  let mark = start;
  return {
    steps,
    step(name: string) {
      const now = Date.now();
      steps[name] = (steps[name] ?? 0) + (now - mark);
      mark = now;
    },
  };
}

export interface AnalysisRequest {
  platform: string;
  videoUrl: string;
  /**
   * A media file read directly instead of through yt-dlp: an uploaded recording's signed storage URL. Its length comes
   * from ffprobe and it has no platform captions, so the whole recording is transcribed.
   */
  mediaUrl?: string;
  title: string;
  spokenLanguage: string;
  requiredTopics: readonly string[];
  bannedKeywords: readonly string[];
  /** Compliance-aware quality score used by selection (0 rejects). */
  score: (transcript: string) => number;
  /**
   * Clip lengths the rule-based picker aims for; the automatic preset when left out. Shared analyses
   * (sharedAnalysis) leave it out on purpose: their candidates serve every workspace, and each workspace then
   * keeps only the ones that fit its own lengths and fills the rest with its own rule scan (chooseForWorkspace).
   */
  lengths?: ClipLengths;
  /** Most moments to refine with this server's own whisper: a part's share of MAX_LOCAL_REFINES. */
  maxRefines?: number;
  /** Longest recording the workspace plan allows, in seconds. */
  maxRecordingSec: number;
  /**
   * Candidates to keep per clip slot. Shared analyses keep a wider pool (for example 3) so every
   * workspace can pick its own best moments under its own rules.
   */
  candidatePool?: number;
  /** Benchmarks only: ignore platform captions so the whole recording goes through transcription. */
  skipCaptions?: boolean;
  /**
   * Scan a long recording without captions only where its audio signals are strongest, and return a `partial`
   * outcome with the best moments there (first-pass.ts). Set while the recording has no clips yet.
   */
  firstPass?: boolean;
  /**
   * When the platform published the recording (ms since epoch), if known. Captions are waited for only within
   * CAPTION_WAIT_MS of the earlier of this and the first analysis attempt, so an old upload never waits.
   */
  publishedAtMs?: number;
  /** Called with how far the scan is (0-1) as it goes; it must not throw. */
  onProgress?: (fraction: number) => void;
  /** Plan of the workspace that asked for the analysis: how deep the discovery cascade evaluates. */
  planTier?: string;
  /** Use the hosted transcription service whatever the plan (a Free workspace's first video, fast-first-video.ts). */
  fastTranscription?: boolean;
  /** Most seconds of audio this analysis may send to the hosted service; the rest is transcribed locally. */
  hostedBudgetSec?: number;
  /** Called with the seconds of each piece of audio the hosted service transcribed; it must not throw. */
  onHostedAudio?: (sec: number) => void;
  /** Chat bursts during the broadcast, in recording seconds (live chat capture, chat-activity.ts). */
  chatPeaks?: readonly number[];
  /** Moments viewers clipped on the platform, strongest first, in recording seconds (Twitch Get Clips, twitch-clips.ts). */
  viewerClipPeaks?: readonly number[];
  /**
   * Only this part of the recording (seconds from its start). Its audio alone is downloaded and analysed,
   * the plan is charged its length, and every time in the output is still measured from the recording's start.
   */
  segment?: { startSec: number; endSec: number } | null;
  /**
   * Called once with moments picked from the platform's captions alone, seconds after the analysis starts and long
   * before the audio is in, so people can watch the original moments while the clips are made. Recording seconds.
   * It must not throw.
   */
  onDraftMoments?: (moments: DraftMoment[]) => void;
  /**
   * The broadcast is still live (live clipping, docs/LIVE_CLIPPING_PLAN.md): `segment` is the window to analyse and
   * `edgeSec` the live edge in stream seconds, which stands in for the recording's length. The window's audio comes
   * from the live HLS playlist by segment number (live-fetch.ts), and captions and the heatmap are skipped (a live
   * stream has neither), so every window is transcribed.
   */
  live?: { edgeSec: number; audioPlaylistUrl?: string; proxy?: string | null } | null;
}

/** Reason shown while a live window waits because the broadcast is no longer served live. */
export const LIVE_ENDED_REASON = 'The broadcast is no longer live. Its replay is clipped once it is ready.';

/** A moment picked from captions alone, before the full analysis: what is said and where, in recording seconds. */
export interface DraftMoment { startSec: number; endSec: number; transcript: string }

/** The first look at a captioned recording: its strongest moments by what is said. Pure, for tests. */
/** Recording-second times inside the analysed part, in part seconds (offsetSec 0 for a whole recording). */
export function toPartSeconds(times: readonly number[] | undefined, offsetSec: number, durationSec: number): number[] {
  return (times ?? []).map((t) => t - offsetSec).filter((t) => Number.isFinite(t) && t >= 0 && t <= durationSec);
}

export function draftMoments(words: readonly TimedWord[], durationSec: number, offsetSec: number, score: (text: string) => number): DraftMoment[] {
  const cues = punctuateByPauses(groupWordsIntoCues([...words].map((word) => ({ ...word })), 32, CAPTION_SENTENCE_PAUSE_SEC), CAPTION_SENTENCE_PAUSE_SEC);
  if (!cues.length) return [];
  const picks = selectHighlights({ durationSec, cues, beats: [], peaks: [], scenes: [], pauses: [] }, score, clipSlots(durationSec) + 2);
  return [...picks].sort((a, b) => b.rank - a.rank).map((pick) => ({
    startSec: Math.round((pick.startSec + offsetSec) * 100) / 100,
    endSec: Math.round((pick.endSec + offsetSec) * 100) / 100,
    transcript: pick.transcript.slice(0, 280),
  }));
}

/**
 * How long the audio download may take: the whole recording's audio, even when only a part is analysed. A part
 * fetched with yt-dlp's `--download-sections` is read through ffmpeg at about real time (1.7x measured on a YouTube
 * broadcast: 10 minutes for a 20-minute part), while the whole file's audio comes many times faster (a 5.5-hour
 * broadcast in about 2 minutes). So the whole audio is downloaded and the part is cut from it locally.
 */
export function audioDownloadTimeoutMs(recordingSec: number) {
  return Math.max(300_000, recordingSec * 400);
}

/** Times in an analysis of a segment, moved to count from the recording's start. Pure, for tests. */
export function shiftManifestToRecording<M extends {
  durationSec: number; cues: TimedSpeechCue[]; beats: number[]; peaks: number[]; scenes: number[];
  pauses: { startSec: number; endSec: number }[]; replay?: ReplaySlice[]; reactions?: number[];
}, H extends { startSec: number; endSec: number }>(manifest: M, highlights: H[], offsetSec: number, recordingSec: number) {
  const at = (t: number) => t + offsetSec;
  return {
    manifest: {
      ...manifest,
      durationSec: Math.max(recordingSec, at(manifest.durationSec)),
      cues: manifest.cues.map((cue) => ({
        ...cue, startSec: at(cue.startSec), endSec: at(cue.endSec),
        ...(cue.words ? { words: cue.words.map((word) => ({ ...word, startSec: at(word.startSec), endSec: at(word.endSec) })) } : {}),
      })),
      beats: manifest.beats.map(at), peaks: manifest.peaks.map(at), scenes: manifest.scenes.map(at),
      pauses: manifest.pauses.map((pause) => ({ startSec: at(pause.startSec), endSec: at(pause.endSec) })),
      ...(manifest.replay ? { replay: manifest.replay.map((s) => ({ ...s, startSec: at(s.startSec), endSec: at(s.endSec) })) } : {}),
      ...(manifest.reactions ? { reactions: manifest.reactions.map(at) } : {}),
    },
    // A highlight's own cues count from the highlight's start, so only its edges move; its precise words (absolute) move too.
    highlights: highlights.map((highlight) => {
      const { speech, speechSpan } = highlight as { speech?: TimedSpeechCue[]; speechSpan?: { startSec: number; endSec: number } };
      return {
        ...highlight, startSec: at(highlight.startSec), endSec: at(highlight.endSec),
        ...(speech ? { speech: speech.map((cue) => ({
          ...cue, startSec: at(cue.startSec), endSec: at(cue.endSec),
          ...(cue.words ? { words: cue.words.map((word) => ({ ...word, startSec: at(word.startSec), endSec: at(word.endSec) })) } : {}),
        })) } : {}),
        ...(speechSpan ? { speechSpan: { startSec: at(speechSpan.startSec), endSec: at(speechSpan.endSec) } } : {}),
      };
    }),
  };
}

/** A requested segment kept inside the recording; null when it leaves less than a clip's worth. */
export function clampSegment(segment: { startSec: number; endSec: number } | null | undefined, recordingSec: number) {
  if (!segment) return null;
  const startSec = Math.max(0, Math.floor(segment.startSec));
  const endSec = Math.min(recordingSec, Math.ceil(segment.endSec));
  return endSec - startSec >= 60 ? { startSec, endSec } : null;
}

/** Longest clip the discovery cascade proposes; each workspace's own length range then filters (DISCOVERY_MAX_CLIP_SEC). */
function discoveryBand(env: NodeJS.ProcessEnv = process.env) {
  const max = Number(env['DISCOVERY_MAX_CLIP_SEC']);
  const maxSec = Number.isFinite(max) && max >= 20 && max <= 180 ? max : 90;
  return { minSec: 10, targetSec: Math.min(30, maxSec), maxSec };
}

export type AnalysisOutcome =
  /** `partial`: a first pass; the recording is analysed again for the rest (first-pass.ts). */
  | { status: 'READY'; cost: AnalysisCost; partial?: boolean }
  /**
   * `unreachable`: the platform returned no recording at all (blocked, removed or private), not one still processing.
   * `blocked`: YouTube refused this server itself (a bot check), so every recording fails the same way until access is fixed.
   * `permanent`: checking again cannot help (the part asked for is not in the recording).
   */
  | { status: 'NOT_READY'; reason: string; unreachable?: boolean; blocked?: boolean; permanent?: boolean }
  | { status: 'TOO_LONG'; durationSec: number };

/**
 * Words from a YouTube json3 caption track. Auto-generated tracks time every word (tOffsetMs); a word
 * ends where the next one starts, or where its caption event ends. Manual tracks time whole lines, which
 * are shared across their words by length.
 */
export function parseJson3Words(json: unknown): TimedWord[] {
  const events = (json as { events?: { tStartMs?: number; dDurationMs?: number; segs?: { utf8?: string; tOffsetMs?: number }[] }[] })
    ?.events ?? [];
  const words: TimedWord[] = [];
  // Styled tracks draw each line once per pen (outline and fill): the same start and text twice. Read it once.
  const seen = new Set<string>();
  for (const event of events) {
    if (typeof event.tStartMs !== 'number' || !event.segs?.length) continue;
    const eventEnd = (event.tStartMs + (event.dDurationMs ?? 0)) / 1000;
    // Zero-width spaces pad styled lines; String.trim keeps them, so they would count as words. Joiners (ZWNJ, ZWJ)
    // spell Persian, Indic and emoji words, so they stay, unless a segment is nothing else.
    const segs = event.segs.map(seg => ({ ...seg, utf8: (seg.utf8 ?? '').replace(/[\u200B\u2060\uFEFF]/g, '').replace(/^[\u200C\u200D\s]+$/, '') }))
      .filter(seg => seg.utf8.trim() && seg.utf8 !== '\n');
    const signature = `${event.tStartMs}|${segs.map(seg => `${seg.tOffsetMs ?? 0}:${seg.utf8.trim()}`).join(' ')}`;
    if (seen.has(signature)) continue;
    seen.add(signature);
    const timed = segs.some(seg => typeof seg.tOffsetMs === 'number');
    if (!timed) {
      const text = segs.map(seg => seg.utf8).join('').replace(/\s+/g, ' ').trim();
      if (text) words.push(...timedWords({ startSec: event.tStartMs / 1000, endSec: Math.max(eventEnd, event.tStartMs / 1000 + 0.2), text }));
      continue;
    }
    segs.forEach((seg, index) => {
      const startSec = (event.tStartMs! + (seg.tOffsetMs ?? 0)) / 1000;
      const next = segs[index + 1];
      const endSec = next ? (event.tStartMs! + (next.tOffsetMs ?? 0)) / 1000 : eventEnd;
      for (const text of seg.utf8!.trim().split(/\s+/)) {
        if (text) words.push({ startSec, endSec: Math.max(startSec + 0.05, endSec), text });
      }
    });
  }
  words.sort((a, b) => a.startSec - b.startSec);
  for (let i = 0; i < words.length - 1; i++) words[i]!.endSec = Math.min(words[i]!.endSec, Math.max(words[i]!.startSec + 0.05, words[i + 1]!.startSec));
  return words;
}

/**
 * Automatic captions have no punctuation or capitals, but selection looks for sentence edges. A pause of
 * `pauseSec` or more is treated as a sentence end: the line before it gets a period and the line after
 * it a capital. Exact punctuation comes later, when candidates are re-transcribed.
 */
/** Share of lines ending on a sentence end above which captions count as punctuated by a person. */
const PUNCTUATED_SHARE = 0.05;

export function punctuateByPauses(cues: TimedSpeechCue[], pauseSec = 0.6): TimedSpeechCue[] {
  // Punctuated captions end a good share of their lines on a sentence end. Automatic ones end almost none, but a
  // single "5 a.m." or "Dr." among thousands of lines once made a whole recording count as punctuated: it got one
  // sentence end in 2,974 lines, so every clip of it read as opening and closing mid-thought.
  const ended = cues.filter(cue => /[.!?।]$/.test(cue.text.trim())).length;
  if (ended > 0 && ended >= cues.length * PUNCTUATED_SHARE) return cues;
  return cues.map((cue, index) => {
    const next = cues[index + 1];
    const previous = cues[index - 1];
    const ends = !next || next.startSec - cue.endSec >= pauseSec;
    const starts = !previous || cue.startSec - previous.endSec >= pauseSec;
    let text = cue.text.trim();
    if (starts) text = text.charAt(0).toLocaleUpperCase() + text.slice(1);
    if (ends) text = `${text}.`;
    return { ...cue, text };
  });
}

/**
 * Input options for a file someone uploaded or imported, read from storage by URL. ffmpeg picks the demuxer from
 * the bytes, not the name, so without these a playlist (HLS, concat, ...) named `source.mp4` would make the worker
 * fetch whatever URLs it lists, internal ones included. Only plain container formats are opened, over HTTP(S).
 */
export const UNTRUSTED_MEDIA_INPUT = [
  '-protocol_whitelist', 'http,https,tcp,tls,crypto',
  '-format_whitelist', 'mov,mp4,m4a,3gp,3g2,mj2,matroska,webm,flv,mpegts,avi,wav,mp3,aac,ogg,flac',
] as const;

/** Length of a media file at a URL, in seconds, or null when ffprobe cannot tell (it reads only what it needs). */
export async function probeDurationSec(url: string) {
  const { stdout } = await run('ffprobe', ['-v', 'error', ...UNTRUSTED_MEDIA_INPUT, '-show_entries', 'format=duration', '-of', 'csv=p=0', url],
    { timeout: 60_000, maxBuffer: 64 * 1024 }).catch((error: unknown) => {
      // The file was fetched but is not a readable video: no length (the caller says so). A network or storage
      // failure is thrown as before, so it is retried.
      const text = error instanceof Error ? `${error.message} ${String((error as { stderr?: unknown }).stderr ?? '')}` : String(error);
      if (/Invalid data found|moov atom not found|could not find codec|Invalid argument|End of file/i.test(text)) return { stdout: '' };
      throw error;
    });
  // Whole seconds, as platforms report them: later steps build timers and cut points from this figure, and nothing
  // after the last whole second is cut off by more than a frame or two of silence.
  const seconds = Math.floor(Number(stdout.trim()));
  return Number.isFinite(seconds) && seconds > 0 ? seconds : null;
}

/** The language of a caption file yt-dlp wrote (captions.en.json3, captions.hi-orig.json3), or null. */
export function captionFileLanguage(name: string) {
  return baseLanguage(/^captions\.([A-Za-z]{2,3}(?:[-_][A-Za-z]+)?)(?:-orig)?\.json3$/.exec(name)?.[1]);
}

/** yt-dlp caption language list for a creator's spoken language. */
export function captionLanguages(spokenLanguage: string, originalLanguage?: string | null) {
  // "-orig" is YouTube's automatic transcript in the spoken language (not a machine translation).
  // An auto-dubbed video also has an "-orig" track for every dub (ar-orig, de-orig, ...), so "auto" asks for the
  // video's own language when YouTube reports it.
  // A mix ('ne+en') reads the main language's track: YouTube has one automatic transcript per video.
  const language = spokenLanguage === 'auto' ? baseLanguage(originalLanguage) : spokenLanguageList(spokenLanguage)[0] ?? null;
  return language ? `${language},${language}-orig` : '.*-orig';
}

/** "en-US" -> "en"; null for a missing or unusable value. YouTube caption codes use the base language. */
function baseLanguage(language: string | null | undefined) {
  const base = typeof language === 'string' ? language.trim().toLowerCase().split(/[-_]/)[0] : '';
  return base && /^[a-z]{2,3}$/.test(base) ? base : null;
}

/**
 * The caption file to read, from the json3 files yt-dlp wrote (captions.<lang>.json3). A creator-uploaded track
 * (punctuated) wins over the automatic one. Several automatic tracks in different languages mean an auto-dubbed
 * video whose language is unknown: none is trusted, so the recording is transcribed instead.
 */
export function chooseCaptionFile(files: readonly string[]) {
  const json3 = files.filter(name => name.endsWith('.json3'));
  const uploaded = json3.filter(name => !name.includes('-orig'));
  if (uploaded.length === 1) return uploaded[0];
  if (uploaded.length > 1) return null;
  return json3.length === 1 ? json3[0] : null;
}

/**
 * yt-dlp arguments that write the recording's caption tracks as captions.<lang>.json3. Each track is its own request,
 * and YouTube often refuses a machine-translated one (HTTP 429) while serving the original transcript ("-orig"):
 * --ignore-errors keeps one refused track from stopping the rest. Warnings stay on, so a refusal can be told apart
 * from a recording that has no captions yet.
 */
export function captionDownloadArgs(baseArgs: readonly string[], languages: string, videoUrl: string) {
  return [...baseArgs.filter(arg => arg !== '--no-warnings'), '--ignore-errors', '--skip-download', '--write-subs', '--write-auto-subs',
    '--sub-format', 'json3', '--sub-langs', languages, '-o', 'captions.%(ext)s', videoUrl];
}

/** yt-dlp's output when YouTube refused a caption download for making too many requests. */
export function isCaptionRateLimited(stderr: string) {
  return /subtitles[^\n]*HTTP Error 429|HTTP Error 429[^\n]*subtitles/i.test(stderr);
}

export const CAPTIONS_PENDING_REASON = 'Waiting for YouTube captions (up to 45 minutes after the recording appears).';
export const CAPTIONS_RATE_LIMITED_REASON =
  'YouTube is limiting caption downloads right now. Trying again shortly; after 45 minutes the recording is transcribed instead.';

export function ytDlpArgs(platform: string) {
  return ['-m', 'yt_dlp', '--ignore-config', '--no-playlist', '--socket-timeout', '15', '--retries', '2',
    '--no-warnings', '--output-na-placeholder', 'null', ...(platform === 'YOUTUBE' ? ['--js-runtimes', 'node', ...youTubeAccessArgs()] : [])];
}

/** YouTube usually publishes automatic captions within this long after a recording becomes available. */
export const CAPTION_WAIT_MS = 45 * 60_000;

/**
 * Wait (free) instead of transcribing (paid) while a YouTube recording's captions may still appear.
 * Twitch and Kick never get captions, so they never wait.
 */
export function shouldWaitForCaptions(platform: string, captioned: boolean, waitingSinceMs: number, nowMs: number) {
  return platform === 'YOUTUBE' && !captioned && nowMs - waitingSinceMs < CAPTION_WAIT_MS;
}

/**
 * When the caption wait started: the first analysis attempt, or the publish time when that is earlier. A recording
 * published long ago has had its chance at captions, so it is transcribed now instead of waiting.
 */
export function captionWaitStart(firstAttemptMs: number, publishedAtMs?: number) {
  return typeof publishedAtMs === 'number' && Number.isFinite(publishedAtMs) ? Math.min(firstAttemptMs, publishedAtMs) : firstAttemptMs;
}

/**
 * Turn the model's line ranges into candidate clips. Ranges must be 10-60 seconds and pass the creator's
 * compliance score; the best hook wins, overlaps are dropped, and at most clipSlots(durationSec) clips
 * are kept. Weak picks are dropped rather than used to fill slots.
 */
/**
 * Records that a configured ranker failed and a cheaper one takes over, as a structured warning (so log alerts can
 * count it) and on the analysis cost. The reason is the error message only, cut to 200 characters.
 */
export function noteRankingFallback(cost: Pick<AnalysisCost, 'rankingFallbacks'>, ranker: 'CASCADE' | 'LLM', error: unknown, platform?: string) {
  const reason = (error instanceof Error ? error.message : 'unknown').slice(0, 200);
  (cost.rankingFallbacks ??= []).push({ ranker, reason });
  console.warn(JSON.stringify({ level: 'warn', event: 'RANKING_FALLBACK', ranker, next: ranker === 'CASCADE' ? 'LLM_OR_RULES' : 'RULES', reason, ...(platform ? { platform } : {}) }));
}

export function picksToHighlights(picks: readonly LlmPick[], cues: readonly TimedSpeechCue[], durationSec: number,
  score: (text: string) => number, peaks: readonly number[] = [], minHook = 50, limit = clipSlots(durationSec)): SelectedHighlight[] {
  const candidates = picks.flatMap(pick => {
    if (pick.hookScore < minHook) return [];
    const range = cues.slice(pick.firstLine, pick.lastLine + 1);
    const startSec = range[0]?.startSec;
    const endSec = range.at(-1)?.endSec;
    // The same band the prompt asks for (it once asked for 15 s and accepted 10 s), less a little for line rounding.
    if (startSec === undefined || endSec === undefined || endSec - startSec < LLM_CLIP_MIN_SEC - LLM_CLIP_LINE_SLACK_SEC || endSec - startSec > LLM_CLIP_MAX_SEC) return [];
    const transcript = spokenText(range);
    if (!score(transcript)) return [];
    const highlight: SelectedHighlight = {
      startSec, endSec, transcript, rank: pick.hookScore,
      contentType: classifySegment(cues, startSec, endSec, peaks),
      scores: { hook: pick.hookScore, ...pick.scores },
      ...(pick.category ? { category: pick.category } : {}),
      ...(pick.reason ? { reason: pick.reason } : {}),
      ...(pick.title ? { title: pick.title } : {}),
      ...(pick.reasons ? { reasons: pick.reasons } : {}),
      cues: range.map(cue => shiftCue(cue, -startSec)),
    };
    return [highlight];
  }).sort((a, b) => b.rank - a.rank);
  const kept: SelectedHighlight[] = [];
  for (const candidate of candidates) {
    if (kept.length >= limit) break;
    if (kept.some(other => candidate.startSec < other.endSec && other.startSec < candidate.endSec)) continue;
    kept.push(candidate);
  }
  return kept.sort((a, b) => a.startSec - b.startSec);
}

/**
 * Snap a model-chosen range to exact sentence edges in a precise transcript of the same audio: start at
 * the sentence that begins nearest the old start, end at the first sentence end at or just after the old
 * end. The moment itself is kept; only its edges move by a few seconds.
 */
export function snapToSentences(precise: readonly TimedSpeechCue[], startSec: number, endSec: number, maxSec = 60) {
  const opens = (i: number) => i === 0 || SENTENCE_END.test(precise[i - 1]!.text.trim());
  const starts = precise.map((cue, i) => ({ cue, i })).filter(({ cue, i }) => opens(i) && Math.abs(cue.startSec - startSec) <= 3);
  const first = starts.sort((a, b) => Math.abs(a.cue.startSec - startSec) - Math.abs(b.cue.startSec - startSec))[0];
  if (!first) return null;
  // Prefer finishing the sentence in progress; end up to two seconds early only if it runs on too long.
  const closesWithin = (from: number) => precise.findIndex((cue, i) => i >= first.i && cue.endSec >= from &&
    cue.endSec <= endSec + 6 && SENTENCE_END.test(cue.text.trim()));
  const after = closesWithin(endSec);
  const lastIndex = after >= 0 ? after : closesWithin(endSec - 2);
  if (lastIndex < 0) return null;
  const range = precise.slice(first.i, lastIndex + 1);
  const duration = precise[lastIndex]!.endSec - first.cue.startSec;
  return duration >= 10 && duration <= maxSec ? range : null;
}

/**
 * Share of the non-silent windows transcribed first (`ANALYSIS_TRANSCRIBE_SHARE`, 0.1-1, default 1 = all).
 * Below 1 the rest is transcribed only when the first part gives too few moments. Lower it only after
 * the benchmark shows clip choice holds up.
 */
function transcribeShare() {
  const value = Number(process.env['ANALYSIS_TRANSCRIBE_SHARE'] ?? 1);
  return Number.isFinite(value) ? Math.min(1, Math.max(0.1, value)) : 1;
}

/** Where a window is too quiet to hold anything worth transcribing. */
const SILENT_WINDOW_SPEECH = 0.1;

/** Recordings longer than this with no captions are transcribed only in their strongest windows (energy gate). */
export const LONG_RECORDING_GATE_SEC = 90 * 60;
/** Share of a gated recording's windows transcribed: the best scored ones and their neighbours (35-40 %). */
export const LONG_RECORDING_SHARE = 0.375;

export type TranscriptionRoute = 'HOSTED' | 'LOCAL';

/**
 * Who transcribes a recording without captions. Paid plans use the hosted Whisper API when it is configured
 * (local whisper is its fallback); Free uses local whisper on the worker's own CPU, and the hosted API only when
 * this worker has no local model or for a workspace's first video (`fast`, fast-first-video.ts). Platform captions, when a recording has them, come before either.
 */
export function transcriptionRouteFor(planTier: string | undefined, available: { hosted: boolean; local: boolean }, fast = false): TranscriptionRoute {
  if (!available.hosted) return 'LOCAL';
  if (!available.local) return 'HOSTED';
  return (planTier ?? 'FREE') === 'FREE' && !fast ? 'LOCAL' : 'HOSTED';
}

/**
 * The window share to transcribe and whether the energy gate applies: recordings over LONG_RECORDING_GATE_SEC
 * without captions transcribe only LONG_RECORDING_SHARE of their windows (never widened afterwards); shorter
 * ones follow `ANALYSIS_TRANSCRIBE_SHARE`.
 */
export function transcriptionBudget(durationSec: number, captioned: boolean, share = transcribeShare()) {
  const gated = !captioned && durationSec > LONG_RECORDING_GATE_SEC;
  return gated ? { gated, share: Math.min(share, LONG_RECORDING_SHARE), budget: LONG_RECORDING_SHARE } : { gated, share, budget: undefined };
}

export interface WindowPlan {
  /** Windows to transcribe now, most promising first. */
  first: number[];
  /** Windows transcribed only if the first ones do not give enough moments. */
  later: number[];
  /** Windows left out: almost no sound above the silence threshold and no loud or most-replayed moment. */
  skipped: number[];
  /** Share of each window that is not silence, by index. */
  speech: number[];
}

/**
 * Order the transcription windows by how likely they are to hold a clip: the share of the window that is
 * not silence, loud moments (audio RMS peaks), most-replayed points (YouTube heatmap) and chat bursts.
 * Near-silent windows with no signal are skipped. `share` (0.1-1) transcribes only the best part first, plus
 * each chosen window's neighbours for context; with the default 1 every window that is not near-silent is
 * transcribed. `budget` (0-1 of all windows) caps the first part including those neighbours (energy gate).
 */
/**
 * Transcript lines sorted, each starting no earlier than the previous one ends and ending inside the
 * recording; lines left with no length or no text are dropped. Words inside a line are clipped the same way.
 */
export function orderedCues(cues: readonly TimedSpeechCue[], durationSec: number): TimedSpeechCue[] {
  let previousEnd = 0;
  return [...cues].sort((a, b) => a.startSec - b.startSec).flatMap((cue) => {
    const startSec = Math.max(cue.startSec, previousEnd);
    const endSec = Math.min(cue.endSec, durationSec);
    if (!Number.isFinite(startSec) || !Number.isFinite(endSec) || endSec - startSec < 0.02 || !cue.text?.trim()) return [];
    previousEnd = endSec;
    const words = cue.words?.flatMap((word) => {
      const from = Math.max(word.startSec, startSec);
      const to = Math.min(word.endSec, endSec);
      return to > from ? [{ ...word, startSec: from, endSec: to }] : [];
    });
    return [{ ...cue, startSec, endSec, ...(words ? { words } : {}) }];
  });
}

export function planTranscriptionWindows(input: {
  durationSec: number; windowSec: number; silences: readonly { startSec: number; endSec: number }[];
  peaks: readonly number[]; replayPeaks: readonly number[]; chatPeaks?: readonly number[]; clipPeaks?: readonly number[]; share?: number; budget?: number;
}): WindowPlan {
  const count = Math.max(1, Math.ceil(input.durationSec / input.windowSec));
  const speech: number[] = [];
  const score: number[] = [];
  const skipped: number[] = [];
  const eligible: number[] = [];
  for (let index = 0; index < count; index++) {
    const start = index * input.windowSec;
    const end = Math.min(input.durationSec, start + input.windowSec);
    const silent = input.silences.reduce((sum, s) => sum + Math.max(0, Math.min(end, s.endSec) - Math.max(start, s.startSec)), 0);
    const ratio = end > start ? Math.max(0, 1 - silent / (end - start)) : 0;
    const inside = (t: number) => t >= start && t < end;
    const loud = input.peaks.filter(inside).length;
    const replayed = input.replayPeaks.some(inside);
    const chat = (input.chatPeaks ?? []).filter(inside).length;
    // A moment viewers clipped is a person's own pick: it counts like a most-replayed peak, per clipped moment.
    const clipped = (input.clipPeaks ?? []).filter(inside).length;
    speech.push(Math.round(ratio * 100) / 100);
    score.push(ratio + 0.25 * Math.min(4, loud) + (replayed ? 1 : 0) + 0.5 * Math.min(2, chat) + Math.min(2, clipped));
    if (ratio < SILENT_WINDOW_SPEECH && !loud && !replayed && !chat && !clipped) skipped.push(index);
    else eligible.push(index);
  }
  const ranked = [...eligible].sort((a, b) => score[b]! - score[a]! || a - b);
  const share = Math.min(1, Math.max(0.1, input.share ?? 1));
  const limit = input.budget === undefined ? Number.POSITIVE_INFINITY : Math.max(1, Math.ceil(count * Math.min(1, Math.max(0, input.budget))));
  if (share >= 1 && limit >= ranked.length) return { first: ranked, later: [], skipped, speech };
  const top = ranked.slice(0, Math.ceil(ranked.length * share));
  const chosen = new Set<number>();
  const add = (index: number) => { if (chosen.size < limit) chosen.add(index); };
  // Each of the best windows with its neighbours for context, best first, until the budget (when given) is used.
  for (const index of top) {
    add(index);
    for (const neighbour of [index - 1, index + 1]) if (eligible.includes(neighbour)) add(neighbour);
  }
  return { first: ranked.filter(i => chosen.has(i)), later: ranked.filter(i => !chosen.has(i)), skipped, speech };
}

/** Saved scan progress: which windows are already stored. Older saves kept a count of finished windows. */
export function savedWindows(progress: { durationSec: number; windowSec?: number; nextWindow?: number; done?: number[] } | null,
  durationSec: number, windowSec: number) {
  if (!progress || progress.durationSec !== durationSec || (progress.windowSec ?? WHISPER_WINDOW_SEC) !== windowSec) return new Set<number>();
  if (Array.isArray(progress.done)) return new Set(progress.done.filter(n => Number.isInteger(n) && n >= 0));
  return new Set(Array.from({ length: Math.max(0, progress.nextWindow ?? 0) }, (_, i) => i));
}

export interface AnalyzerOptions {
  /** With the database, idle workers help transcribe long recordings (shared-scan.ts). */
  prisma?: PrismaClient | undefined;
  /** Local whisper model; used when no hosted transcription is configured, and as its fallback. */
  modelPath?: string | undefined;
  /** Faster model for the whole-recording scan (`WHISPER_SCAN_MODEL`); clip edges keep `modelPath`. */
  scanModelPath?: string | undefined;
  /** English-only scan model (`WHISPER_SCAN_MODEL_EN`), used when the recording is detected as English. */
  scanModelPathEn?: string | undefined;
  /** The hosted service; a function is asked for each recording, so a key saved in the admin works without a restart. */
  asr?: HostedTranscriptionConfig | null | undefined | (() => HostedTranscriptionConfig | null);
  llm?: HighlightLlmConfig | null | undefined;
  /** Fetches a live window's audio (live-fetch.ts); replaceable in tests. */
  fetchLiveAudio?: typeof fetchLiveAudioWindow | undefined;
  /** Pause before the one retry of a YouTube audio download refused with a 403 or a bot check; shorter in tests. */
  blockedRetryMs?: number | undefined;
}

/**
 * Analyze a recording from YouTube, Twitch or Kick without downloading its video.
 *
 * 1. Words: the platform's caption track when it has one (YouTube; fresh recordings wait up to 45 minutes
 *    for it). Otherwise the audio is transcribed, by a hosted Whisper API when configured.
 * 2. Audio only: loud moments, real pauses and per-window speaker labels.
 * 3. Moments: an LLM ranks numbered transcript lines (with loud and most-replayed markers) when
 *    configured; the rule-based ranking is the fallback. Only the audio around each chosen moment is
 *    re-transcribed, to cut on exact sentence edges. Video is fetched later for the chosen sections only.
 *
 * Writes transcript.json (with the chosen `highlights`) under `prefix` and returns its measured cost.
 */
export function createRecordingAnalyzer(options: AnalyzerOptions) {
  const python = process.env['YOUTUBE_SOURCE_PYTHON'] || 'python3';
  const { modelPath, llm } = options;
  if (!modelPath && !options.asr) throw new Error('Recording analysis needs a local whisper model or a hosted transcription API');

  return async (request: AnalysisRequest, storage: S3StorageConfig, prefix: string): Promise<AnalysisOutcome> => {
    const started = Date.now();
    // Paid plans transcribe on the hosted API, Free on local whisper after its first video (transcriptionRouteFor).
    const asr = typeof options.asr === 'function' ? options.asr() : options.asr;
    if (!modelPath && !asr) throw new Error('Recording analysis needs a local whisper model or a hosted transcription API');
    const route = transcriptionRouteFor(request.planTier, { hosted: !!asr && !(modelPath && hostedTranscriptionPaused()), local: !!modelPath }, request.fastTranscription);
    const hosted = route === 'HOSTED' ? asr : null;
    const timer = stepTimer(started);
    const windowMs: number[] = [];
    const args = ytDlpArgs(request.platform);
    const live = request.live && request.segment ? request.live : null;
    const uploadedSec = request.mediaUrl ? await probeDurationSec(request.mediaUrl) : null;
    // A file ffprobe cannot read never becomes readable: say so instead of waiting for it like a live recording.
    if (request.mediaUrl && (uploadedSec === null || uploadedSec < 12)) throw new UnreadableMediaError(uploadedSec);
    const meta = request.mediaUrl
      // An uploaded file: only its length is known, and it is final (never live).
      ? { stdout: [JSON.stringify(uploadedSec), 'null', 'null', 'null'].join('\n'), stderr: '' }
      // A live window: the live edge stands in for the length, and there is no heatmap or language yet.
      : live ? { stdout: [JSON.stringify(Math.floor(live.edgeSec)), JSON.stringify('is_live'), 'null', 'null'].join('\n'), stderr: '' }
      // Warnings kept here: with --ignore-no-formats-error (AUDIO_SOURCE_PRINTS) a bot check is only a warning, and
      // it is the one place that says why a recording has no length.
      : await run(python, [...args.filter(arg => arg !== '--no-warnings'), '--skip-download', '--print', '%(duration)j', '--print', '%(live_status)j',
        // The same call picks the small audio format and prints its media URL (fast-audio.ts): no second extraction.
        '--print', '%(heatmap)j', '--print', '%(language)j', ...AUDIO_SOURCE_PRINTS, request.videoUrl], { timeout: 60_000, maxBuffer: 1024 * 1024 });
    const metaLines = String(meta.stdout).trim().split(/\r?\n/);
    const [durationJson, statusJson, heatmapJson, languageJson, ...audioLines] = metaLines;
    let originalLanguage: string | null = null;
    try {
      const parsed: unknown = JSON.parse(languageJson || 'null');
      originalLanguage = typeof parsed === 'string' ? parsed : null;
    } catch { /* unknown language: caption choice falls back to a single automatic track */ }
    const audioSource = parseAudioSource(audioLines);
    const recordingSec = Number(JSON.parse(durationJson || 'null'));
    const status: unknown = JSON.parse(statusJson || 'null');
    if (!live && ['is_live', 'is_upcoming', 'post_live'].includes(String(status))) return { status: 'NOT_READY', reason: 'The broadcast is still live or processing.' };
    if (!Number.isFinite(recordingSec) || recordingSec < 12) {
      // No length and not live: yt-dlp got no recording. Log what it said (a sign-in or bot check, a removed video),
      // so a server the platform blocks is visible instead of retrying silently.
      console.warn('Recording metadata had no duration', request.platform, request.videoUrl, String(meta.stderr).trim().slice(-600));
      if (request.platform === 'YOUTUBE' && isYouTubeBlocked(String(meta.stderr))) {
        noteYouTubeBlocked(args);
        return { status: 'NOT_READY', reason: YOUTUBE_BLOCKED_REASON, unreachable: true, blocked: true };
      }
      return { status: 'NOT_READY', reason: 'The recording is not available yet.', unreachable: true };
    }
    // A segment is analysed as if it were the whole recording; times move back to the recording at the end.
    const segment = clampSegment(request.segment, recordingSec);
    // A part that is not (or barely) in the recording is refused, never widened to the whole recording.
    if (request.segment && !segment) {
      return { status: 'NOT_READY', reason: 'The part you picked is not in this recording. Pick another part.', permanent: true };
    }
    const offsetSec = segment?.startSec ?? 0;
    const durationSec = segment ? segment.endSec - segment.startSec : recordingSec;
    if (durationSec > request.maxRecordingSec) return { status: 'TOO_LONG', durationSec };
    timer.step('meta');

    // Generous but bounded: about real time for locally transcribed recordings, minutes otherwise.
    const signal = AbortSignal.timeout(Math.min(6 * 3600, 600 + durationSec * 1.5) * 1000);
    const heatmap = JSON.parse(heatmapJson || 'null') as { start_time: number; value: number }[] | null;
    const replayPeaks = Array.isArray(heatmap) ? heatmap.filter((point, i) =>
      Number.isFinite(point.start_time) && point.start_time - offsetSec >= 0 && point.start_time - offsetSec <= durationSec &&
      point.value > 0.7 && point.value > (heatmap[i - 1]?.value ?? 0) && point.value >= (heatmap[i + 1]?.value ?? 0),
    ).map(point => point.start_time - offsetSec) : [];
    const replay = replaySlices(heatmap, offsetSec, durationSec);
    // Chat bursts and viewer clips come in recording seconds; the analysis of a part runs in part seconds.
    const chatPeaks = toPartSeconds(request.chatPeaks, offsetSec, durationSec);
    const clipPeaks = toPartSeconds(request.viewerClipPeaks, offsetSec, durationSec);

    const objectUrl = (name: string, method: 'GET' | 'PUT') => createPresignedS3Url({ config: storage, method, objectKey: `${prefix}/${name}` });
    const put = async (name: string, body: string, type = 'application/json') => {
      const response = await fetch(objectUrl(name, 'PUT'), { method: 'PUT', body, headers: { 'Content-Type': type }, signal });
      if (!response.ok) throw new Error('Could not store analysis output');
    };
    const getJson = async <T>(name: string): Promise<T | null> => {
      const response = await fetch(objectUrl(name, 'GET'), { signal });
      if (response.status === 404) return null;
      if (!response.ok) throw new Error('Could not read analysis progress');
      return await response.json() as T;
    };

    const directory = await mkdtemp(join(tmpdir(), 'clip-analysis-'));
    const cost: AnalysisCost = {
      transcriptSource: 'CAPTIONS', transcriptionRoute: route, rankedBy: 'RULES', recordingSec: durationSec, wallSec: 0, audioBytes: 0, whisperAudioSec: 0,
      hostedAsrSec: 0, captionWords: 0, candidatesRefined: 0, llmInputTokens: 0, llmOutputTokens: 0,
      stepsMs: timer.steps, windowMs,
    };
    /** Transcribe a local audio file with the hosted API when configured, else (or on failure) local whisper. */
    // Windows are scanned quickly; candidate moments are then re-transcribed precisely ('refine').
    let spokenLanguage = request.spokenLanguage;
    let scanModel = modelPath;
    // Counted when a piece is sent, not when it returns: several go at once.
    let hostedSentSec = 0;
    const transcribe = async (file: string, length: number, precise = true,
      extra: { dir?: string; threads?: number; silences?: { startSec: number; endSec: number }[]; heardBy?: (model: string) => void } = {}): Promise<TimedSpeechCue[]> => {
      const dir = extra.dir ?? directory;
      const overBudget = request.hostedBudgetSec !== undefined && hostedSentSec + length > request.hostedBudgetSec;
      if (hosted && !(modelPath && (overBudget || hostedTranscriptionPaused()))) {
        hostedSentSec += length;
        try {
          const words = await transcribeWithApi(hosted, join(dir, file), length, spokenLanguage, signal);
          cost.hostedAsrSec += length;
          request.onHostedAudio?.(length);
          extra.heardBy?.(HOSTED_SPEECH);
          return groupWordsIntoCues(words);
        } catch (error) {
          if (!modelPath || signal.aborted) throw error;
          noteHostedFailure(error);
          console.warn('Hosted transcription failed; using local whisper', error instanceof Error ? error.message : 'unknown');
        }
      }
      cost.whisperAudioSec += length;
      // The quick scan may use a faster model; precise clip edges keep the main one.
      const model = !precise && scanModel ? scanModel : modelPath!;
      extra.heardBy?.(basename(model));
      return transcribeSpeech(dir, file, model, length, signal, spokenLanguage, precise,
        { ...(extra.threads ? { threads: extra.threads } : {}), ...(extra.silences ? { silences: extra.silences } : {}) });
    };
    // Small mono audio: cheap to upload and quick to decode locally.
    const extract = (from: number, length: number, output: string, file: string) => run('ffmpeg', ['-y', '-v', 'error',
      '-ss', String(from), '-t', String(length), '-i', file, '-vn', '-ac', '1', '-ar', '16000', '-c:a', 'aac', '-b:a', '32k', output],
    { cwd: directory, timeout: cpuStepMs(300_000), signal });

    try {
      // 1. Platform captions (YouTube). Free, and seconds instead of CPU-hours.
      let words: TimedWord[] = [];
      let captionsRateLimited = false;
      if (request.platform === 'YOUTUBE' && !request.skipCaptions && !live) {
        const captionLog = await run(python, captionDownloadArgs(args, captionLanguages(request.spokenLanguage, originalLanguage), request.videoUrl),
          { cwd: directory, timeout: 120_000, maxBuffer: 1024 * 1024, signal })
          .then(result => String(result.stderr), (error: { stderr?: unknown }) => String(error?.stderr ?? ''));
        const chosen = chooseCaptionFile(await readdir(directory));
        if (!chosen && isCaptionRateLimited(captionLog)) captionsRateLimited = true;
        if (chosen) {
          // The track read fixes the recording's language: every later transcription (refining a moment, a clip's
          // captions) uses it instead of guessing again on a short stretch, which wanders on mixed or noisy speech.
          const trackLanguage = captionFileLanguage(chosen);
          if (spokenLanguage === 'auto' && trackLanguage) spokenLanguage = cost.detectedLanguage = trackLanguage;
          words = parseJson3Words(JSON.parse(await readFile(join(directory, chosen), 'utf8')))
            .filter((word) => word.startSec >= offsetSec && word.endSec <= offsetSec + durationSec)
            .map((word) => ({ ...word, startSec: word.startSec - offsetSec, endSec: word.endSec - offsetSec }));
        }
        cost.captionWords = words.length;
      }
      // No track read (none yet, or an auto-dubbed video's many): the platform's stated language, when it gives one.
      if (spokenLanguage === 'auto' && baseLanguage(originalLanguage)) spokenLanguage = cost.detectedLanguage = baseLanguage(originalLanguage)!;
      const captioned = words.length >= Math.max(20, durationSec / 30);
      if (captioned && request.onDraftMoments) {
        try { request.onDraftMoments(draftMoments(words, durationSec, offsetSec, request.score)); } catch { /* only shown */ }
      }
      if (request.platform === 'YOUTUBE' && !captioned && !request.skipCaptions && !live) {
        // YouTube adds automatic captions some minutes after a recording appears. Waiting is free;
        // transcribing the whole recording is not. Twitch and Kick never get captions, so they never wait.
        const wait = await getJson<{ since: number }>('caption-wait.json');
        const since = wait?.since ?? Date.now();
        if (!wait) await put('caption-wait.json', JSON.stringify({ since }));
        if (shouldWaitForCaptions(request.platform, captioned, captionWaitStart(since, request.publishedAtMs), Date.now())) {
          return { status: 'NOT_READY', reason: captionsRateLimited ? CAPTIONS_RATE_LIMITED_REASON : CAPTIONS_PENDING_REASON };
        }
      }
      timer.step('captions');

      // 2. Audio only, decoded once to 16 kHz mono PCM (about 115 MB an hour): every later step cuts exact spans from
      // it without decoding the recording again.
      const audio = 'audio.wav';
      // Where the downloaded file starts in the recording: 0, or for a live window the start of its first segment.
      let fileStartSec = 0;
      const decode = (input: string) => run('ffmpeg', ['-y', '-v', 'error',
        ...(segment ? ['-ss', String(Math.max(0, segment.startSec - fileStartSec)), '-t', String(durationSec)] : []),
        '-i', input, '-vn', '-ac', '1', '-ar', '16000', '-c:a', 'pcm_s16le', audio],
      { cwd: directory, timeout: Math.max(300_000, durationSec * 200), signal });
      // A part is not read straight from the platform's media URL: YouTube serves a plain read at about real time (a
      // 20-minute part was still downloading after 10 minutes), and this ffmpeg (5.1) cannot fetch in the ~10 MB range
      // chunks yt-dlp uses to get full speed. The whole audio comes faster (2-9 minutes for 5-11 hour broadcasts).
      // The smallest speech-grade format in parallel 10 MB ranges (fast-audio.ts): 3.7 s instead of 30-145 s for a
      // 5.5-hour broadcast. yt-dlp (fragments in parallel) when that is not possible or fails.
      let ranged = false;
      if (live && segment) {
        // Only the window, by segment number from the live playlist, every request through the proxy (live-fetch.ts).
        try {
          const fetched = await (options.fetchLiveAudio ?? fetchLiveAudioWindow)(request.videoUrl, segment.startSec, segment.endSec,
            directory, 'audio.src.m4a', { signal, ...(live.audioPlaylistUrl ? { playlistUrl: live.audioPlaylistUrl } : {}),
              ...(live.proxy !== undefined ? { proxy: live.proxy } : {}) });
          fileStartSec = fetched.startSec;
        } catch (error) {
          if (error instanceof LiveBlockedError) return { status: 'NOT_READY', reason: YOUTUBE_BLOCKED_REASON, blocked: true };
          if (error instanceof NotLiveError) return { status: 'NOT_READY', reason: LIVE_ENDED_REASON };
          throw error;
        }
        ranged = true;
      }
      if (request.mediaUrl) {
        // Only the audio of an uploaded file is kept: ffmpeg streams the file from storage and copies its first
        // audio track, so a video of several gigabytes never lands on disk.
        await run('ffmpeg', ['-y', '-v', 'error', ...UNTRUSTED_MEDIA_INPUT, '-i', request.mediaUrl, '-vn', '-map', '0:a:0', '-c:a', 'copy', 'audio.src.mka'],
          { cwd: directory, timeout: audioDownloadTimeoutMs(recordingSec), maxBuffer: 1024 * 1024, signal });
        ranged = true;
      }
      // Through a proxy, YouTube's media URL only works from the proxy's address: yt-dlp downloads instead.
      if (audioSource && !ranged && !(request.platform === 'YOUTUBE' && youTubeProxied())) {
        try {
          await downloadAudioRanges(audioSource, join(directory, `audio.src.${audioSource.ext}`), { signal });
          ranged = true;
        } catch (error) {
          if (signal.aborted) throw error;
          console.warn('Ranged audio download failed; using yt-dlp', error instanceof Error ? error.message : 'unknown');
          await rm(join(directory, `audio.src.${audioSource.ext}`), { force: true });
        }
      }
      // Twitch and Kick audio is HLS: every segment fetched in parallel (fast-section.ts), 7.9 hours in about 25 s
      // instead of 158 s through yt-dlp.
      const hlsAudio = ranged ? null : hlsAudioPlaylist(audioLines);
      if (hlsAudio) {
        try {
          await downloadHlsMedia(hlsAudio, join(directory, 'audio.src.ts'), { signal });
          ranged = true;
        } catch (error) {
          if (signal.aborted) throw error;
          console.warn('Parallel HLS audio download failed; using yt-dlp', error instanceof Error ? error.message : 'unknown');
          await rm(join(directory, 'audio.src.ts'), { force: true });
        }
      }
      if (!ranged) {
        const download = (accessArgs: string[]) => run(python, [...accessArgs, ...fallbackAudioArgs(), '-x',
          '-o', 'audio.%(ext)s', request.videoUrl], { cwd: directory, timeout: audioDownloadTimeoutMs(recordingSec), maxBuffer: 1024 * 1024, signal });
        try {
          await download(args);
        } catch (error) {
          // YouTube refused this address (a 403 or a bot check): ask WARP for a new one and try once more in this run,
          // instead of failing the recording and waiting for the next automatic retry.
          const text = error instanceof Error ? error.message : '';
          if (signal.aborted || request.platform !== 'YOUTUBE' || !isYouTubeBlocked(text)) throw error;
          noteYouTubeBlocked(args);
          console.warn('YouTube refused the audio download; retrying through a new proxy address');
          await new Promise(resolve => setTimeout(resolve, options.blockedRetryMs ?? YOUTUBE_RETRY_AFTER_BLOCK_MS));
          for (const name of await readdir(directory)) if (name.startsWith('audio.') && name !== audio) await rm(join(directory, name), { force: true });
          await download(ytDlpArgs(request.platform));
        }
      }
      cost.audioRanged = ranged;
      const downloaded = (await readdir(directory)).find(name => name.startsWith('audio.') && name !== audio);
      if (!downloaded) throw new Error('Audio download produced no file');
      cost.audioBytes = (await stat(join(directory, downloaded))).size;
      timer.step('audio');
      // For a part, only the part is decoded.
      await decode(downloaded);
      await rm(join(directory, downloaded), { force: true });
      timer.step('decode');
      const progress = (fraction: number) => { try { request.onProgress?.(fraction); } catch { /* progress is only shown */ } };
      progress(0.05);

      const { processes, threads } = whisperProcessPlan();
      cost.whisperProcesses = processes;
      /** A span of the decoded audio as a WAV file in its own folder, so parallel steps never share files. */
      const cutSpan = async (name: string, from: number, length: number) => {
        const dir = join(directory, name);
        await mkdir(dir, { recursive: true });
        await run('ffmpeg', ['-y', '-v', 'error', '-ss', String(from), '-t', String(length), '-i', join('..', audio), '-c:a', 'pcm_s16le', 'span.wav'],
          { cwd: dir, timeout: cpuStepMs(300_000), signal });
        return dir;
      };

      // 3a. Audio signals and real pauses, per window (bounded memory on long streams), several at once.
      const signalWindows = Array.from({ length: Math.ceil(durationSec / SIGNAL_WINDOW_SEC) }, (_, i) => i * SIGNAL_WINDOW_SEC);
      const signalResults = await runPool(signalWindows, processes, async (start) => {
        const end = Math.min(durationSec, start + SIGNAL_WINDOW_SEC);
        const { stderr } = await run('ffmpeg', ['-hide_banner', '-ss', String(start), '-t', String(end - start), '-i', audio, '-af',
          'silencedetect=n=-35dB:d=0.3,asetnsamples=n=8000,astats=metadata=1:reset=1,ametadata=print:key=lavfi.astats.Overall.RMS_level',
          '-f', 'null', '-'], { cwd: directory, timeout: cpuStepMs(600_000), maxBuffer: 64 * 1024 * 1024, signal });
        return {
          signals: readRecordingSignals(stderr, start, end),
          silences: readSilences(stderr, end - start).map(s => ({ startSec: s.startSec + start, endSec: s.endSec + start })),
        };
      });
      const beats = [...replayPeaks];
      const peaks: number[] = [];
      const silences: { startSec: number; endSec: number }[] = [];
      for (const result of signalResults) {
        beats.push(...result.signals.beats);
        peaks.push(...result.signals.peaks);
        silences.push(...result.silences);
      }
      timer.step('signals');
      progress(0.1);

      let cues: TimedSpeechCue[];
      /** Set on a first pass: the stretches of windows it transcribed. */
      let partialRuns: number[][] | null = null;
      if (captioned) {
        // Caption word times run together; the audio's own pauses mark where sentences end.
        snapWordsToPauses(words, silences);
        cues = punctuateByPauses(groupWordsIntoCues(words, 32, CAPTION_SENTENCE_PAUSE_SEC), CAPTION_SENTENCE_PAUSE_SEC);
      } else {
        // Whole-recording transcription, resumable window by window, several windows at once.
        cost.transcriptSource = 'WHISPER';
        const windowSec = hosted ? HOSTED_WINDOW_SEC : WHISPER_WINDOW_SEC;
        // Long recordings: only their strongest windows (loud, most replayed, chat bursts) are transcribed at all.
        const budget = transcriptionBudget(durationSec, captioned);
        const fullPlan = planTranscriptionWindows({ durationSec, windowSec, silences, peaks, replayPeaks,
          chatPeaks, clipPeaks, share: budget.share, ...(budget.budget !== undefined ? { budget: budget.budget } : {}) });
        if (budget.gated) cost.windowsGated = fullPlan.later.length;
        // A first pass transcribes only the strongest stretches now; the rest when the recording comes back.
        const ranked = budget.gated ? fullPlan.first : [...fullPlan.first, ...fullPlan.later];
        const plan = request.firstPass && !hosted && firstPassWorthIt(ranked.length, processes)
          ? { ...fullPlan, ...firstPassWindows(ranked, firstPassTopWindows(processes)) } : fullPlan;
        if (plan !== fullPlan) partialRuns = contiguousRuns(plan.first);
        cost.windowsSkipped = plan.skipped.length;
        const done = savedWindows(await getJson('progress.json'), durationSec, windowSec);
        const byWindow = new Map<number, TimedSpeechCue[]>();
        for (const index of done) {
          const saved = await getJson<{ cues: TimedSpeechCue[] }>(`windows/${index}.json`);
          if (saved) byWindow.set(index, saved.cues);
        }

        // One language for the whole recording, detected on the window with the most speech.
        // Also with hosted transcription: clip captions are still timed here, and need to know it.
        if (modelPath && spokenLanguage === 'auto' && plan.first.length) {
          const sample = [...plan.first].sort((a, b) => plan.speech[b]! - plan.speech[a]!)[0]!;
          const dir = await cutSpan('language', sample * windowSec, Math.min(30, durationSec - sample * windowSec));
          cost.detectedLanguage = await detectSpokenLanguage(dir, 'span.wav', modelPath, signal);
          if (cost.detectedLanguage) spokenLanguage = cost.detectedLanguage;
          await rm(dir, { recursive: true, force: true });
        }
        scanModel = (spokenLanguage === 'en' && options.scanModelPathEn) || options.scanModelPath || modelPath;
        timer.step('language');

        // Progress writes are chained so an older write never lands after a newer one.
        let progressWrite = Promise.resolve();
        const transcribeWindow = async (index: number) => {
          const started = Date.now();
          const start = index * windowSec;
          const length = Math.min(windowSec, durationSec - start);
          const dir = await cutSpan(`w${index}`, start, length);
          const local = silences.filter(s => s.endSec > start && s.startSec < start + length)
            .map(s => ({ startSec: Math.max(0, s.startSec - start), endSec: Math.min(length, s.endSec - start) }));
          const windowCues = (await transcribe('span.wav', length, false, { dir, threads, silences: local }))
            .map(({ words: _words, ...cue }) => ({ ...cue, startSec: cue.startSec + start, endSec: cue.endSec + start }));
          await rm(dir, { recursive: true, force: true });
          await put(`windows/${index}.json`, JSON.stringify({ cues: windowCues }));
          await windowDone(index, windowCues);
          windowMs.push(Date.now() - started);
        };
        const windowDone = async (index: number, list: TimedSpeechCue[]) => {
          byWindow.set(index, list);
          const saved = JSON.stringify({ durationSec, windowSec, done: [...byWindow.keys()].sort((a, b) => a - b) });
          progressWrite = progressWrite.then(() => put('progress.json', saved));
          await progressWrite;
          // Transcription is most of the scan: 10-90 %.
          progress(0.1 + 0.8 * Math.min(1, byWindow.size / Math.max(1, plan.first.length + plan.later.length)));
        };
        // Idle workers help with long recordings: they fetch each window's audio from the platform themselves
        // (shared-scan.ts). Only local whisper, and only media they can cut a window from.
        const media = options.prisma && !hosted && modelPath
          // Through a proxy, YouTube's media URLs only work from the proxy's address, and helpers fetch them directly:
          // YouTube windows are then transcribed by this worker alone.
          ? shareableMedia({ mp4Url: audioSource?.ext === 'm4a' && !(request.platform === 'YOUTUBE' && youTubeProxied()) ? audioSource.url : null,
            hlsUrl: hlsAudio }, offsetSec) : null;
        if (media) {
          const scanPlan: ScanPlan = { windowSec, durationSec, language: spokenLanguage, media, silences };
          await put('scan-plan.json', JSON.stringify(scanPlan));
        }
        const transcribeWindows = (indices: number[]) => media
          ? shareScan({
            prisma: options.prisma!, key: prefix, indices, done: new Set(byWindow.keys()), lanes: processes, signal,
            transcribe: transcribeWindow,
            load: async (index) => {
              const saved = await getJson<{ cues: TimedSpeechCue[] }>(`windows/${index}.json`);
              if (!saved) throw new Error('A shared scan window is missing');
              cost.windowsHelped = (cost.windowsHelped ?? 0) + 1;
              await windowDone(index, saved.cues);
            },
          })
          : runPool(indices.filter(i => !byWindow.has(i)), processes, transcribeWindow);
        const collect = () => [...byWindow.entries()].sort(([a], [b]) => a - b).flatMap(([, list]) => list);
        await transcribeWindows(plan.first);
        // Only when a partial scan was asked for: widen it if it holds too few moments. A gated long recording
        // is never widened: its budget is the point.
        if (plan.later.length && !partialRuns && !budget.gated) {
          const wanted = clipSlots(durationSec) * Math.max(1, Math.min(5, request.candidatePool ?? 1));
          const found = selectHighlights({
            durationSec, cues: collect(), beats: [...beats].sort((a, b) => a - b), peaks, scenes: [], pauses: silences,
          }, request.score, wanted, request.lengths).length;
          if (found < wanted) await transcribeWindows(plan.later);
        }
        cost.windowsTranscribed = byWindow.size;
        // Windows saved by earlier builds can hold lines that overlap or run past the recording, which the
        // clip step refuses ("Invalid timed speech cue"): keep them in order and inside the recording.
        cues = orderedCues(collect(), durationSec);
      }
      timer.step('transcribe');

      // 3b. Speaker labels per window, on the final lines, several windows at once.
      const labelledParts = await runPool(signalWindows, processes, async (start) => {
        const end = Math.min(durationSec, start + SIGNAL_WINDOW_SEC);
        const spanCues = cues.filter(cue => cue.startSec >= start && cue.startSec < end);
        if (!spanCues.length) return [] as TimedSpeechCue[];
        const scope = `w${start / SIGNAL_WINDOW_SEC}`;
        const dir = await cutSpan(`d${start / SIGNAL_WINDOW_SEC}`, start, end - start);
        const relative = spanCues.map(cue => ({ ...cue, startSec: cue.startSec - start, endSec: Math.min(end, cue.endSec) - start }));
        const diarized = await diarizeCues(dir, 'span.wav', relative, scope, signal);
        await rm(dir, { recursive: true, force: true });
        return diarized.map((cue, i) => ({ ...spanCues[i]!, ...(cue.speaker ? { speaker: cue.speaker } : {}) }));
      });
      const labelled: TimedSpeechCue[] = labelledParts.flat();
      timer.step('diarize');
      // Without a whisper scan (captions or hosted transcription), refining the strongest moments below is most of the
      // wall time (95 % of it on captioned recordings), so it gets most of the bar: 30-95 %. Reporting 95 % here left the
      // bar standing still for minutes just before the end.
      const refines = cost.transcriptSource !== 'WHISPER';
      progress(refines ? 0.25 : 0.95);

      // 4. Pick moments: the LLM when configured; the rules otherwise, or if the LLM fails or finds nothing.
      // Measured pauses travel with the manifest so every clip edge lands in real silence (padToPauses).
      const manifest = { durationSec, cues: labelled, beats: beats.sort((a, b) => a - b), peaks, scenes: [] as number[], pauses: silences,
        ...(replay.length ? { replay } : {}), ...(chatPeaks.length || clipPeaks.length ? { reactions: [...chatPeaks, ...clipPeaks].sort((a, b) => a - b) } : {}) };
      const pool = Math.max(1, Math.min(5, request.candidatePool ?? 1));
      const poolLimit = clipSlots(durationSec) * pool;
      let candidates: SelectedHighlight[] = [];
      // The discovery cascade (DISCOVERY_CASCADE=on): topic segments, a wide candidate pool, a judged shortlist,
      // context-aware deep evaluation and a pairwise tournament. Falls back to the steps below if it finds nothing.
      if (cascadeEnabled() && labelled.length && !partialRuns) {
        try {
          let reactions: number[] = [];
          const events = audioEventsConfig();
          if (events) {
            try {
              reactions = audioEventPeaks(await detectAudioEvents(join(directory, audio), events));
              cost.audioEventPeaks = reactions.length;
            } catch (error) {
              if (signal.aborted) throw error;
              console.warn('Audio events unavailable', error instanceof Error ? error.message : 'unknown');
            }
          }
          const result = await discoverHighlights({
            cues: labelled, durationSec, pauses: silences, band: discoveryBand(), score: request.score,
            markers: { loud: peaks, replayed: replayPeaks, reactions, chat: chatPeaks, clipped: clipPeaks },
            tier: discoveryTierFor(request.planTier), judge: getJudgeConfig(), prices: modelPrices(), maxResults: poolLimit, signal,
          });
          cost.discovery = result.cost;
          for (const m of result.cost.models) { cost.llmInputTokens += m.inputTokens; cost.llmOutputTokens += m.outputTokens; }
          if (result.highlights.length) { candidates = result.highlights; cost.rankedBy = 'CASCADE'; }
        } catch (error) {
          if (signal.aborted) throw error;
          noteRankingFallback(cost, 'CASCADE', error, request.platform);
        }
      }
      // A first pass ranks by the rules: the model would read lines from stretches far apart as one transcript.
      if (!candidates.length && llm && labelled.length && !partialRuns) {
        try {
          const ranking = await rankWithLlm(llm, {
            cues: labelled, durationSec, title: request.title, markers: { loud: peaks, replayed: replayPeaks, clipped: clipPeaks },
            requiredTopics: request.requiredTopics, bannedKeywords: request.bannedKeywords, signal, pool,
          });
          cost.llmInputTokens = ranking.inputTokens;
          cost.llmOutputTokens = ranking.outputTokens;
          candidates = picksToHighlights(ranking.picks, labelled, durationSec, request.score, peaks, 50, poolLimit);
          if (candidates.length) cost.rankedBy = 'LLM';
        } catch (error) {
          if (signal.aborted) throw error;
          noteRankingFallback(cost, 'LLM', error, request.platform);
        }
      }
      if (!candidates.length) {
        candidates = partialRuns
          // One moment per transcribed stretch, chosen from that stretch's lines only, so it never spans untranscribed audio.
          ? bestPerStretch(partialRuns, WHISPER_WINDOW_SEC, durationSec, (from, to) => selectHighlights({
            ...manifest, cues: labelled.filter(cue => cue.startSec >= from && cue.endSec <= to),
          }, request.score, 1, request.lengths)[0])
          : selectHighlights(manifest, request.score, poolLimit, request.lengths);
      }
      if (partialRuns) cost.firstPassWindows = partialRuns.flat().length;
      timer.step('rank');
      if (refines) progress(0.3);

      // 5. Exact sentence edges from a short, precise transcript around each moment. Only the strongest
      // candidates are worth it (about one more than the clips the recording will get); the others keep their
      // coarse edges. Their precise transcripts are made in parallel, several whisper processes at once (one
      // after another this took 369 s for 23 candidates on a 20-minute part); deciding the edges stays in order.
      const fullRefines = refinesNeeded(candidates.length, clipSlots(durationSec), request.planTier ? clipsAllowedThisRun(request.planTier, null, 0) : null,
        hosted ? null : request.maxRefines ?? MAX_LOCAL_REFINES);
      // A quick first pass where refining is most of the work: only the strongest moment now (first-pass.ts).
      const quickRefines = refines && !partialRuns ? captionFirstPassRefines(fullRefines, request.firstPass === true) : null;
      const refineCount = quickRefines ?? fullRefines;
      if (quickRefines) cost.firstPassRefined = quickRefines;
      const toRefine = new Set([...candidates.keys()].sort((a, b) => candidates[b]!.rank - candidates[a]!.rank).slice(0, refineCount));
      const preciseSpeech = new Map<number, RefinedSpeech>();
      if (refines) {
        let refinedCount = 0;
        const refineDone = () => { refinedCount += 1; progress(0.3 + 0.65 * refinedCount / Math.max(1, toRefine.size)); };
        await runPool([...toRefine], processes, async (index) => {
          const candidate = candidates[index]!;
          const from = Math.max(0, candidate.startSec - REFINE_CONTEXT_SEC);
          const to = Math.min(durationSec, candidate.endSec + REFINE_CONTEXT_SEC);
          const span = wholeWordsSpan(from, to, durationSec);
          // Refined by an earlier pass of this recording (same span, same model): reuse it.
          const cacheName = refinedCacheName(from, to, hosted ? 'hosted' : basename(modelPath ?? 'whisper'));
          // A failed read only costs the refine again, but say so: a storage fault otherwise hides as slowness.
          const cached = await getJson<Partial<RefinedSpeech> & Pick<RefinedSpeech, 'absolute' | 'localPauses'>>(cacheName)
            .catch((error: unknown) => {
              if (signal.aborted) throw error;
              console.warn('Refined-words cache read failed; refining again', cacheName, String(error));
              return null;
            });
          if (cached?.absolute?.length) {
            // Caches written before caption-alignment.ts hold the recognizer's own words: time the captions now.
            const captionTimed = cost.transcriptSource === 'CAPTIONS' ? timeCaptionWords(labelled, cached.absolute, from, to) : null;
            if (captionTimed) cost.captionWordsKept = (cost.captionWordsKept ?? 0) + 1;
            // Written before the model was noted: a hosted run may have fallen back to the local one, so its words stay unnamed.
            preciseSpeech.set(index, { model: hosted || !modelPath ? HOSTED_SPEECH : basename(modelPath), ...cached, span, absolute: captionTimed ?? cached.absolute });
            refineDone();
            return;
          }
          const dir = join(directory, `r${index}`);
          await mkdir(dir, { recursive: true });
          await extract(from, to - from, join(`r${index}`, 'refine.m4a'), audio);
          // Short pauses too (0.1 s): the whole-recording scan only keeps pauses of 0.3 s and longer, and
          // a clip must not open on the tail of the previous word even when the speaker barely paused.
          const { stderr: refineLog } = await run('ffmpeg', ['-hide_banner', '-i', 'refine.m4a', '-vn',
            '-af', 'silencedetect=n=-35dB:d=0.1', '-f', 'null', '-'], { cwd: dir, timeout: cpuStepMs(120_000), maxBuffer: 4 * 1024 * 1024, signal });
          const localPauses = readSilences(refineLog, to - from).map(p => ({ startSec: p.startSec + from, endSec: p.endSec + from }));
          let model = HOSTED_SPEECH;
          const precise = await transcribe('refine.m4a', to - from, true, { dir, threads, heardBy: (name) => { model = name; } });
          cost.candidatesRefined++;
          const diarized = await diarizeCues(dir, 'refine.m4a', precise.map(({ words: _w, ...cue }) => cue), `r${index}`, signal);
          // Word times travel with the moment, so the clip's captions can reuse them instead of transcribing again.
          const heard = diarized.map((cue, i) => ({
            ...cue, startSec: cue.startSec + from, endSec: cue.endSec + from,
            ...(precise[i]?.words ? { words: precise[i]!.words!.map((word) => ({ ...word, startSec: word.startSec + from, endSec: word.endSec + from })) } : {}),
          }));
          // Platform captions keep their words; the recognizer only times them (caption-alignment.ts). Its own words
          // stay when there are no captions or the two disagree too much to be the same speech.
          const captionTimed = cost.transcriptSource === 'CAPTIONS' ? timeCaptionWords(labelled, heard, from, to) : null;
          if (captionTimed) cost.captionWordsKept = (cost.captionWordsKept ?? 0) + 1;
          else console.info(JSON.stringify({ event: 'CAPTION_WORDS_NOT_KEPT', source: cost.transcriptSource, fromSec: from, toSec: to,
            captionLines: labelled.filter((cue) => cue.endSec > from && cue.startSec < to).length, heardLines: heard.length }));
          const absolute = captionTimed ?? heard;
          await rm(dir, { recursive: true, force: true });
          preciseSpeech.set(index, { absolute, localPauses, model, span });
          if (quickRefines) {
            await put(cacheName, JSON.stringify({ absolute, localPauses, model })).catch((error: unknown) => {
              if (signal.aborted) throw error;
              // The second pass then refines this moment again instead of reusing it.
              console.warn('Refined-words cache write failed', cacheName, String(error));
            });
          }
          refineDone();
        });
      }
      // The precise words around a refined moment and the model that heard them, so the clip's captions reuse them
      // instead of hearing the clip again (savedClipWords), also after someone moves its edges a little.
      const speechOf = ({ absolute, model, span }: RefinedSpeech) => ({ speech: absolute, speechModel: model, speechSpan: span });
      const highlights: SelectedHighlight[] = [];
      for (const [index, candidate] of candidates.entries()) {
        // Model picks arrive as bare line ranges: they reach back to their setup and on to their payoff
        // (never into a neighbouring pick), then get real pauses. Rule picks already had this in selectHighlights.
        // Cascade picks too: a moment the judge never saw keeps its candidate window, which may open mid-thought.
        const longest = cost.rankedBy === 'CASCADE' ? Math.max(59, discoveryBand().maxSec) : 59;
        const coarse = cost.rankedBy === 'LLM' || cost.rankedBy === 'CASCADE'
          ? padToPauses(trimFillerEdges(extendForContext(candidate, labelled, durationSec, {
            maxSec: longest, notBefore: highlights.at(-1)?.endSec, notAfter: candidates[index + 1]?.startSec,
          })), labelled, durationSec, silences, longest + 1)
          : candidate;
        const precise = preciseSpeech.get(index);
        // A quick first pass returns only the moments it refined; the rest come with the second pass.
        if (!precise) { if (!quickRefines) highlights.push(coarse); continue; }
        const { absolute, localPauses } = precise;
        let refined: SelectedHighlight | null | undefined;
        if (cost.rankedBy !== 'RULES') {
          // Keep the model's moment; move only its edges onto whole sentences.
          const range = snapToSentences(absolute, candidate.startSec, candidate.endSec, longest);
          if (range) {
            const startSec = range[0]!.startSec;
            refined = padToPauses(trimFillerEdges({
              ...candidate, startSec, endSec: range.at(-1)!.endSec, transcript: spokenText(range),
              cues: range.map(cue => shiftCue(cue, -startSec)),
            }), absolute, durationSec, localPauses, longest + 1);
          }
        } else if (candidate.reasons?.story || candidate.endSec - candidate.startSec > (request.lengths ?? AUTO_CLIP_LENGTHS).padMaxSec) {
          // A whole story (completeStory): keep it, and move only its edges onto whole sentences.
          const storyMax = longestClipSec(request.lengths ?? AUTO_CLIP_LENGTHS);
          const range = snapToSentences(absolute, candidate.startSec, candidate.endSec, storyMax);
          if (range) {
            const startSec = range[0]!.startSec;
            refined = padToPauses({
              ...candidate, startSec, endSec: range.at(-1)!.endSec, transcript: spokenText(range),
              cues: range.map(cue => shiftCue(cue, -startSec)),
            }, absolute, durationSec, localPauses, storyMax + 1);
          }
        } else {
          const best = selectHighlight(absolute, request.score, manifest.beats, durationSec, request.lengths, { peaks: manifest.peaks, pauses: localPauses });
          refined = best && padToPauses(trimFillerEdges({ ...best, contentType: candidate.contentType }), absolute, durationSec, localPauses);
        }
        // Keep the coarse candidate if refinement found nothing, fails compliance, or drifted onto another clip.
        const collides = !!refined && [...highlights, ...candidates.slice(index + 1)]
          .some(other => refined!.startSec < other.endSec && other.startSec < refined!.endSec);
        highlights.push(refined && !collides && request.score(refined.transcript)
          // Refining moves only the edges: the moment keeps its rank (the rule pass scores on another scale, and refined
          // moments then lost to unrefined ones when a workspace picked its clips).
          ? { ...refined, rank: candidate.rank, ...speechOf(precise) }
          // Rough edges, but the words around them are timed all the same: without them the render hears the clip again.
          : { ...coarse, ...(coarse.startSec >= candidate.startSec - REFINE_CONTEXT_SEC && coarse.endSec <= candidate.endSec + REFINE_CONTEXT_SEC
            ? speechOf(precise) : {}) });
      }
      // Every moment's "makes sense alone" grade and its reason, from its final edges.
      highlights.splice(0, highlights.length, ...highlights.map((highlight) => withFlow(highlight, labelled)));
      timer.step('refine');

      cost.wallSec = Math.round((Date.now() - started) / 1000);
      const output = segment
        ? shiftManifestToRecording(manifest, highlights, offsetSec, recordingSec)
        : { manifest, highlights };
      await put('transcript.json', JSON.stringify({
        ...output.manifest, source: cost.transcriptSource, ...(request.mediaUrl ? {} : { mediaUrl: request.videoUrl }), highlights: output.highlights, cost,
        ...(segment ? { segment } : {}),
      }));
      timer.step('write');
      recordStages('analysis', timer.steps);
      console.info(JSON.stringify({
        level: 'info', event: 'ANALYSIS_STEPS', platform: request.platform, durationSec, source: cost.transcriptSource,
        rankedBy: cost.rankedBy, ...(cost.rankingFallbacks?.length ? { rankingFallbacks: cost.rankingFallbacks.map((f) => f.ranker) } : {}), realtimeFactor: realtimeFactor(durationSec, Date.now() - started), ms: timer.steps,
        windows: windowMs.length, slowestWindowMs: windowMs.length ? Math.max(...windowMs) : null,
      }));
      return { status: 'READY', cost, ...(partialRuns || quickRefines ? { partial: true } : {}) };
    } finally {
      await rm(directory, { recursive: true, force: true });
    }
  };
}
