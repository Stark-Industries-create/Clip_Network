import type { ClipJob, PrismaClient } from '@prisma/client';
import {
  alignTranscriptToSpeechWindows, buildTemplateAss, canvasPlacement, chooseWordCards, soloShots, choosePunchIns, colorFilter, coordinateEmphasis, planEditTimeline, statCardsFor, TRANSITION_SEC,
  planZoomRhythm, type PunchIn, type TimedSpeechCue, type ZoomShot,
  type FrameSize, type TimeRange, VERTICAL_FRAME,
} from '@clip-network/clip-engine';
import { CreateCreatorRequestSchema, frameSizeOf, shotsForFrame, type CaptionStyleId, type EditingStyleSpec, type OutputFormat, type TextBox } from '@clip-network/shared';
import type { S3StorageConfig } from '../../integrations/storage.js';
import { access } from 'node:fs/promises';
import { join } from 'node:path';
import { readVersionSpec } from './version-spec.js';
import { cachedCutJson } from './editor-assets.js';
import { readTranscript } from './source-automation.js';
import { styleForClip } from './editing-styles.js';
import {
  captionFrame, clipCaptionAss, cropOf, framedByPicture, manualShot, parseSpeakerFraming, placeClipCaptions, placeStickers, reframeFillsFrame, reframeWideScale, shotsOnTimeline, soloFraming, spreadSentences, stickersForScene, zoomsForScene, stickerDirectory, textsOnTimeline, wideFocusX, wideRetryCrops,
  dressCaptions, sceneCanvas, type CaptionScene, type PlacedSticker, type WebcamBox,
} from './render-clip.js';

/**
 * How the export places the recording in the frame, so the playing preview shows the same picture:
 * - `whole`: the recording as it is (16:9)
 * - `fill`: one steady window the frame's shape, centred on `centerX` (0-1 of the width)
 * - `box`: the area a person boxed (0-1 of the recording), filling the frame
 * - `split`: two faces stacked, left on top
 * - `facecam`: the scene with the facecam below it, or above it with `pip` (pixels of the recording fitted to 1920x1080)
 * - `wide`: the whole recording over a blurred copy of itself, with speaker close-ups cut in
 */
export type PreviewScene =
  | { kind: 'whole' }
  | { kind: 'fill'; centerX: number }
  | { kind: 'box'; x: number; y: number; width: number; height: number }
  | { kind: 'split'; faces: [number, number] }
  | { kind: 'facecam'; pip: boolean; x: number; y: number; width: number; height: number }
  | { kind: 'wide'; scale: number; focusX: number };

/** The preview's scene from the render's own decisions (`captionFrame` and what fills the frame). Pure, for tests. */
export function previewScene(input: {
  landscape: boolean; cropBox: { x: number; y: number; width: number; height: number } | null;
  facecam: { x: number; y: number; width: number; height: number } | null; pip: boolean;
  split: boolean; faces: readonly number[]; letterboxed: boolean; fills: boolean;
  wideScale: number; people: readonly [number, number] | null | undefined; steady: boolean;
}): PreviewScene {
  if (input.landscape) return { kind: 'whole' };
  if (input.cropBox) return { kind: 'box', x: input.cropBox.x, y: input.cropBox.y, width: input.cropBox.width, height: input.cropBox.height };
  if (input.facecam) return { kind: 'facecam', pip: input.pip, x: input.facecam.x, y: input.facecam.y, width: input.facecam.width, height: input.facecam.height };
  if (input.split) return { kind: 'split', faces: [...input.faces].sort((a, b) => a - b).slice(0, 2) as [number, number] };
  if (input.fills || !input.letterboxed) {
    return { kind: 'fill', centerX: input.steady && input.people ? (input.people[0] + input.people[1]) / 2 : 0.5 };
  }
  return { kind: 'wide', scale: input.wideScale, focusX: wideFocusX(input.wideScale, input.people) };
}

