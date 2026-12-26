import { describe, expect, it } from 'vitest';
import {
  failureSummary, isOutOfResources, isRecordingGone, isTemporaryDownloadFailure, isTemporaryRenderFailure, isTimedOut, RENDER_RETRY_WAITS_MS, renderRetryWaitMs,
} from '../engines/editing/render-failures.js';

const failed = (cmd: string, stderr: string, extra: object = {}) =>
  Object.assign(new Error(`Command failed: ${cmd}\n${stderr}`), { cmd, stderr, code: 1, killed: false, signal: null, ...extra });
const LONG = `ffmpeg -y -i /dev/shm/clip-network-x/source.mp4 -filter_complex ${'[0:a]aresample=async=1;'.repeat(30)}`;

describe('render failures', () => {
  it('says what ffmpeg said, however long its command is', () => {
    expect(failureSummary(failed(LONG, 'Conversion notes\nav_interleaved_write_frame(): No space left on device\n')))
      .toBe('ffmpeg: av_interleaved_write_frame(): No space left on device');
    expect(failureSummary(failed(LONG, '', { code: null, signal: 'SIGKILL' }))).toBe('ffmpeg failed (killed by the system, usually out of memory)');
  });

  it('names the first complaint, not the noise before it or the general lines after it', () => {
    expect(failureSummary(failed(LONG, [
      'Fontconfig error: No writable cache directories',
      '[Parsed_aresample_19 @ 0x5a] Cannot select channel layout for the link between filters Parsed_aresample_19 and Parsed_alimiter_20.',
      'Error reinitializing filters!', 'Error while processing the decoded data for stream #0:0',
    ].join('\n')))).toMatch(/^ffmpeg: \[Parsed_aresample_19 @ 0x5a\] Cannot select channel layout/);
  });

  it('names the track a download lacks, not the hint ffmpeg prints after it', () => {
    expect(failureSummary(failed(LONG, "Stream map '0:v:0' matches no streams.\nTo ignore this, add a trailing '?' to the map.\n")))
      .toBe("ffmpeg: Stream map '0:v:0' matches no streams.");
  });

  it('never shows a proxy address or its password', () => {
    const summary = failureSummary(failed('python3 -m yt_dlp --proxy http://user:secret@host:80 x', 'ERROR: Unable to connect to proxy http://user:secret@host:80'));
    expect(summary).toBe('yt-dlp: ERROR: Unable to connect to proxy <address>');
  });

  it('tells a worker out of memory or space apart from a clip that cannot render', () => {
    expect(isOutOfResources(failed(LONG, '', { signal: 'SIGKILL' }))).toBe(true);
    expect(isOutOfResources(Object.assign(new Error('write'), { code: 'ENOSPC' }))).toBe(true);
    expect(isOutOfResources(failed(LONG, 'Invalid data found when processing input'))).toBe(false);
    // Stopped by our own time limit, not by the system.
    expect(isOutOfResources(failed(LONG, '', { killed: true, signal: 'SIGKILL' }))).toBe(false);
  });

  it('knows a step our own time limit stopped, which another try may finish', () => {
    const slow = failed(LONG, '', { killed: true, signal: 'SIGTERM', code: null });
    expect(isTimedOut(slow)).toBe(true);
    expect(isTemporaryRenderFailure(slow)).toBe(true);
    expect(isTimedOut(failed(LONG, 'Invalid data found when processing input'))).toBe(false);
    expect(isTimedOut(new Error('Nothing is left of the clip after the cuts'))).toBe(false);
  });

  it('waits for failures that pass, not for a removed recording or our own checks', () => {
    expect(isTemporaryDownloadFailure(failed('python3 -m yt_dlp', 'Server returned 403 Forbidden (access denied)'))).toBe(true);
    expect(isTemporaryDownloadFailure(failed('python3 -m yt_dlp', 'ERROR: Connection reset by peer'))).toBe(true);
    expect(isTemporaryDownloadFailure(failed('python3 -m yt_dlp', 'ERROR: Video unavailable. This content is not available, try again later.'))).toBe(true);
    expect(isTemporaryDownloadFailure(failed('python3 -m yt_dlp', 'ERROR: Private video. Sign in if you have access'))).toBe(false);
    expect(isTemporaryDownloadFailure(new Error('Recording section is too large'))).toBe(false);
    expect(isTemporaryRenderFailure(failed(LONG, 'x'))).toBe(true);
    expect(isTemporaryRenderFailure(new TypeError('fetch failed'))).toBe(true);
    expect(isTemporaryRenderFailure(new Error('Nothing is left of the clip after the cuts'))).toBe(false);
  });

  it('knows a deleted recording from one the platform only refused for now', () => {
    expect(isRecordingGone(failed('python3 -m yt_dlp', 'ERROR: [twitch:vod] 1: Video v1 does not exist'))).toBe(true);
    expect(isRecordingGone(failed('python3 -m yt_dlp', 'ERROR: Video unavailable. This content is not available, try again later.'))).toBe(false);
    expect(isRecordingGone(failed('python3 -m yt_dlp', 'HTTP Error 403: Forbidden'))).toBe(false);
  });

  it('waits longer after the second try', () => {
    expect([1, 2, 9].map(renderRetryWaitMs)).toEqual([RENDER_RETRY_WAITS_MS[0], RENDER_RETRY_WAITS_MS[1], RENDER_RETRY_WAITS_MS[1]]);
  });
});
