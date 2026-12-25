import type { ClipJob, PrismaClient } from '@prisma/client';
import { finishedOrder, planEditTimeline, TRANSITION_SEC, type TimedSpeechCue, type TimeRange } from '@clip-network/clip-engine';
import { frameSizeOf } from '@clip-network/shared';
import { buildTenantClipObjectKey, createPresignedS3Url, listObjectKeys, type S3StorageConfig } from '../../integrations/storage.js';
import { cachedCutJson } from './editor-assets.js';
import { currentEdits } from './editor-captions.js';
import { styleForClip } from './editing-styles.js';
import { pickCachedSection, sectionCacheFolder, sourceChunkKeys } from './render-clip.js';

/** Frame rate of the exported sequence; editors conform sources of another rate to it. */
export const TIMELINE_FPS = 30;
/** How long a signed source download link works. */
const SOURCE_LINK_SEC = 60 * 60;

/** Where the clip sits in the downloadable source file, and the edit on top of it. */
export interface TimelineInput {
  name: string;
  width: number;
  height: number;
  /** File name the timeline points at; the source download is saved under it. */
  sourceFileName: string;
  /** Seconds into the source file where the uncut clip starts. */
  clipInSec: number;
  /** Parts of the clip in the order the finished clip plays them (clip seconds): any cold open first, then the kept parts. */
  parts: readonly TimeRange[];
}

const xml = (text: string) => text.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
const frames = (sec: number) => Math.max(0, Math.round(sec * TIMELINE_FPS));

/**
 * The clip as an editable sequence in Final Cut Pro 7 XML (xmeml 5): Premiere Pro and DaVinci Resolve both
 * import it. Each kept part is one video and one audio clip item cut from the source file, butted end to end.
 */
export function buildTimelineXml(input: TimelineInput): string {
  const rate = `<rate><timebase>${TIMELINE_FPS}</timebase><ntsc>FALSE</ntsc></rate>`;
  let at = 0;
  const items = input.parts.map((part, index) => {
    const inFrame = frames(input.clipInSec + part.startSec);
    const outFrame = Math.max(inFrame + 1, frames(input.clipInSec + part.endSec));
    const start = at;
    at += outFrame - inFrame;
    return { index: index + 1, inFrame, outFrame, start, end: at };
  });
  const sourceEnd = Math.max(1, ...items.map((item) => item.outFrame));
  // The file is described once, on the first video item; every other item refers to it by id.
  const file = (full: boolean) => full
    ? `<file id="source-file"><name>${xml(input.sourceFileName)}</name><pathurl>${xml(encodeURI(input.sourceFileName))}</pathurl>${rate}<duration>${sourceEnd}</duration>`
      // The editor reads the footage's own size and rate from the file once it is linked.
      + '<media><video/><audio><channelcount>2</channelcount></audio></media></file>'
    : '<file id="source-file"/>';
  const clipItem = (kind: 'video' | 'audio', item: typeof items[number]) =>
    `<clipitem id="${kind}-${item.index}"><name>${xml(input.name)}</name><enabled>TRUE</enabled><duration>${sourceEnd}</duration>${rate}`
    + `<start>${item.start}</start><end>${item.end}</end><in>${item.inFrame}</in><out>${item.outFrame}</out>`
    + file(kind === 'video' && item.index === 1)
    + (kind === 'audio' ? '<sourcetrack><mediatype>audio</mediatype><trackindex>1</trackindex></sourcetrack>' : '')
    + '</clipitem>';
  return '<?xml version="1.0" encoding="UTF-8"?>\n<!DOCTYPE xmeml>\n<xmeml version="5">'
    + `<sequence id="clip-sequence"><name>${xml(input.name)}</name><duration>${at}</duration>${rate}`
    + '<media><video><format><samplecharacteristics>'
    + `${rate}<width>${input.width}</width><height>${input.height}</height><pixelaspectratio>square</pixelaspectratio>`
    + '</samplecharacteristics></format>'
    + `<track>${items.map((item) => clipItem('video', item)).join('')}</track></video>`
    + `<audio><track>${items.map((item) => clipItem('audio', item)).join('')}</track></audio></media>`
    + '</sequence></xmeml>\n';
}

/** A frame count as an FCPXML rational time ("45/30s"). */
const fcpTime = (frameCount: number) => `${frameCount}/${TIMELINE_FPS}s`;

/**
 * The same sequence as Final Cut Pro XML (FCPXML 1.8, which Final Cut Pro 10.4.1 and later import): one project
 * whose primary storyline holds each kept part as a clip of the source file, butted end to end. The asset points
 * at the source file by name, so Final Cut shows it offline until it is relinked to the downloaded file. Captions
 * are not in it: Final Cut imports the SRT separately (File, Import, Captions).
 */