export interface EditorCaptions {
  /** The ASS file the export burns in, in clip seconds on the uncut clip, on the clip's frame. */
  ass: string;
  /** Size of the exported picture (1080x1920 for 9:16), which the preview takes its shape from. */
  frame: FrameSize;
  /** How much larger the export shows the wide picture between close-ups (1: whole picture fit to the width). */
  wideScale: number;
  /**
   * Set when the export shows the whole recording between blurred bands (a wide picture): how much larger it is
   * shown and where its sides are cut, so the preview draws the same picture and fills the bands, not black.
   */
  wideScene: { scale: number; focusX: number } | null;
  /** Where the recording sits in the frame, for the playing preview. */
  scene: PreviewScene;
  format: OutputFormat;
  /** False when something the export decides only while rendering could change the captions. */
  exact: boolean;
  /** Plain-English reasons the preview may differ from the export. */
  notes: string[];
  /** Colour emoji stickers the export draws over the captions (clip seconds, pixels of the clip's frame). */
  stickers: PlacedSticker[];
  /** The style's template graphics (hook title, lower third, end card) as their own ASS file, drawn above the captions. */
  overlayAss: string | null;
  /** The bar that fills over the clip, drawn on top of everything; null without one. */
  progressBar: { position: 'TOP' | 'BOTTOM'; color: string; durationSec: number } | null;
  /** Zoom punch-ins on the picture (clip seconds), and how far each zooms (1.15 is 115 %). */
  punchIns: PunchIn[];
  zoom: number;
  /** With a zoom rhythm: the framing shot by shot (finished-clip seconds), which replaces `punchIns`; empty otherwise. */
  zoomShots: ZoomShot[];
  /**
   * With pause removal: the parts of the clip the export keeps (clip seconds) and the transition overlapping each
   * join; null when nothing is removed or not known yet. Every time above is then on the finished timeline.
   */
  keptParts: TimeRange[] | null;
  blendSec: number;
  /**
   * The cold open: parts of the clip (inside `keptParts`) the export plays first, and where the kept parts then
   * start on the finished timeline; null without one.
   */
  coldOpen: { parts: TimeRange[]; bodyOffsetSec: number } | null;
  /** The style's colour, for the preview's colour layer; null when the export does not change colour. */
  colour: { vignetteAngle: number | null; autoExposure: boolean } | null;
  /** The style's canvas: how much smaller the player draws the picture, and where (the canvas itself is in `ass`). */
  canvas: { scale: number; x: number; y: number } | null;
}

/** Everything the caption file depends on, as the render would see it. Pure, so it can be checked in tests. */
export interface EditorCaptionInput {
  clip: Pick<ClipJob, 'layout' | 'automationSourceKey' | 'captionStyle' | 'assScript' | 'transcript' | 'startSec' | 'endSec'> & Partial<Pick<ClipJob, 'contentType'>>;
  look: EditingStyleSpec | null;
  keywords: readonly string[];
  stickers: boolean;
  /** Timed words of the clip (cached from its last render, or typed by a person); null when there are none. */
  cues: readonly TimedSpeechCue[] | null;
  cropped: boolean;
  facecam: boolean;
  /** The framing script's cached answer, when framing ran for this clip (on the same timeline as `cues`). */
  framing: { shots: { start: number; end: number; center: number; with?: number }[]; faces: number[]; extent?: readonly [number, number] | null; webcam?: WebcamBox; people?: boolean } | null;
  /** Length of the finished clip when pauses are removed (the timeline `cues` are on); the cut's length otherwise. */
  finishedSec?: number;
  /** Size of the finished picture; 1080x1920 when absent. */
  frame?: FrameSize;
}

/**
 * The captions `produceClipMedia` burns into this clip: the same scene (style, layout, speaker framing) and
 * the same functions (`clipCaptionAss`, `placeClipCaptions`). With pauses removed, the cues and shots given are
 * already on the finished timeline, as in the render.
 */
/** Where the captions sit and how large the wide picture is, as the render decides it (render-clip.ts). */
export function editorCaptionScene(input: EditorCaptionInput): CaptionScene {
  const { clip, framing } = input;
  const twoSpeaker = clip.layout === 'TWO_SPEAKER_SPLIT';
  const speakerFaces = framing?.faces ?? [];
  const { split, facecamSplit, letterboxed } = captionFrame(clip, { cropped: input.cropped, facecam: input.facecam, speakerFaces: speakerFaces.length }, input.frame);
  return {
    look: input.look, captionStyle: clip.captionStyle as CaptionStyleId, keywords: input.keywords, stickers: input.stickers,
    split, facecamSplit, letterboxed, frame: input.frame,
    canvas: sceneCanvas(input.look, { split, facecam: Boolean(input.facecam) }, input.frame),
    // The split shows both faces all the time, so it never cuts to one of them.
    speakerShots: framing && !(twoSpeaker && speakerFaces.length === 2) ? framing.shots : [],
    wideScale: reframeWideScale({
      rhythm: input.look?.motion.zoomRhythm, contentType: clip.contentType ?? 'CONVERSATION', frame: input.frame ?? VERTICAL_FRAME, letterboxed,
      pip: clip.layout === 'PIP_FACECAM' && Boolean(input.facecam), people: framing?.extent,
    }),
  };
}

