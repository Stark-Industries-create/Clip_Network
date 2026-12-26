/**
 * What a failed render means: whether waiting can help, and one honest line on why it failed.
 *
 * Most failures come from the surroundings, not the clip: YouTube or the proxy refusing one download, or the
 * worker running out of memory while ffmpeg encodes. Failing a clip for good on the first of those left customers
 * with clips that rendered without trouble minutes later.
 */

/** How long a clip waits after its first and second failed try. The second outlasts a WARP rotation (15 minutes). */
export const RENDER_RETRY_WAITS_MS = [5 * 60_000, 16 * 60_000] as const;

/** The wait after this many tries. */
export function renderRetryWaitMs(attempts: number) {
  return RENDER_RETRY_WAITS_MS[Math.min(Math.max(attempts, 1), RENDER_RETRY_WAITS_MS.length) - 1]!;
}

interface ProcessError { cmd?: string; killed?: boolean; signal?: string | null; code?: string | number | null; stderr?: string }

/** An error's own words: the program's output for a failed command (its message starts with the whole command). */
function words(error: unknown) {
  const { cmd, stderr } = (error ?? {}) as ProcessError;
  const message = error instanceof Error ? error.message : String(error);
  if (typeof stderr === 'string' && stderr.trim()) return stderr;
  return cmd || message.startsWith('Command failed: ') ? message.split('\n').slice(1).join('\n') : message;
}

/** The worker ran out of memory, processes or work space: the clip itself is fine, so its layout must not change. */
export function isOutOfResources(error: unknown) {
  const { killed, signal, code } = (error ?? {}) as ProcessError;
  // A SIGKILL nobody here sent is the kernel ending the process to free memory.
  if (signal === 'SIGKILL' && !killed) return true;
  if (typeof code === 'string' && ['ENOSPC', 'ENOMEM', 'EAGAIN', 'EMFILE', 'ENFILE'].includes(code)) return true;
  return /No space left on device|Cannot allocate memory|Resource temporarily unavailable/i.test(words(error));
}

/** One of our own time limits stopped the step: the server was too slow, so the clip's layout must not change either. */
export function isTimedOut(error: unknown) {
  return ((error ?? {}) as ProcessError).killed === true;
}

/** A recording that is gone or closed to the public: no later try can fetch it. */
const GONE = /Video unavailable|Private video|has been removed|members.only|account (?:associated with this video )?has been terminated|not available in your country|does not exist/i;
const ASKED_TO_WAIT = /try again later/i;

/** What a clip says when its recording can no longer be fetched by anyone. */
export const RECORDING_GONE_MESSAGE = 'The recording was deleted or is no longer public, so this clip cannot be made.';

/** True when the platform says the recording itself is gone or closed. */
export function isRecordingGone(error: unknown) {
  const said = words(error);
  // YouTube's rate limit also starts with "Video unavailable".
  return !ASKED_TO_WAIT.test(said) && GONE.test(said);
}

/** Why a clip of a public recording has no usable sound. Shown to the creator as it is. */
export class SectionSoundError extends Error {
  /** `none`: no sound track in this part. `short`: it ends before the clip does, which a lost connection also causes. */
  constructor(readonly kind: 'none' | 'short', detail: string) {
    super(detail);
  }

  get shown() {
    return this.kind === 'none' ? 'This part of the recording has no sound, so this clip was not made.'
      : 'The sound of this part of the recording ends before the clip does, so this clip was not made.';
  }
}

/** What to show for a failed section download, when the error says more than "could not download". */
export function downloadFailureMessage(error: unknown) {
  if (error instanceof SectionSoundError) return error.shown;
  return isRecordingGone(error) ? RECORDING_GONE_MESSAGE : null;
}

/** True when the same section may well download in a few minutes. */
export function isTemporaryDownloadFailure(error: unknown) {
  if (error instanceof Error && error.message === 'Recording section is too large') return false;
  if (error instanceof SectionSoundError && error.kind === 'none') return false;
  return !isRecordingGone(error);
}

/**
 * True when a render may succeed later: a program or the network failed. Our own checks ("Nothing is left of the
 * clip after the cuts") are plain errors and would only say the same again.
 */
export function isTemporaryRenderFailure(error: unknown) {
  if (isOutOfResources(error)) return true;
  const { cmd, killed, code } = (error ?? {}) as ProcessError;
  if (cmd || killed || typeof code === 'string') return true;
  return error instanceof Error && (error.message === 'fetch failed' || error.name === 'TimeoutError' || error.name === 'AbortError');
}

const TELLING = /error|fail|denied|forbidden|invalid|unable|cannot|no space|not found|unavailable|refused|timed out|matches no streams/i;
/** Printed by healthy renders too, so never the reason. */
const NOISE = /^Fontconfig error/i;
const MAX_SUMMARY = 160;

/**
 * One line on why a render failed, for the clip's log, at most 160 characters. For a failed command it is what the
 * program complained about first (the lines after it only say that it stopped), not the command: the command alone filled the line and hid the reason. Without file paths and
 * addresses (they name the worker's folders, and a proxy's address carries its password).
 */
export function failureSummary(error: unknown) {
  const { cmd, killed, signal } = (error ?? {}) as ProcessError;
  const message = error instanceof Error ? error.message : String(error);
  const command = cmd ?? (message.startsWith('Command failed: ') ? message.slice('Command failed: '.length).split('\n')[0]! : null);
  const ending = killed ? ' (stopped: took too long)'
    : signal === 'SIGKILL' ? ' (killed by the system, usually out of memory)'
      : signal ? ` (stopped: ${signal})` : '';
  const lines = words(error).split(/[\r\n]+/).map((line) => line.trim()).filter((line) => line && !NOISE.test(line));
  let line: string;
  if (command) {
    const program = /yt_dlp/.test(command) ? 'yt-dlp' : command.trim().split(/\s+/)[0]!.split(/[\\/]/).pop()!;
    // Killed programs leave only progress output behind, which explains nothing.
    const said = lines.find((part) => TELLING.test(part)) ?? (ending ? null : lines.at(-1));
    line = said ? `${program}: ${said}` : `${program} failed`;
  } else {
    const name = error instanceof Error && error.name !== 'Error' ? `${error.name}: ` : '';
    line = `${name}${lines[0] ?? 'unknown error'}`;
  }
  line = line.replace(/\b[a-z][a-z0-9+.-]*:\/\/\S+/gi, '<address>').replace(/(?:[A-Za-z]:)?(?:[\\/][\w.@-]+){2,}/g, '<file>').trim();
  return `${line.slice(0, MAX_SUMMARY - ending.length)}${ending}`;
}
