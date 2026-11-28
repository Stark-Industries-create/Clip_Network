import type { ClipJob, PrismaClient } from '@prisma/client';
import {
  alignTranscriptToSpeechWindows, buildTemplateAss, choosePunchIns, type PunchIn, type TimedSpeechCue,
} from '@clip-network/clip-engine';
import { CreateCreatorRequestSchema, type CaptionStyleId, type EditingStyleSpec } from '@clip-network/shared';
import type { S3StorageConfig } from '../../integrations/storage.js';
import { access } from 'node:fs/promises';
import { join } from 'node:path';
import { cachedCutJson } from './editor-assets.js';
import { styleForClip } from './editing-styles.js';
import {
  captionFrame, clipCaptionAss, cropOf, parseSpeakerFraming, placeClipCaptions, placeStickers, spreadSentences, stickerDirectory,
  type CaptionScene, type PlacedSticker,
} from './render-clip.js';

export interface EditorCaptions {
  /** The ASS file the export burns in, in clip seconds on the uncut clip (1080x1920). */
  ass: string;
  /** False when something the export decides only while rendering could change the captions. */
  exact: boolean;
  /** Plain-English reasons the preview may differ from the export. */
  notes: string[];
  /** Colour emoji stickers the export draws over the captions (clip seconds, 1080x1920 frame). */
  stickers: PlacedSticker[];
  /** The style's template graphics (hook title, lower third, end card) as their own ASS file, drawn above the captions. */
  overlayAss: string | null;
  /** The bar that fills over the clip, drawn on top of everything; null without one. */
  progressBar: { position: 'TOP' | 'BOTTOM'; color: string; durationSec: number } | null;
  /** Zoom punch-ins on the picture (clip seconds), and how far each zooms (1.15 is 115 %). */
  punchIns: PunchIn[];
  zoom: number;
}

/** Everything the caption file depends on, as the render would see it. Pure, so it can be checked in tests. */
export interface EditorCaptionInput {
  clip: Pick<ClipJob, 'layout' | 'automationSourceKey' | 'captionStyle' | 'assScript' | 'transcript' | 'startSec' | 'endSec'>;
  look: EditingStyleSpec | null;
  keywords: readonly string[];
  stickers: boolean;
  /** Timed words of the clip (cached from its last render, or typed by a person); null when there are none. */
  cues: readonly TimedSpeechCue[] | null;
  cropped: boolean;
  facecam: boolean;
  /** The framing script's cached answer, when framing ran for this clip. */
  framing: { shots: { start: number; end: number }[]; faces: number[] } | null;
}

/**
 * The captions `produceClipMedia` burns into this clip: the same scene (style, layout, speaker framing) and
 * the same functions (`clipCaptionAss`, `placeClipCaptions`). Pause removal is not applied: the editor plays
 * the uncut clip, so its captions stay on the uncut timeline.
 */
export function buildEditorCaptionAss(input: EditorCaptionInput): string {
  const { clip, framing } = input;
  const twoSpeaker = clip.layout === 'TWO_SPEAKER_SPLIT';
  const speakerFaces = framing?.faces ?? [];
  const { split, letterboxed } = captionFrame(clip, { cropped: input.cropped, facecam: input.facecam, speakerFaces: speakerFaces.length });
  const scene: CaptionScene = {
    look: input.look, captionStyle: clip.captionStyle as CaptionStyleId, keywords: input.keywords, stickers: input.stickers,
    split, letterboxed,
    // The split shows both faces all the time, so it never cuts to one of them.
    speakerShots: framing && !(twoSpeaker && speakerFaces.length === 2) ? framing.shots : [],
  };
  if (input.cues) return clipCaptionAss(input.cues, scene);
  const durationSec = Math.round((clip.endSec - clip.startSec) * 1000) / 1000;
  return input.look
    ? clipCaptionAss(alignTranscriptToSpeechWindows(clip.transcript, [{ startSec: 0, endSec: durationSec }]), scene)
    : placeClipCaptions(clip.assScript, scene);
}