export function buildEditorCaptionAss(input: EditorCaptionInput): string {
  const { clip } = input;
  const scene = editorCaptionScene(input);
  if (input.cues) return clipCaptionAss(input.cues, scene);
  const durationSec = input.finishedSec ?? Math.round((clip.endSec - clip.startSec) * 1000) / 1000;
  return input.look
    ? clipCaptionAss(alignTranscriptToSpeechWindows(clip.transcript, [{ startSec: 0, endSec: durationSec }]), scene)
    : placeClipCaptions(clip.assScript, scene);
}

/** Gathers the clip's style, creator settings, cached word timings and framing, then builds its captions file. */
/** Unsaved edits from the editor: parts cut out and edited captions (clip seconds). Absent fields keep the current version's. */
export interface EditorDraft {
  /** A new start and end in the recording; the current version's cuts and captions then no longer apply. */
  trim?: { startSec: number; endSec: number };
  cuts?: TimeRange[];
  captions?: TimedSpeechCue[] | null;
  /** A look being tried in the editor (spec null: the plain caption preset). */
  style?: { id: string | null; spec: EditingStyleSpec | null };
  /** Manual framing (null: speakers followed automatically). */
  reframe?: { points: { t: number; centerX: number }[] } | null;
  texts?: TextBox[];
  layout?: string;
  /** A shape being tried (absent: the current version's). */
  format?: OutputFormat;
}

/** The current version's cuts and typed captions: what an export of the clip as it is now starts from. */
export async function currentEdits(prisma: PrismaClient, clip: Pick<ClipJob, 'id' | 'currentVersion'> & Partial<Pick<ClipJob, 'outputFormat'>>) {
  const version = await prisma.clipVersion.findFirst({
    where: { clipId: clip.id, version: clip.currentVersion }, select: { captionsJson: true, editSpecJson: true },
  });
  const spec = version ? readVersionSpec(version) : null;
  return {
    timing: spec?.timing,
    format: spec?.format ?? (clip.outputFormat ?? 'VERTICAL_9_16') as OutputFormat,
    reframe: spec?.reframe ?? null,
    texts: spec?.texts ?? [],
    cuts: spec?.cuts ?? [],
    captions: version?.captionsJson ? JSON.parse(version.captionsJson) as TimedSpeechCue[] : null,
  };
}

