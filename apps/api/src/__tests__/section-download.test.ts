import { execFile } from 'node:child_process';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { promisify } from 'node:util';
import { describe, expect, it } from 'vitest';
import { missingPictureSec, SECTION_DOWNLOAD_TIMEOUT_MS, sectionInputArgs } from '../engines/editing/render-clip.js';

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
      expect(await missingPictureSec(source, 6)).toBeCloseTo(2, 1);
      expect(await missingPictureSec(source, 4.1)).toBe(0);
      // A file that cannot be read is left to the render's own checks.
      expect(await missingPictureSec(join(directory, 'none.mp4'), 6)).toBe(0);
    } finally {
      await rm(directory, { recursive: true, force: true });
    }
  }, 20_000);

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