export function buildFcpxml(input: TimelineInput): string {
  let at = 0;
  const items = input.parts.map((part) => {
    const inFrame = frames(input.clipInSec + part.startSec);
    const length = Math.max(1, frames(input.clipInSec + part.endSec) - inFrame);
    const offset = at;
    at += length;
    return { inFrame, length, offset };
  });
  const sourceEnd = Math.max(1, ...items.map((item) => item.inFrame + item.length));
  const name = xml(input.name);
  return '<?xml version="1.0" encoding="UTF-8"?>\n<!DOCTYPE fcpxml>\n<fcpxml version="1.8">'
    + '<resources>'
    + `<format id="r1" frameDuration="1/${TIMELINE_FPS}s" width="${input.width}" height="${input.height}"/>`
    // The footage's own size and rate are read from the file once it is linked.
    + `<asset id="r2" name="${xml(input.sourceFileName)}" src="${xml(encodeURI(input.sourceFileName))}" start="0s" duration="${fcpTime(sourceEnd)}" hasVideo="1" hasAudio="1" audioSources="1" audioChannels="2"/>`
    + '</resources>'
    + `<library><event name="Clip Network"><project name="${name}">`
    + `<sequence format="r1" duration="${fcpTime(at)}" tcStart="0s" tcFormat="NDF"><spine>`
    + items.map((item) => `<asset-clip ref="r2" name="${name}" offset="${fcpTime(item.offset)}" start="${fcpTime(item.inFrame)}" duration="${fcpTime(item.length)}"/>`).join('')
    + '</spine></sequence></project></event></library></fcpxml>\n';
}

const srtTime = (sec: number) => {
  const ms = Math.max(0, Math.round(sec * 1000));
  const pad = (value: number, size = 2) => String(value).padStart(size, '0');
  return `${pad(Math.floor(ms / 3_600_000))}:${pad(Math.floor(ms / 60_000) % 60)}:${pad(Math.floor(ms / 1000) % 60)},${pad(ms % 1000, 3)}`;
};

/** Captions as SubRip (.srt), one block per cue, for a caption track in the editor. */
export function buildSrt(cues: readonly TimedSpeechCue[]): string {
  return cues
    .filter((cue) => cue.text.trim() && cue.endSec > cue.startSec)
    .map((cue, index) => `${index + 1}\n${srtTime(cue.startSec)} --> ${srtTime(cue.endSec)}\n${cue.text.trim()}\n`)
    .join('\n');
}

const assSec = (time: string) => {
  const [h, m, sec] = time.split(':');
  return Number(h) * 3600 + Number(m) * 60 + Number(sec);
};

/**
 * Caption lines from a clip's burned-in ASS file (finished-timeline seconds): override tags removed, line breaks
 * as spaces, and the repeated lines word highlighting makes joined into one. Pure, for tests.
 */
export function cuesFromAss(ass: string): TimedSpeechCue[] {
  const cues: TimedSpeechCue[] = [];
  for (const line of ass.split(/\r?\n/)) {
    const match = /^Dialogue:\s*\d+,(\d+:\d{2}:\d{2}(?:\.\d+)?),(\d+:\d{2}:\d{2}(?:\.\d+)?),([^,]*),(?:[^,]*,){5}(.*)$/.exec(line);
    if (!match || !/caption/i.test(match[3]!)) continue;
    const text = match[4]!.replace(/\{[^}]*\}/g, '').replace(/\\[Nnh]/g, ' ').replace(/\s+/g, ' ').trim();
    if (!text) continue;
    const cue = { startSec: assSec(match[1]!), endSec: assSec(match[2]!), text };
    const last = cues.at(-1);
    if (last && last.text === cue.text && cue.startSec - last.endSec < 0.05) last.endSec = Math.max(last.endSec, cue.endSec);
    else cues.push(cue);
  }
  return cues;
}

/**
 * A stored cut as the export lays it out, with straight cuts: any cold open first, then each kept part once and in
 * order, and the captions on that timeline (the cold open's words twice, as in the clip). Pure, for tests.
 */
export function exportCut(parts: readonly TimeRange[], coldOpen: readonly TimeRange[] | null, cues: readonly TimedSpeechCue[] | null) {
  const order = finishedOrder(parts, coldOpen, 0);
  return { segments: order.segments, captions: cues ? order.remap(cues) : null };
}

/** A file name for the download: lower-case letters, digits and dashes only. */
export function exportFileStem(title: string) {
  return title.normalize('NFKD').replace(/[^\w\s-]/g, '').trim().replace(/[\s_]+/g, '-').replace(/-+/g, '-').slice(0, 60).toLowerCase() || 'clip';
}

/**
 * Everything an editor needs to finish the clip elsewhere: the sequence, its captions and a link to the
 * source footage. Cuts made in the editor and pauses the style removed come out as separate clip items.
 * Null when the source footage is no longer stored.
 */
