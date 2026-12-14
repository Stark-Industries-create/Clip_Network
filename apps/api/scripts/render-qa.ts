/**
 * Finished-render checks over a set of MP4s, for comparing clips and edit styles against the same measurements the
 * render runs (benchmark corpus, editing plan P0).
 *
 *   npm run render-qa -- path/to/clips            every .mp4 in the folder
 *   npm run render-qa -- a.mp4 b.mp4 --json       named files, JSON output
 *
 * A caption file next to a clip with the same name (clip.ass) is measured for caption placement; without one the
 * placement check is skipped, since captions burned into a finished video cannot be told apart from the picture.
 */
import { execFile } from 'node:child_process';
import { existsSync, readdirSync, statSync } from 'node:fs';
import { basename, dirname, extname, join, resolve } from 'node:path';
import { promisify } from 'node:util';
import { reviewFinishedRender, type EditCheck } from '@clip-network/clip-engine';
import { CAPTION_SAMPLE_SEC, measureCaptionBoxes, runClipQa } from '../src/engines/editing/clip-qa.js';

async function probe(file: string) {
  const { stdout } = await promisify(execFile)('ffprobe', ['-v', 'error', '-select_streams', 'v:0',
    '-show_entries', 'stream=width,height:format=duration', '-of', 'json', file], { timeout: 15_000 });
  const data = JSON.parse(stdout) as { streams: { width: number; height: number }[]; format: { duration: string } };
  return { width: data.streams[0]!.width, height: data.streams[0]!.height, durationSec: Number(data.format.duration) };
}

function clipFiles(args: string[]): string[] {
  return args.flatMap((arg) => {
    const path = resolve(arg);
    if (!existsSync(path)) throw new Error(`Not found: ${arg}`);
    return statSync(path).isDirectory()
      ? readdirSync(path).filter((name) => extname(name).toLowerCase() === '.mp4').sort().map((name) => join(path, name))
      : [path];
  });
}

async function measure(file: string) {
  const { width, height, durationSec } = await probe(file);
  const frame = { width, height };
  const qa = await runClipQa(file, { durationSec });
  const ass = file.replace(/\.mp4$/i, '.ass');
  const captionBoxes = existsSync(ass)
    ? await measureCaptionBoxes([basename(ass)], { cwd: dirname(ass), frame, durationSec })
    : null;
  const checks = reviewFinishedRender({
    durationSec, frame, loudness: qa.measurements.loudness, black: qa.measurements.black,
    ...(qa.measurements.freeze ? { freeze: qa.measurements.freeze } : {}),
    captionBoxes, captionSampleSec: CAPTION_SAMPLE_SEC,
  });
  return { file: basename(file), durationSec: Math.round(durationSec * 10) / 10, frame: `${width}x${height}`, checks, issues: qa.issues };
}

const cell = (check: EditCheck | undefined) => (check ? `${check.ok ? 'ok' : 'LOOK'} ${check.value ?? ''}`.trim() : '-');

async function main() {
  const argv = process.argv.slice(2);
  const json = argv.includes('--json');
  const files = clipFiles(argv.filter((arg) => arg !== '--json'));
  if (files.length === 0) throw new Error('Give one or more .mp4 files or folders.');
  const results = [];
  for (const file of files) {
    try {
      results.push(await measure(file));
    } catch (error) {
      results.push({ file: basename(file), error: error instanceof Error ? error.message : String(error) });
    }
  }
  if (json) {
    console.log(JSON.stringify(results, null, 2));
    return;
  }
  console.log(['clip', 'length', 'sound (LUFS)', 'dead picture (s)', 'caption placement (s)'].join('\t'));
  for (const result of results) {
    if ('error' in result) {
      console.log(`${result.file}\terror: ${result.error}`);
      continue;
    }
    const byId = Object.fromEntries(result.checks.map((check) => [check.id, check])) as Partial<Record<EditCheck['id'], EditCheck>>;
    console.log([result.file, `${result.durationSec} s`, cell(byId.LOUDNESS), cell(byId.DEAD_PICTURE), cell(byId.SAFE_ZONE)].join('\t'));
    for (const check of result.checks.filter((c) => !c.ok)) console.log(`\t${check.id}: ${check.detail}`);
  }
}

main().catch((error: unknown) => {
  console.error(error instanceof Error ? error.message : error);
  process.exit(1);
});
