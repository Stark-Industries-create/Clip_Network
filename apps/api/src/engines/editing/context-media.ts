import { execFile } from 'node:child_process';
import { join } from 'node:path';
import { stat } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';
import { indexEpisodeVisuals, keywordsOf, planContextPanels, type TimedSpeechCue, type VisualSpan } from '@clip-network/clip-engine';
import type { BrollInsert } from './media-plan.js';

const run = promisify(execFile);

/** Search a single bounded window, favoring recurring concrete words outside the clip. */
export function visualWindow(transcript: readonly TimedSpeechCue[], speech: readonly TimedSpeechCue[],
  clipStart: number, clipEnd: number, duration: number) {
  const topics = new Set(speech.flatMap(c => keywordsOf(c.text)));
  const buckets = new Map<number, Set<string>>();
  for (const cue of transcript) {
    if (cue.startSec < clipEnd && cue.endSec > clipStart) continue;
    const start = Math.floor(cue.startSec / 90) * 90;
    const hits = buckets.get(start) ?? new Set<string>();
    for (const k of keywordsOf(cue.text)) if (topics.has(k)) hits.add(k);
    if (hits.size) buckets.set(start, hits);
  }
  // Opening montages often show examples that recur later in the conversation.
  const strength = ([start,hits]: [number, Set<string>]) => hits.size * (start === 0 ? 2 : 1);
  const best = [...buckets].sort((a,b) => strength(b) - strength(a) || a[0] - b[0])[0];
  return best ? { start: best[0], end: Math.min(duration, best[0] + 95) } : null;
}

export async function detectVisuals(source: string, start: number, length: number): Promise<VisualSpan[]> {
  const model = process.env['FACECAM_YUNET_MODEL'];
  if (!model) return [];
  const script = fileURLToPath(new URL('../../../scripts/context-shots.py', import.meta.url));
  const { stdout } = await run(process.env['YOUTUBE_SOURCE_PYTHON'] || 'python3',
    [script, source, model, String(start), String(length)], { timeout: 45_000, maxBuffer: 128 * 1024 });
  return JSON.parse(stdout) as VisualSpan[];
}

export async function episodeInserts(options: {
  source: string; directory: string; offset: number; clipStart: number; clipEnd: number; duration: number;
  transcript: readonly TimedSpeechCue[]; speech: readonly TimedSpeechCue[]; spans: readonly VisualSpan[]; count: number;
}): Promise<BrollInsert[]> {
  const assets = indexEpisodeVisuals(options.spans, options.transcript, options.offset, options.clipStart, options.clipEnd);
  const matches = planContextPanels(options.speech, assets, options.duration, options.count);
  const inserts: BrollInsert[] = [];
  for (const { assetId, ...panel } of matches) {
    const shot = assets.find(a => a.id === assetId)!;
    const file = 'episode' + inserts.length + (panel.still ? '.jpg' : '.mp4');
    const length = shot.end - shot.start;
    const seek = panel.still ? (shot.anchors.get(panel.label) ?? shot.start + length / 2) : shot.start + 0.08;
    const args = panel.still ? ['-frames:v','1','-q:v','2'] :
      ['-t', String(Math.min(panel.durationSec, length - 0.16)), '-c:v','libx264','-preset','veryfast','-pix_fmt','yuv420p'];
    await run('ffmpeg', ['-y','-v','error','-protocol_whitelist','file','-ss',String(seek),'-i',options.source,
      '-an','-vf',"scale='min(1280,iw)':-2", ...args, join(options.directory, file)], { timeout: 20_000 });
    if ((await stat(join(options.directory, file)).catch(() => null))?.size)
      inserts.push({ file, panel, atSec: panel.atSec, durationSec: panel.durationSec, source: 'EPISODE' });
  }
  return inserts;
}
