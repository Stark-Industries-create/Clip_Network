/**
 * Spike for docs/LIVE_CLIPPING_PLAN.md, step 0: can we fetch a time range of a YouTube broadcast that is still live?
 *
 * Usage (from apps/api):
 *   npx tsx scripts/live-window-spike.ts <youtube-url> [startSec] [endSec]
 * Inside the production worker container (no tsx there; Node strips the types):
 *   NODE_USE_ENV_PROXY=1 HTTPS_PROXY=$YTDLP_PROXY node --experimental-strip-types /tmp/spike.ts <youtube-url>
 * Env: YOUTUBE_SOURCE_PYTHON or PYTHON (default "python3") must have yt-dlp; ffmpeg must be on PATH.
 * Like the worker, yt-dlp goes through YTDLP_PROXY (unless "off" or unset) and uses the PO token server in
 * YTDLP_POT_URL. Segment requests use Node's fetch, which follows HTTPS_PROXY only with NODE_USE_ENV_PROXY=1.
 *
 * It asks yt-dlp for the live audio HLS playlist, reads the segment length and media sequence, finds how far back
 * the server still serves segments (the DVR depth), then downloads [startSec, endSec) of stream time by segment
 * number, joins it with ffmpeg and reports the time it took. Signed media URLs are never printed.
 */
import { execFile } from 'node:child_process';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { promisify } from 'node:util';

const run = promisify(execFile);
const python = process.env['YOUTUBE_SOURCE_PYTHON'] || process.env['PYTHON'] || 'python3';
const proxy = process.env['YTDLP_PROXY']?.split(',')[0]?.trim();
const pot = process.env['YTDLP_POT_URL']?.trim();
/** The same access options the worker passes to yt-dlp (see yt-dlp-access.ts), first proxy only. */
const accessArgs = [
  ...(proxy && proxy !== 'off' ? ['--proxy', proxy] : []),
  ...(pot ? ['--extractor-args', `youtubepot-bgutilhttp:base_url=${pot}`] : []),
];

interface LivePlaylist {
  segmentSec: number;
  /** Media sequence of the first segment listed. */
  firstSeq: number;
  /** Media sequence of the newest segment: the live edge. */
  lastSeq: number;
  firstProgramTime: string | null;
  /** One segment URL, used as a template: its `/sq/N/` part selects the segment. */
  template: string;
}