export async function timelineExport(prisma: PrismaClient, storage: S3StorageConfig, browserStorage: S3StorageConfig, clip: ClipJob) {
  const notes: string[] = [];
  const stem = exportFileStem(clip.title);
  const sourceFileName = `${stem}-source.mp4`;
  // The source file to download, and where it starts in the recording.
  let sourceKey: string | null = null;
  let fileStartSec = clip.sourceOffsetSec;
  if (clip.sourceSectionUrl) {
    const folder = sectionCacheFolder(clip.sourceSectionUrl);
    const section = pickCachedSection(await listObjectKeys(storage, folder), clip.sourceOffsetSec, clip.endSec);
    if (section) { sourceKey = section.key; fileStartSec = section.fromSec; }
  } else {
    const keys = sourceChunkKeys(clip.automationSourceKey ?? buildTenantClipObjectKey(clip.workspaceId, clip.id, 'source.mp4'), clip.sourceChunkCount);
    // An uploaded original is removed some time after its clips were last worked on (media-retention.ts).
    if (keys.length === 1 && (await listObjectKeys(storage, keys[0]!)).includes(keys[0]!)) sourceKey = keys[0]!;
  }
  if (!sourceKey) return null;

  const clipSec = Math.round((clip.endSec - clip.startSec) * 1000) / 1000;
  const style = await styleForClip(prisma, clip, null);
  const saved = await currentEdits(prisma, clip);
  // Pauses the style removed come from the plan the last render stored; the joins become straight cuts, as
  // editors add their own transitions.
  const transitionMs = Math.round(TRANSITION_SEC[style.spec?.motion.transition ?? 'CUT'] * 1000);
  const rhythm = style.spec?.motion.zoomRhythm ?? 'OFF';
  const timing = saved.timing;
  const pauses = timing ? timing.sound : style.spec?.motion.removePauses || rhythm !== 'OFF'
    ? await cachedCutJson<TimeRange[]>(storage, clip, 'pauses', `t${transitionMs}`) : null;
  if (style.spec?.motion.removePauses && !pauses) notes.push('Pauses are not cut in this timeline; remove them in your editor.');
  const sourceCues = timing?.speech ?? (clip.automationSourceKey ? await cachedCutJson<TimedSpeechCue[]>(storage, clip, 'captions') : null);
  const cues = saved.captions ?? sourceCues;
  // The same plan as the render and the editor (planEditTimeline), with straight cuts at the joins. A rendered
  // version keeps the cold open it played, so the export repeats exactly that.
  const wantsColdOpen = !timing && (style.spec?.motion.coldOpen ?? false);
  const creator = wantsColdOpen
    ? await prisma.creatorAccount.findUnique({ where: { id: clip.creatorId }, select: { requiredTopicsJson: true } }) : null;
  const plan = timing ? null : planEditTimeline({
    durationSec: clipSec, pauseParts: style.spec?.motion.removePauses ? pauses : null, sound: pauses, cuts: saved.cuts, cues, sourceCues,
    removeFillers: style.spec?.motion.removeFillers ?? false, zoomRhythm: rhythm, transitionSec: 0,
    coldOpen: wantsColdOpen, keywords: creator ? JSON.parse(creator.requiredTopicsJson) as string[] : [],
  });
  const stored = timing ? exportCut(timing.parts, timing.coldOpen ?? null, cues) : null;
  const parts = stored?.segments ?? plan?.segments ?? [{ startSec: 0, endSec: clipSec }];
  const coldOpen = timing ? timing.coldOpen ?? null : plan?.coldOpen ?? null;
  if (coldOpen?.length) notes.push('The cold open (a repeat of the peak line) is the first clip item; its words are in the captions twice, as in the clip.');
  // Without word timings (uploads keep no caption cache), the captions burned into the clip stand in; they are
  // already on the finished timeline.
  const burned = cues?.length ? [] : cuesFromAss(clip.assScript);
  if (!cues?.length && !burned.length) notes.push('No timed captions were found for this clip yet.');
  const frame = frameSizeOf(clip.outputFormat);
  const sequence = { name: clip.title, width: frame.width, height: frame.height, sourceFileName, clipInSec: clip.startSec - fileStartSec, parts };
  const timeline = buildTimelineXml(sequence);
  const fcpxml = buildFcpxml(sequence);
  const finished = stored ? stored.captions : plan?.finishedCues;
  if (transitionMs && parts.length > 1) notes.push('This timeline uses straight cuts. Transition overlaps are excluded.');
  const srt = finished?.length ? buildSrt(finished) : burned.length ? buildSrt(burned) : '';
  const sourceUrl = createPresignedS3Url({
    config: browserStorage, method: 'GET', objectKey: sourceKey, expiresSec: SOURCE_LINK_SEC,
    query: { 'response-content-disposition': `attachment; filename="${sourceFileName}"` },
  });
  return { stem, sourceFileName, sourceUrl, timeline, fcpxml, srt, parts: parts.length, notes };
}
