import { execFile } from 'node:child_process';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { promisify } from 'node:util';
import { describe, expect, it } from 'vitest';
import { logSafeError } from '../engines/distribution/pipeline.js';
import { backCatalogue, MAX_NEW_PER_SCAN } from '../engines/editing/channel-monitor.js';
import { cutHlsSection } from '../engines/editing/fast-section.js';
import type { ParsedFeedVideo } from '../integrations/scheduler.js';

const video = (id: string, extra: Partial<ParsedFeedVideo> = {}): ParsedFeedVideo => ({
  externalVideoId: id, title: id, videoUrl: `https://www.twitch.tv/videos/${id}`, publishedAt: new Date(), streamStatus: 'REPLAY', ...extra,
});
const stored = (detectionStatus = 'SKIPPED', detectionSource = 'TWITCH_REPLAY_MONITOR') => ({ detectionStatus, detectionSource });

describe('Back catalogue', () => {
  it('holds the old recordings a listing runs into when the last known one was deleted', () => {
    // The first scan stored 15; the newest of them, where the next listing would have stopped, is gone.
    const known = new Map(Array.from({ length: 14 }, (_, i) => [`k${i}`, stored(i ? 'SKIPPED' : 'CLIPPED')] as const));
    const listing = [video('new'), ...[...known.keys()].map((id) => video(id)), ...Array.from({ length: 35 }, (_, i) => video(`old${i}`))];
    const old = backCatalogue(listing, known);
    expect(old.size).toBe(35);
    expect(old.has('new')).toBe(false);
  });

  it('keeps the newest few when none of the listed recordings is known', () => {
    const listing = Array.from({ length: 20 }, (_, i) => video(`v${i}`));
    const old = backCatalogue(listing, new Map());
    expect(listing.filter((entry) => !old.has(entry.externalVideoId)).map((entry) => entry.externalVideoId))
      .toEqual(listing.slice(0, MAX_NEW_PER_SCAN).map((entry) => entry.externalVideoId));
  });

  it('is not misled by a live broadcast, a pasted link or another tab', () => {
    const known = new Map([['live', stored('LIVE')], ['pasted', stored('CLIPPED', 'PASTED_REPLAY')], ['upload', stored()]]);
    const listing = [video('live', { streamStatus: 'LIVE' }), video('pasted'), video('fresh')];
    expect(backCatalogue(listing, known).size).toBe(0);
    const tabs = [video('upload', { discoveryTab: 'videos' }), video('older', { discoveryTab: 'videos' }), video('stream', { discoveryTab: 'streams' })];
    expect([...backCatalogue(tabs, known)]).toEqual(['older']);
  });
});

describe('Sections whose sound starts late', () => {
  it('finds the sound, and still fails for one without any, with a reason that says so', async () => {
    const directory = await mkdtemp(join(tmpdir(), 'late-sound-'));
    const run = (args: string[]) => promisify(execFile)('ffmpeg', ['-y', '-v', 'error', ...args], { cwd: directory });
    const picture = ['-c:v', 'libx264', '-preset', 'ultrafast', '-pix_fmt', 'yuv420p'];
    try {
      await run(['-f', 'lavfi', '-i', 'testsrc2=s=320x180:r=30:d=8', ...picture, 'a.ts']);
      await run(['-f', 'lavfi', '-i', 'testsrc2=s=320x180:r=30:d=6', '-f', 'lavfi', '-i', 'sine=d=6', ...picture, '-c:a', 'aac', '-output_ts_offset', '8', 'b.ts']);
      await writeFile(join(directory, 'joined.ts'), Buffer.concat([await readFile(join(directory, 'a.ts')), await readFile(join(directory, 'b.ts'))]));
      await cutHlsSection({ path: join(directory, 'joined.ts'), startSec: 0 }, 14, directory);
      const { stdout } = await promisify(execFile)('ffprobe', ['-v', 'error', '-show_entries', 'stream=codec_type', '-of', 'csv=p=0', 'source.mp4'], { cwd: directory });
      expect(stdout.trim().split(/\s+/)).toEqual(['video', 'audio']);

      const silent = await cutHlsSection({ path: join(directory, 'a.ts'), startSec: 0 }, 8, directory).then(() => null, (error: unknown) => error);
      expect(logSafeError(silent)).toContain('matches no streams');
    } finally {
      await rm(directory, { recursive: true, force: true });
    }
  }, 30_000);
});