/** Gathers the clip's style, creator settings, cached word timings and framing, then builds its captions file. */
export async function editorCaptions(prisma: PrismaClient, storage: S3StorageConfig | null, clip: ClipJob): Promise<EditorCaptions> {
  const notes: string[] = [];
  let exact = true;
  const creator = await prisma.creatorAccount.findUnique({
    where: { id: clip.creatorId, workspaceId: clip.workspaceId },
    select: { facecamCropJson: true, requiredTopicsJson: true, editingStyleId: true, displayName: true },
  });
  const look = (await styleForClip(prisma, clip, creator?.editingStyleId)).spec;
  const keywords = creator ? JSON.parse(creator.requiredTopicsJson) as string[] : [];
  const cropBox = cropOf(clip);
  const configuredCrop = creator?.facecamCropJson
    ? CreateCreatorRequestSchema.shape.facecamCrop.parse(JSON.parse(creator.facecamCropJson)) : undefined;
  const wide = clip.framingMode === 'WIDE';
  const facecamLayout = clip.layout === 'SPLIT_FACECAM_BOTTOM' || clip.layout === 'PIP_FACECAM';
  const inferFacecam = facecamLayout && !wide && (!clip.automationSourceKey || clip.contentType === 'GAMEPLAY');
  const facecam = !cropBox && (configuredCrop !== undefined || inferFacecam);
  if (!cropBox && !configuredCrop && inferFacecam) {
    exact = false;
    notes.push('The facecam is found while exporting, so the caption position may differ.');
  }

  // Typed captions of the current version win over the words heard in the audio, as in the render.
  const version = await prisma.clipVersion.findFirst({
    where: { clipId: clip.id, version: clip.currentVersion }, select: { captionsJson: true },
  });
  let cues: TimedSpeechCue[] | null = version?.captionsJson ? JSON.parse(version.captionsJson) as TimedSpeechCue[] : null;
  let framing: EditorCaptionInput['framing'] = null;
  const twoSpeaker = clip.layout === 'TWO_SPEAKER_SPLIT';
  const framingRuns = Boolean(clip.automationSourceKey || twoSpeaker) && !wide && !cropBox && clip.contentType !== 'GAMEPLAY' && !facecam;
  if (storage) {
    if (!cues && clip.automationSourceKey) cues = await cachedCutJson<TimedSpeechCue[]>(storage, clip, 'captions');
    if (framingRuns) {
      const cached = await cachedCutJson<{ stdout: string }>(storage, clip, 'framing');
      if (cached) framing = parseSpeakerFraming(cached.stdout);
    }
  }
  if (!cues && clip.automationSourceKey) {
    exact = false;
    notes.push('Word timings are made when the clip is exported, so these captions are spread over the clip.');
  }
  if (framingRuns && !framing) {
    exact = false;
    notes.push('Speaker framing is worked out when the clip is exported, so the caption position may differ.');
  }
  const emojiDir = look?.captions.enabled && look.captions.emoji ? await stickerDirectory() : null;
  const stickers = emojiDir !== null;
  if (look?.motion.removePauses) notes.push('Pauses are removed in the export; the preview plays the clip without cuts.');
  const ass = buildEditorCaptionAss({ clip, look, keywords, stickers, cues, cropped: cropBox !== null, facecam, framing });
  // Stickers, zooms, template graphics and the progress bar come from the same sentences and functions as the
  // render (on the uncut clip); a missing sticker image is left out there too.
  const durationSec = Math.round((clip.endSec - clip.startSec) * 1000) / 1000;
  const sentences = cues ?? spreadSentences(clip.transcript, durationSec);
  const placed = emojiDir && look ? await Promise.all(
    placeStickers(sentences, durationSec, look.captions.position)
      .map(async (sticker) => (await access(join(emojiDir, `${sticker.code}.png`)).then(() => true, () => false) ? sticker : null)),
  ) : [];
  return {
    ass, exact, notes,
    stickers: placed.filter((sticker): sticker is PlacedSticker => sticker !== null),
    overlayAss: look ? buildTemplateAss(look.templates, { title: clip.title, creatorName: creator?.displayName ?? '', durationSec }) : null,
    progressBar: look?.templates?.progressBar
      ? { position: look.templates.progressBar, color: look.captions.highlightColor, durationSec } : null,
    punchIns: look ? choosePunchIns(sentences, durationSec, look.motion, keywords) : [],
    zoom: look ? look.motion.punchInZoomPct / 100 : 1,
  };
}