async function livePlaylist(url: string): Promise<LivePlaylist> {
  // Audio only, HLS: the lowest-cost format that lists numbered segments while the broadcast is live.
  const { stdout } = await run(python, ['-m', 'yt_dlp', '--js-runtimes', 'node', '--no-warnings', ...accessArgs,
    '-f', 'ba[protocol^=m3u8]/233/234', '-g', url], { timeout: 90_000, maxBuffer: 1024 * 1024 });
  const res = await fetch(stdout.trim());
  if (!res.ok) throw new Error(`Playlist request failed: ${res.status}`);
  const text = await res.text();
  const segmentSec = Number(/#EXT-X-TARGETDURATION:(\d+)/.exec(text)?.[1]);
  const firstSeq = Number(/#EXT-X-MEDIA-SEQUENCE:(\d+)/.exec(text)?.[1]);
  const uris = text.split(/\r?\n/).filter((line) => line.startsWith('http'));
  if (!segmentSec || !Number.isFinite(firstSeq) || !uris[0] || !/\/sq\/\d+/.test(uris[0])) {
    throw new Error('Playlist has no numbered segments: not a live HLS playlist this spike understands');
  }
  return {
    segmentSec, firstSeq, lastSeq: firstSeq + uris.length - 1,
    firstProgramTime: /#EXT-X-PROGRAM-DATE-TIME:(\S+)/.exec(text)?.[1] ?? null, template: uris[0],
  };
}

const segmentUrl = (template: string, seq: number) => template.replace(/\/sq\/\d+/, `/sq/${seq}`);

async function served(template: string, seq: number) {
  const res = await fetch(segmentUrl(template, seq), { method: 'GET' });
  await res.arrayBuffer().catch(() => undefined);
  return res.ok;
}

/** Oldest segment the server still serves, by binary search (assumes the DVR is one unbroken stretch). */
async function oldestServed(list: LivePlaylist) {
  if (await served(list.template, 0)) return 0;
  let lo = 0, hi = list.firstSeq;
  while (hi - lo > 1) {
    const mid = Math.floor((lo + hi) / 2);
    if (await served(list.template, mid)) hi = mid; else lo = mid;
  }
  return hi;
}

/**
 * Requests are paced: an unpaced burst of about 100 segment requests makes the media server answer 401 to the rest
 * for a while, while 40 requests a second for 600 segments passed (measured 2026-12-10). 30 a second leaves margin.
 */
async function downloadWindow(list: LivePlaylist, fromSeq: number, toSeq: number, dir: string, perSecond = Number(process.env['SEGMENTS_PER_SEC'] ?? 30)) {
  const seqs = Array.from({ length: toSeq - fromSeq }, (_, i) => fromSeq + i);
  const failed: number[] = [];
  const statuses: Record<number, number> = {};
  const jobs: Promise<void>[] = [];
  for (const seq of seqs) {
    jobs.push(fetch(segmentUrl(list.template, seq)).then(async (res) => {
      if (!res.ok) { failed.push(seq); statuses[res.status] = (statuses[res.status] ?? 0) + 1; await res.arrayBuffer().catch(() => undefined); return; }
      await writeFile(join(dir, `${seq}.aac`), Buffer.from(await res.arrayBuffer()));
    }));
    await new Promise((resolve) => setTimeout(resolve, 1000 / perSecond));
  }
  await Promise.all(jobs);
  const ok = seqs.filter((seq) => !failed.includes(seq));
  await writeFile(join(dir, 'list.txt'), ok.map((seq) => `file '${join(dir, `${seq}.aac`).replace(/\\/g, '/')}'`).join('\n'));
  const out = join(dir, 'window.m4a');
  await run('ffmpeg', ['-v', 'error', '-f', 'concat', '-safe', '0', '-i', join(dir, 'list.txt'), '-c', 'copy', out, '-y']);
  const probe = await run('ffprobe', ['-v', 'error', '-show_entries', 'format=duration', '-of', 'csv=p=0', out]);
  return { requested: seqs.length, failed: failed.length, failedStatuses: statuses, durationSec: Number(probe.stdout.trim()) };
}

async function main() {
  const [url, startArg, endArg] = process.argv.slice(2);
  if (!url) throw new Error('Usage: tsx scripts/live-window-spike.ts <youtube-url> [startSec] [endSec]');
  const list = await livePlaylist(url);
  const oldest = await oldestServed(list);
  const edgeSec = (list.lastSeq + 1) * list.segmentSec;
  console.log({
    ytDlpRoute: accessArgs.includes('--proxy') ? 'proxy' : 'direct', poToken: Boolean(pot),
    segmentRoute: process.env['NODE_USE_ENV_PROXY'] === '1' && process.env['HTTPS_PROXY'] ? 'proxy' : 'direct',
    segmentSec: list.segmentSec, playlistSegments: list.lastSeq - list.firstSeq + 1,
    playlistSpanSec: (list.lastSeq - list.firstSeq + 1) * list.segmentSec, firstProgramTime: list.firstProgramTime,
    // Valid as stream time only when the sequence starts at 0 with the broadcast (true for a normal stream).
    edgeSec, oldestServedSeq: oldest, dvrDepthSec: (list.lastSeq - oldest + 1) * list.segmentSec,
  });
  const startSec = Math.max(Number(startArg ?? edgeSec - 1290), oldest * list.segmentSec);
  const endSec = Math.min(Number(endArg ?? startSec + 1200), edgeSec);
  const dir = await mkdtemp(join(tmpdir(), 'live-window-'));
  try {
    const started = Date.now();
    const result = await downloadWindow(list, Math.floor(startSec / list.segmentSec), Math.ceil(endSec / list.segmentSec), dir);
    console.log({ window: [startSec, endSec], ...result, tookSec: (Date.now() - started) / 1000 });
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}

main().catch((error) => { console.error(error instanceof Error ? error.message : error); process.exit(1); });
