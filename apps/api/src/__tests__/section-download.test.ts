import { execFile } from 'node:child_process';
import { appendFile, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { promisify } from 'node:util';
import { describe, expect, it } from 'vitest';
import { downloadFailureMessage, isTemporaryDownloadFailure, SectionSoundError } from '../engines/editing/render-failures.js';
import { downloadPublishedSection, holdSound, missingFromSection, SECTION_DOWNLOAD_TIMEOUT_MS, sectionInputArgs } from '../engines/editing/render-clip.js';

const run = promisify(execFile);

describe('Reading a remote section', () => {
  it('gives up on a silent connection only where ffmpeg reconnects without losing video', () => {
    expect(sectionInputArgs(true)).toContain('-rw_timeout 30000000');
    expect(sectionInputArgs(false)).not.toContain('-rw_timeout');
    expect(sectionInputArgs(false)).toContain('-reconnect 1');
    expect(SECTION_DOWNLOAD_TIMEOUT_MS).toBeGreaterThan(300_000);
  });

  it('notices a section whose picture ends before its sound', async () => {
    const directory = await mkdtemp(join(tmpdir(), 'section-short-'));
    try {
      await run('ffmpeg', ['-v', 'error', '-f', 'lavfi', '-i', 'testsrc2=s=320x180:r=30:d=4', '-f', 'lavfi', '-i', 'sine=d=6',
        '-c:v', 'libx264', '-preset', 'ultrafast', '-c:a', 'aac', 'source.mp4'], { cwd: directory });
      const source = join(directory, 'source.mp4');
      const missing = await missingFromSection(source, 6);
      expect(missing.pictureSec).toBeCloseTo(2, 1);
      expect(missing.soundSec).toBe(0);
      expect(await missingFromSection(source, 4.1)).toEqual({ pictureSec: 0, soundSec: 0 });
      // A file that cannot be read is left to the render's own checks.
      expect(await missingFromSection(join(directory, 'none.mp4'), 6)).toEqual({ pictureSec: 0, soundSec: 0 });
    } finally {
      await rm(directory, { recursive: true, force: true });
    }
  }, 20_000);

  it('notices a section whose sound ends before its picture, and holds a short end as silence', async () => {
    const directory = await mkdtemp(join(tmpdir(), 'section-sound-'));
    try {
      const source = join(directory, 'source.mp4');
      const make = (sound: string[]) => run('ffmpeg', ['-y', '-v', 'error', '-f', 'lavfi', '-i', 'testsrc2=s=320x180:r=30:d=6', ...sound,
        '-c:v', 'libx264', '-preset', 'ultrafast', '-c:a', 'aac', 'source.mp4'], { cwd: directory });
      await make(['-f', 'lavfi', '-i', 'sine=d=5']);
      const missing = await missingFromSection(source, 6);
      expect(missing.pictureSec).toBe(0);
      expect(missing.soundSec).toBeCloseTo(1, 1);
      await holdSound(directory, 6);
      expect(await missingFromSection(source, 6)).toEqual({ pictureSec: 0, soundSec: 0 });
      // No sound track at all counts as all of it.
      await make([]);
      expect(await missingFromSection(source, 6)).toEqual({ pictureSec: 0, soundSec: 6 });
    } finally {
      await rm(directory, { recursive: true, force: true });
    }
  }, 20_000);

  it('finds sound that starts late when yt-dlp left it out, and says when there is none', async () => {
    const directory = await mkdtemp(join(tmpdir(), 'section-late-'));
    const before = { python: process.env['YOUTUBE_SOURCE_PYTHON'], path: process.env['PYTHONPATH'] };
    try {
      const picture = ['-c:v', 'libx264', '-preset', 'ultrafast', '-pix_fmt', 'yuv420p'];
      const make = (args: string[]) => run('ffmpeg', ['-y', '-v', 'error', ...args], { cwd: directory });
      await make(['-f', 'lavfi', '-i', 'testsrc2=s=320x180:r=30:d=8', ...picture, 'silent.ts']);
      await make(['-f', 'lavfi', '-i', 'testsrc2=s=320x180:r=30:d=6', '-f', 'lavfi', '-i', 'sine=d=6', ...picture, '-c:a', 'aac', '-output_ts_offset', '8', 'b.ts']);
      await writeFile(join(directory, 'late.ts'), await readFile(join(directory, 'silent.ts')));
      await appendFile(join(directory, 'late.ts'), await readFile(join(directory, 'b.ts')));
      // Stands in for yt-dlp: the quick way fails, and a section is copied by ffmpeg with the arguments it was given.
      await writeFile(join(directory, 'yt_dlp.py'), [
        'import subprocess, sys', 'args = sys.argv', "if '-g' in args: sys.exit(1)",
        "given = args[args.index('--downloader-args') + 1].split(':', 1)[1].split()",
        "given = given[:given.index('-reconnect')]",
        "subprocess.run(['ffmpeg', '-y', '-v', 'error', *given, '-i', args[-1].rsplit('/', 1)[1], '-c', 'copy', 'section.mp4'], check=True)",
      ].join('\n'));
      process.env['YOUTUBE_SOURCE_PYTHON'] = process.platform === 'win32' ? 'python' : 'python3';
      process.env['PYTHONPATH'] = directory;

      await downloadPublishedSection('https://www.twitch.tv/videos/late.ts', 0, 14, directory, false);
      expect(await missingFromSection(join(directory, 'source.mp4'), 14)).toEqual({ pictureSec: 0, soundSec: 0 });

      const error = await downloadPublishedSection('https://www.twitch.tv/videos/silent.ts', 0, 8, directory, false).then(() => null, (e: unknown) => e);
      expect(error).toBeInstanceOf(SectionSoundError);
      expect(downloadFailureMessage(error)).toBe('This part of the recording has no sound, so this clip was not made.');
      expect(isTemporaryDownloadFailure(error)).toBe(false);
      expect(isTemporaryDownloadFailure(new SectionSoundError('short', ''))).toBe(true);
    } finally {
      for (const [name, value] of [['YOUTUBE_SOURCE_PYTHON', before.python], ['PYTHONPATH', before.path]] as const) {
        if (value === undefined) delete process.env[name]; else process.env[name] = value;
      }
      await rm(directory, { recursive: true, force: true });
    }
  }, 60_000);

  it('picks a frozen YouTube download up where it stopped, with every frame', async () => {
    const directory = await mkdtemp(join(tmpdir(), 'section-download-'));
    const starts: number[] = [];
    let server: ReturnType<typeof createServer> | undefined;
    try {
      await run('ffmpeg', ['-v', 'error', '-f', 'lavfi', '-i', 'testsrc2=s=640x360:r=30:d=6', '-c:v', 'libx264', '-preset', 'ultrafast',
        '-pix_fmt', 'yuv420p', '-movflags', '+faststart', 'remote.mp4'], { cwd: directory });
      const file = await readFile(join(directory, 'remote.mp4'));
      server = createServer((request, response) => {
        const from = Number(/bytes=(\d+)/.exec(request.headers.range ?? '')?.[1] ?? 0);
        starts.push(from);
        response.writeHead(request.headers.range ? 206 : 200, { 'Content-Type': 'video/mp4', 'Accept-Ranges': 'bytes',
          'Content-Length': file.length - from, 'Content-Range': `bytes ${from}-${file.length - 1}/${file.length}` });
        // The first answer stops halfway and never closes.
        if (starts.length === 1) response.write(file.subarray(0, file.length >> 1));
        else response.end(file.subarray(from));
      });
      await new Promise<void>((resolve) => server!.listen(0, '127.0.0.1', resolve));
      const url = `http://127.0.0.1:${(server.address() as AddressInfo).port}/v.mp4`;
      // One second instead of thirty, so the test is quick.
      const input = sectionInputArgs(true).replace('30000000', '1000000').split(' ');
      await run('ffmpeg', ['-v', 'error', ...input, '-i', url, '-c', 'copy', 'section.mp4'], { cwd: directory, timeout: 20_000 });
      const { stdout } = await run('ffprobe', ['-v', 'error', '-count_packets', '-select_streams', 'v', '-show_entries', 'stream=nb_read_packets',
        '-of', 'csv=p=0', 'section.mp4'], { cwd: directory });
      expect(Number(stdout.trim())).toBe(180);
      expect(starts.length).toBeGreaterThan(1);
      expect(starts.at(-1)).toBeGreaterThan(0);
    } finally {
      server?.closeAllConnections();
      server?.close();
      await rm(directory, { recursive: true, force: true });
    }
  }, 40_000);
});
