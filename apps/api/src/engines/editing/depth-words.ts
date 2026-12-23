import { execFile } from 'node:child_process';
import { writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';
import { cpuStepMs, encoderThreads, wordPictureAss, WORD_PICTURE_SIZE, type DepthWord } from '@clip-network/clip-engine';
import type { DepthWordLook } from '@clip-network/shared';

/** A finished stretch of picture with the word behind the person, on the finished timeline. */
export interface DepthPicture { file: string; atSec: number; durationSec: number; word: string }

const run = promisify(execFile);

/** The person cut-out model; without one, styles with depth words render without them. */
export function depthWordsModel(env: NodeJS.ProcessEnv = process.env) {
  return env['PERSON_MASK_MODEL']?.trim() || null;
}

interface Result { ok: boolean; reason?: string; start?: number; frames?: number }

/**
 * Puts up to `limit` of the words behind the person. `moments` come best first; the ones after the limit are spares for
 * those where the person cannot be cut out cleanly or the word would not be readable. `plate` renders a stretch of the
 * clip without captions into the folder.
 */
export async function depthPictures(directory: string, moments: readonly DepthWord[], options: {
  look: DepthWordLook; limit: number; color: string; face: string; scriptFont: string; top: number; bottom: number; model: string;
  plate: (at: { atSec: number; durationSec: number; file: string }) => Promise<unknown>;
}): Promise<{ pictures: DepthPicture[]; reasons: string[] }> {
  const pictures: DepthPicture[] = [];
  const reasons: string[] = [];
  const script = fileURLToPath(new URL('../../../scripts/depth-words.py', import.meta.url));
  for (let next = 0; next < moments.length && pictures.length < options.limit;) {
    const batch = moments.slice(next, next + options.limit - pictures.length).map((moment, index) => ({ ...moment, id: next + index }));
    next += batch.length;
    for (const { id, word, spoken, atSec, durationSec } of batch) {
      await writeFile(join(directory, `depth-${id}.ass`), wordPictureAss({ word, spoken }, options.face, options.scriptFont), 'utf8');
      await run('ffmpeg', ['-y', '-v', 'error', '-f', 'lavfi', '-i', `color=black:s=${WORD_PICTURE_SIZE}`, '-vf', `ass=depth-${id}.ass`,
        '-frames:v', '1', '-update', '1', `depth-${id}.png`], { cwd: directory, timeout: cpuStepMs(20_000) });
      await options.plate({ atSec, durationSec, file: `depth-${id}-plate.mp4` });
    }
    const job = `depth-job-${next}.json`;
    await writeFile(join(directory, job), JSON.stringify({
      model: options.model, threads: encoderThreads() ?? 4,
      moments: batch.map(({ id, saidSec, atSec }) => ({
        video: `depth-${id}-plate.mp4`, word: `depth-${id}.png`, output: `depth-${id}.mp4`, look: options.look, color: options.color,
        at: Math.round((saidSec - atSec) * 30), top: options.top, bottom: options.bottom,
      })),
    }));
    const { stdout } = await run(process.env['YOUTUBE_SOURCE_PYTHON'] || 'python3', [script, job],
      { cwd: directory, timeout: cpuStepMs(45_000 * batch.length), maxBuffer: 4 * 1024 * 1024 });
    const results = (JSON.parse(stdout) as { moments: Result[] }).moments;
    batch.forEach(({ id, word, atSec }, index) => {
      const result = results[index];
      if (result?.ok && result.frames) {
        pictures.push({ file: `depth-${id}.mp4`, atSec: atSec + (result.start ?? 0) / 30, durationSec: result.frames / 30, word });
      } else reasons.push(result?.reason ?? 'no result');
    });
  }
  return { pictures: pictures.sort((a, b) => a.atSec - b.atSec), reasons };
}