export async function editorCaptions(prisma: PrismaClient, storage: S3StorageConfig | null, original: ClipJob, draft: EditorDraft = {}): Promise<EditorCaptions> {
  const notes: string[] = [];
  let exact = true;
  // A new length is a new cut of the recording, as a version with a new trim renders it.
  const retrimmed = draft.trim !== undefined && (draft.trim.startSec !== original.startSec || draft.trim.endSec !== original.endSec);
  let clip: ClipJob = {
    ...original,
    ...(retrimmed ? { startSec: draft.trim!.startSec, endSec: draft.trim!.endSec, durationSec: Math.round((draft.trim!.endSec - draft.trim!.startSec) * 1000) / 1000 } : {}),
    ...(draft.layout ? { layout: draft.layout } : {}),
  };
  const creator = await prisma.creatorAccount.findUnique({
    where: { id: clip.creatorId, workspaceId: clip.workspaceId },
    select: { facecamCropJson: true, requiredTopicsJson: true, editingStyleId: true, displayName: true },
  });
  const look = draft.style !== undefined ? draft.style.spec : (await styleForClip(prisma, clip, creator?.editingStyleId)).spec;
  const keywords = creator ? JSON.parse(creator.requiredTopicsJson) as string[] : [];
  const cropBox = cropOf(clip);
  const configuredCrop = creator?.facecamCropJson
    ? CreateCreatorRequestSchema.shape.facecamCrop.parse(JSON.parse(creator.facecamCropJson)) : undefined;
  const wide = clip.framingMode === 'WIDE';
  const facecamLayout = clip.layout === 'SPLIT_FACECAM_BOTTOM' || clip.layout === 'PIP_FACECAM';
  const inferFacecam = facecamLayout && !wide && !clip.automationSourceKey;
  // As in the render: the creator's saved facecam box only applies to their automatic gameplay clips.
  const useConfigured = configuredCrop !== undefined && (!clip.automationSourceKey || clip.contentType === 'GAMEPLAY');
  let facecam = !cropBox && (useConfigured || inferFacecam);
  let facecamBox = useConfigured ? configuredCrop : undefined;
  if (!cropBox && !useConfigured && inferFacecam) {
    exact = false;
    notes.push('The facecam is found while exporting, so the caption position may differ.');
  }

  // Typed captions of the current version win over the words heard in the audio, as in the render.
  // Typed captions and cuts of the current version belong to its own cut; a new length starts without them.
  const saved = await currentEdits(prisma, clip);
  // The shape stays with a new length; nothing else timed on the old cut does.
  const current = retrimmed ? { cuts: [], captions: null, reframe: null, texts: [], format: saved.format } : saved;
  const format = draft.format ?? current.format;
  const frame = frameSizeOf(format);
  const reframe = draft.reframe !== undefined ? draft.reframe : current.reframe;
  const texts = draft.texts ?? current.texts;
  const typedCuts = draft.cuts ?? current.cuts;
  let cues: TimedSpeechCue[] | null = draft.captions !== undefined ? draft.captions : current.captions;
  const timing = retrimmed ? undefined : saved.timing;
  let sourceCues = timing?.speech ?? null;
  let framing: EditorCaptionInput['framing'] = null;
  const twoSpeaker = clip.layout === 'TWO_SPEAKER_SPLIT';
  // Manual framing replaces speaker framing, as in the render.
  const manual = reframe?.points.length && !cropBox && !facecam ? manualShot(reframe.points, Math.round((clip.endSec - clip.startSec) * 1000) / 1000) : null;
  const framingRuns = !manual && Boolean(clip.automationSourceKey || twoSpeaker) && !wide && !cropBox && (!facecam || Boolean(clip.automationSourceKey));
  const looksAgain = wide && Boolean(clip.automationSourceKey) && !cropBox && !manual;
  let people: readonly [number, number] | null | undefined;
  if (!sourceCues && storage && clip.automationSourceKey) {
    sourceCues = await cachedCutJson<TimedSpeechCue[]>(storage, clip, 'captions');
  }
  cues ??= sourceCues;
  if (storage) {
    // A new length not exported yet: the recording's own lines stand in, without word timings.
    if (!cues && retrimmed) {
      const lines = await sourceLines(prisma, storage, clip, clip.startSec, clip.endSec);
      if (lines.length) {
        cues = lines.map((line) => ({ startSec: line.startSec - clip.startSec, endSec: line.endSec - clip.startSec, text: line.text }));
        exact = false;
        notes.push('Captions for the new length come from the transcript of the recording until it is exported, which times them word by word.');
      }
    }
    if (framingRuns) {
      const cached = await cachedCutJson<{ stdout: string }>(storage, clip, 'framing', '', soloFraming(look));
      if (cached) framing = parseSpeakerFraming(cached.stdout);
      // A new length has no framing of its own until it is exported: the framing of the clip as it is now, moved to
      // the new start, stands in, so the picture does not jump while a handle is dragged.
      else if (retrimmed) {
        const before = await cachedCutJson<{ stdout: string }>(storage, original, 'framing', '', soloFraming(look));
        if (before) {
          const known = parseSpeakerFraming(before.stdout);
          const shift = original.startSec - clip.startSec;
          framing = {
            ...known,
            shots: known.shots.map((shot) => ({ ...shot, start: Math.max(0, shot.start + shift), end: Math.min(clip.endSec - clip.startSec, shot.end + shift) }))
              .filter((shot) => shot.end > shot.start),
          };
          exact = false;
          notes.push('Speaker framing for the new length is worked out again when the clip is exported.');
        }
      }
    }
    // A wide retry looks for the people too, only to centre its steady crop.
    if (looksAgain) {
      const cached = await cachedCutJson<{ stdout: string }>(storage, clip, 'framing', '', soloFraming(look));
      if (cached) {
        const seen = parseSpeakerFraming(cached.stdout);
        people = seen.extent;
        clip = { ...clip, contentType: framedByPicture(clip, seen).contentType };
        // Gameplay keeps its wide picture, enlarged as far as the people in it allow.
        if (clip.contentType === 'GAMEPLAY') framing = { shots: [], faces: [], ...(seen.extent !== undefined ? { extent: seen.extent } : {}) };
      }
    }
  }
  // As in the render: what the picture shows decides, and the creator's own facecam box is more exact than one found.
  if (clip.automationSourceKey && !twoSpeaker && !cropBox && !manual) {
    const seen = framedByPicture(clip, framing);
    clip = { ...clip, contentType: seen.contentType };
    facecamBox = clip.contentType === 'GAMEPLAY' ? configuredCrop ?? seen.webcam : undefined;
    facecam = facecamBox !== undefined;
    if (framing && clip.contentType === 'GAMEPLAY') framing = { ...framing, shots: [], faces: [] };
    if (facecam) framing = null;
  }
  const framingKnown = !framingRuns || framing !== null || facecam;
  const steady = !cropBox && wideRetryCrops(clip, { framedOtherwise: Boolean(facecam || manual || twoSpeaker), frame });
  if (!cues && clip.automationSourceKey) {
    exact = false;
    notes.push('Word timings are made when the clip is exported, so these captions are spread over the clip.');
  }
  if (framing) framing = { ...framing, shots: shotsForFrame(framing.shots, frame) };
  if (manual) framing = { shots: [manual], faces: [] };
  if (!framingKnown) {
    exact = false;
    notes.push('Speaker framing is worked out when the clip is exported, so the caption position may differ.');
  }
  const emojiDir = look?.captions.enabled && look.captions.emoji ? await stickerDirectory() : null;
  const stickers = emojiDir !== null;
  // The export's pause plan, cached by its last render: the preview skips the same parts.
  const transitionSec = TRANSITION_SEC[look?.motion.transition ?? 'CUT'];
  let keptParts = timing?.transitionSec === transitionSec ? timing.sound : null;
  const rhythm = look?.motion.zoomRhythm ?? 'OFF';
  // The pause plan is also the sound map the trim to the first and last word reads (as in the render).
  if (!keptParts && (look?.motion.removePauses || rhythm !== 'OFF') && storage) {
    keptParts = await cachedCutJson<TimeRange[]>(storage, clip, 'pauses', `t${Math.round(transitionSec * 1000)}`);
  }
  if ((look?.motion.removePauses || rhythm !== 'OFF') && !keptParts) {
    exact = false;
    if (!look?.motion.removePauses) notes.push('The opening and ending may change when the audio is checked at export.');
  }
  if (look?.motion.removePauses) {
    notes.push(keptParts
      ? 'Pauses the export removes are skipped while playing; the joins between parts show in paused frames.'
      : 'Pauses are found while exporting, so the preview still plays them; paused frames show the export.');
  }
  const colour = look ? previewColour(look) : null;
  if (colour) {
    notes.push(colour.autoExposure
      ? 'Colour is close while playing (the automatic exposure is left out); paused frames are exact.'
      : 'Colour is close while playing; paused frames are exact.');
  }
  // The same plan as the render (planEditTimeline): pauses, the editor's cuts, filler words and the trim to the
  // first and last word, from the same words. A cut at either end still counts.
  const clipSec = Math.round((clip.endSec - clip.startSec) * 1000) / 1000;
  const timeline = planEditTimeline({
    durationSec: clipSec,
    pauseParts: look?.motion.removePauses ? keptParts : null,
    sound: keptParts,
    cuts: typedCuts,
    cues, sourceCues,
    removeFillers: look?.motion.removeFillers ?? false,
    zoomRhythm: rhythm,
    transitionSec,
    // As in the render: only when the look asks for it (off by default).
    coldOpen: look?.motion.coldOpen ?? false,
    keywords,
  }) ?? planEditTimeline({ durationSec: clipSec, cues, transitionSec })!;
  const parts = timeline.cut ? timeline.parts : null;
  const { blendSec, durationSec, bodyOffsetSec } = timeline;
  const timedCues = timeline.finishedCues;
  if (timeline.coldOpen) notes.push('Playing from the start shows the cold open first: a repeat of the peak line, then the clip in order.');
  // Framing that is not known yet either follows a speaker or fills the frame; the whole picture is never shown.
  const fills = (framingRuns && !twoSpeaker && clip.contentType !== 'GAMEPLAY' && !framing?.shots.length) || steady || reframeFillsFrame({
    rhythm, contentType: clip.contentType, frame,
    framedOtherwise: Boolean(cropBox || facecam || manual || twoSpeaker || (framing && framing.shots.length)),
  });
  // As in the render: people stacked in a canvas card keep the wide picture.
  const canvasShots = sceneCanvas(look, { split: false, facecam: Boolean(facecam) }, frame);
  if (framing && canvasShots) framing = { ...framing, shots: soloShots(framing.shots) };
  const timedFraming = framing && parts ? { ...framing, shots: shotsOnTimeline(framing.shots, timeline) } : framing;
  const captionInput: EditorCaptionInput = {
    clip, look, keywords, stickers, cues: timedCues,
    // As in the render: an automatic talk clip with nobody to follow fills the frame from the centre, and a wide
    // retry of one keeps a steady crop on the people (wideRetryCrops).
    cropped: cropBox !== null || fills, facecam, framing: timedFraming, finishedSec: durationSec, frame,
  };
  const ass = buildEditorCaptionAss(captionInput);
  const captionScene = editorCaptionScene(captionInput);
  // Stickers, zooms, template graphics and the progress bar come from the same sentences and functions as the
  // render; a missing sticker image is left out there too.
  const sentences = timedCues ?? spreadSentences(clip.transcript, durationSec);
  // One emphasis at a time, as in the render; cutaways are found while exporting, so only zooms and stickers here.
  const plannedShots = look ? planZoomRhythm(sentences, durationSec, { rhythm, punchZoom: look.motion.punchInZoomPct / 100, keywords }) : [];
  const cutaways = timing && timing.transitionSec === transitionSec &&
    JSON.stringify(timing.parts) === JSON.stringify(timeline.parts) && !draft.style && draft.captions === undefined
    ? timing.cutaways : [];
  if (look?.motion.broll) {
    exact = false;
    notes.push('Playback shows the recording. Pause to check cutaways.');
  }
  const { zoomShots: allShots, punchIns: allPunches, stickers: shown } = coordinateEmphasis({
    zoomShots: plannedShots,
    punchIns: look && !plannedShots.length ? choosePunchIns(sentences, durationSec, look.motion, keywords) : [],
    stickers: emojiDir && look ? placeStickers(sentences, durationSec, look.captions.position, frame) : [],
  }, cutaways);
  // As in the render: no zoom over the wide picture, which would push it under the captions below it.
  const { zoomShots, punchIns } = zoomsForScene({ zoomShots: allShots, punchIns: allPunches }, captionScene);
  const placed = emojiDir && look ? await Promise.all(
    shown
      .map(async (sticker) => (await access(join(emojiDir, `${sticker.code}.png`)).then(() => true, () => false) ? sticker : null)),
  ) : [];
  // The same numbers and full-screen phrases as the render, clear of cutaways and stickers.
  const statCards = statCardsFor(look?.templates, timedCues, durationSec, [
    ...cutaways, ...shown.map((s) => ({ startSec: s.atSec, endSec: s.atSec + s.durationSec })),
  ]);
  const cardsLook = look?.templates?.wordCards;
  const wordCards = cardsLook && timedCues ? chooseWordCards(timedCues, durationSec, {
    ...cardsLook, keywords, peak: timeline.beats.find((beat) => beat.kind === 'PEAK') ?? null,
    avoid: [...cutaways, ...[...shown, ...statCards].map((s) => ({ startSec: s.atSec, endSec: s.atSec + s.durationSec })),
      ...texts.map(({ startSec, endSec }) => ({ startSec, endSec })),
      ...(look.templates?.hookTitle || look.templates?.studio || look.templates?.sequence ? [{ startSec: 0, endSec: 4 }] : [])],
  }) : [];
  return {
    ass: dressCaptions(ass, look, { wordCards, canvas: captionScene.canvas ?? false, title: clip.title, keywords }),
    // The picture stands in a card on a canvas: how the player makes it smaller and where it puts it.
    canvas: captionScene.canvas ? canvasPlacement() : null,
    exact, notes, frame, format,
    // As in the render: no sticker over the wide picture, where the captions take the band below it.
    stickers: stickersForScene(placed.filter((sticker): sticker is PlacedSticker => sticker !== null), captionScene),
    wideScale: captionScene.wideScale ?? 1,
    // Picture-in-picture with a facecam draws its own scene; every other letterboxed frame is the wide picture.
    wideScene: captionScene.letterboxed && !(clip.layout === 'PIP_FACECAM' && facecam)
      ? { scale: captionScene.wideScale ?? 1, focusX: wideFocusX(captionScene.wideScale ?? 1, framing?.extent) } : null,
    scene: previewScene({
      landscape: frame.width > frame.height, cropBox,
      facecam: !cropBox && facecam && facecamBox && facecamLayout ? facecamBox : null, pip: clip.layout === 'PIP_FACECAM',
      split: captionScene.split, faces: framing?.faces ?? [], // A facecam that is only found while exporting is not known yet: the whole picture, never an empty frame.
      letterboxed: captionScene.letterboxed || (facecam && facecamLayout), fills,
      wideScale: captionScene.wideScale ?? 1, people: people ?? framing?.extent, steady,
    }),
    overlayAss: buildTemplateAss(look?.templates, {
      title: clip.title, creatorName: creator?.displayName ?? '', durationSec, highlightColor: look?.captions.highlightColor, texts: textsOnTimeline(texts, parts, blendSec, frame, bodyOffsetSec),
      // As in the render: numbers on cards, clear of cutaways and the stickers shown.
      statCards, wordCards,
      captionPosition: look?.captions.position,
    }, frame),
    progressBar: look?.templates?.progressBar
      ? { position: look.templates.progressBar, color: look.captions.highlightColor, durationSec } : null,
    punchIns,
    zoom: look ? look.motion.punchInZoomPct / 100 : 1,
    zoomShots,
    keptParts: parts,
    blendSec,
    // The preview plays these parts first from the start, then the kept parts; layers are timed after them.
    coldOpen: timeline.coldOpen ? { parts: timeline.coldOpen, bodyOffsetSec } : null,
    colour,
  };
}

/**
 * The style's colour filter split for the preview: the parts that change each pixel on its own (baked into a
 * lookup table by FFmpeg, see `colourLookupPng`), the vignette (drawn by the preview) and automatic exposure
 * (`normalize`, which adapts to each frame and so is left out).
 */
export function splitColourFilter(filter: string | null) {
  const parts = (filter ?? '').split(',').filter(Boolean);
  const vignette = parts.find((part) => part.startsWith('vignette='));
  const angle = vignette ? Number(/angle=([\d.]+)/.exec(vignette)?.[1]) : NaN;
  return {
    pixel: parts.filter((part) => !part.startsWith('vignette=') && !part.startsWith('normalize=')).join(',') || null,
    vignetteAngle: Number.isFinite(angle) && angle > 0 ? angle : null,
    autoExposure: parts.some((part) => part.startsWith('normalize=')),
  };
}

function previewColour(look: EditingStyleSpec) {
  const { pixel, vignetteAngle, autoExposure } = splitColourFilter(colorFilter(look.color));
  return pixel || vignetteAngle || autoExposure ? { vignetteAngle, autoExposure } : null;
}

/**
 * The recording's transcript lines between `fromSec` and `toSec` (recording seconds, clipped to that range),
 * from the transcript the recording was analysed with. Empty when the clip has no such transcript.
 */
export async function sourceLines(prisma: PrismaClient, storage: S3StorageConfig | null, clip: Pick<ClipJob, 'sourceVideoId'>, fromSec: number, toSec: number) {
  if (!storage || !clip.sourceVideoId) return [];
  const row = await prisma.transcript.findUnique({ where: { channelVideoId: clip.sourceVideoId }, select: { objectKey: true } });
  if (!row) return [];
  const transcript = await readTranscript(storage, row.objectKey);
  return (transcript?.cues ?? [])
    .filter((cue) => cue.endSec > fromSec && cue.startSec < toSec && cue.text.trim())
    .map((cue) => ({ startSec: Math.max(fromSec, cue.startSec), endSec: Math.min(toSec, cue.endSec), text: cue.text.trim() }));
}
