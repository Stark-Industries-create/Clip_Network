'use client';

import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import Link from 'next/link';
import { useParams } from 'next/navigation';
import { ArrowLeft, FileText, Loader2, Redo2, RotateCcw, SlidersHorizontal, Undo2, X } from 'lucide-react';
import { BrandLoader } from '@/components/brand/BrandMark';
import { Button } from '@/components/ui/button';
import { useAuth } from '@/components/providers/AuthProvider';
import { apiRequest } from '@/lib/saas-types';
import { CaptionLayer, type ProgressBar, type Sticker } from '@/components/editor/CaptionLayer';
import { ExactFrame } from '@/components/editor/ExactFrame';
import { AtPlayhead, Stage, TextHandles } from '@/components/editor/Stage';
import { StageCanvas, type StageView } from '@/components/editor/StageCanvas';
import { createClock } from '@/lib/play-clock';
import type { PreviewScene } from '@/lib/stage-scene';
import { TranscriptPanel } from '@/components/editor/TranscriptPanel';
import { SourcePanel, type SourceInfo } from '@/components/editor/SourcePanel';
import { ToolRail, type StyleChoice, type StyleOption } from '@/components/editor/ToolRail';
import { CropPanel, TextPanel, withPoint, type Reframe } from '@/components/editor/EditorPanels';
import { Timeline } from '@/components/editor/Timeline';
import { CompareVersions } from '@/components/editor/CompareVersions';
import { PostClipDialog, type PostableClip } from '@/components/clips/PostClipDialog';
import { AWAITING } from '@/components/clips/post-label';
import type { ClipDestinations } from '@/components/clips/ReviewCard';
import { approvalToast } from '@/lib/approval-toast';
import { needsAccountPick } from '@/lib/approve-path';
import { exportBusy, exportLine, followVersion, pendingVersion, stageOf, type ExportState, type VersionProgress } from '@/lib/editor-export';
import { clipTimeAfterColdOpen, layerClock, nextPlayback, snapToPause, type ColdOpen } from '@/lib/timeline';
import { CLIP_EDIT_MIN_SEC, frameSizeOf, shotsForFrame, type OutputFormat } from '@clip-network/shared/client';
import type { TextBox } from '@clip-network/shared';

/** Framing points moved onto a new start (`deltaSec` later when the clip starts earlier), kept inside the new length. */
function shiftPoints(reframe: { points: { t: number; centerX: number }[] }, deltaSec: number, durationSec: number): Reframe {
  const points = reframe.points.map((p) => ({ ...p, t: Math.round((p.t + deltaSec) * 100) / 100 })).filter((p) => p.t >= 0 && p.t <= durationSec);
  return points.length ? { points } : null;
}
import {
  addCut, cutRangeFor, exportCaptions, flatWords, keptSeconds, linesAsCaptions, removeCut, shiftCuts, withWordsHidden, withWordText,
  type EditCue, type TimeRange, type TranscriptEdits,
} from '@/lib/transcript-edits';
import { friendlyError } from '@/lib/humanize';

type Cue = EditCue;
interface Shot { start: number; end: number; center: number; path?: [number, number][]; /** A second person: the two are stacked. */ with?: number }
interface Media {
  startSec: number; durationSec: number; proxyUrl: string; spriteUrl: string;
  spriteCount: number; thumbWidth: number; peaks: number[]; peakStepSec: number;
}
interface EditorData {
  clip: { id: string; title: string; startSec: number; endSec: number; durationSec: number; currentVersion: number; layout: string; transcript: string };
  spec: {
    baseVersion: number; title?: string; layout?: string; style?: { id: string | null }; trim?: TimeRange; cuts?: TimeRange[]; captions?: Cue[];
    look?: StyleChoice; reframe?: Reframe; texts?: TextBox[]; splits?: number[]; format?: OutputFormat;
  };
  draft: { baseVersion: number; updatedAt: string; stale: boolean } | null;
  currentCuts: TimeRange[];
  currentStyle: StyleChoice;
  currentReframe: Reframe;
  currentTexts: TextBox[];
  /** The current version's shape (absent on an older API: 9:16). */
  currentFormat?: OutputFormat;
  captions: Cue[] | null;
  shots: Shot[];
  media: Media | null;
  /** True while the recording's proxy is still being made: the editor asks again until it is ready. */
  mediaPending?: boolean;
}
/** The captions file the export burns in (clip seconds), and whether anything could still change it. */
interface EditorCaptions {
  ass: string; exact: boolean; notes: string[]; stickers: Sticker[];
  overlayAss: string | null; progressBar: ProgressBar | null; punchIns: { startSec: number; endSec: number }[]; zoom: number;
  /** With a zoom rhythm, the framing shot by shot (replaces punchIns); absent from older answers. */
  zoomShots?: { startSec: number; endSec: number; zoom: number; focusY?: number }[];
  keptParts: { startSec: number; endSec: number }[] | null; blendSec: number;
  /** The export opens with a repeat of the peak line: these parts first, then the clip (absent from an older API). */
  coldOpen?: ColdOpen | null;
  colour: { vignetteAngle: number | null; autoExposure: boolean } | null;
  /** The picture stands in a card on a canvas (the canvas itself is part of `ass`); absent from an older API. */
  canvas?: { scale: number; x: number; y: number } | null;
  /** The export's frame in pixels (absent from an older API: 9:16). */
  frame?: { width: number; height: number };
  /** The wide picture between blurred bands, as the export draws it (absent from an older API, null otherwise). */
  wideScene?: { scale: number; focusX: number } | null;
  /** Where the recording sits in the frame (absent from an older API). */
  scene?: PreviewScene;
}

/** The close-up centre (0-1 of the source width) at clip time `t`, or null for the wide shot. Same as the render. */
function shotCenter(shots: readonly Shot[], t: number) {
  const shot = shots.find((s) => t >= s.start && t < s.end);
  if (!shot || shot.with !== undefined) return null;
  const path = shot.path ?? [];
  if (path.length < 2) return shot.center;
  if (t <= path[0]![0]) return path[0]![1];
  for (let i = 1; i < path.length; i++) {
    const [t1, c1] = path[i]!;
    const [t0, c0] = path[i - 1]!;
    if (t <= t1) return c0 + (c1 - c0) * Math.min(1, Math.max(0, (t - t0) / Math.max(0.01, t1 - t0)));
  }
  return path.at(-1)![1];
}

/** The two people stacked at clip time `t` (left one on top), or null. Same as the render. */
function shotPair(shots: readonly Shot[], t: number): [number, number] | null {
  const shot = shots.find((s) => t >= s.start && t < s.end);
  return shot?.with === undefined ? null : [shot.center, shot.with];
}

/** Everything the editor changes: the transcript edits and the look being tried. */
/** `splits` divide the timeline into parts to select; they change nothing in the export on their own. */
type Edits = TranscriptEdits & { style: StyleChoice; reframe: Reframe; texts: TextBox[]; layout: string; splits: number[]; format: OutputFormat };

/** Manual framing as one close-up over the clip, the window following the points (the render's `manualShot`). */
function manualShot(points: readonly { t: number; centerX: number }[], durationSec: number): Shot {
  const sorted = [...points].sort((a, b) => a.t - b.t);
  return { start: 0, end: durationSec, center: sorted[0]!.centerX, ...(sorted.length >= 2 ? { path: sorted.map((p) => [p.t, p.centerX] as [number, number]) } : {}) };
}
interface History { past: Edits[]; present: Edits; future: Edits[] }
/** The clip as the server has it once a new version is done: what "Approve & post" needs to know. */
interface Finished {
  version: number;
  clip: (PostableClip & { compliancePassed: boolean; qualityIssue: string | null }) | null;
  /** Nothing would be posted on approval, so accounts are picked first. */
  pickAccounts: boolean;
}
/** Remembers in this tab which version came from this page, so the draft is only dropped for that one. */
const exportKey = (clipId: string) => `clipnetwork.export.${clipId}`;
function madeHere(clipId: string, version: number) {
  try { return window.sessionStorage.getItem(exportKey(clipId)) === String(version); } catch { return false; }
}

/**
 * Full-screen clip editor: the clip's transcript, editable as text (cut words, fix or hide words; M9.2), a
 * preview in the export's shape (9:16, 4:5, 1:1 or 16:9) drawn like the export (M9.3) and a timeline. Edits autosave as a draft; "Export clip" makes them a new
 * version through the renderer.
 */
/**
 * Where a zoom-rhythm shot is anchored, as a share of the frame's height: the render frames the picture around
 * 42 % of its height (where faces sit), clamped to the edges (`zoomShotsFilter`), which a CSS scale matches here.
 */
function rhythmOriginY(zoom: number, focusY = 0.42) {
  if (zoom <= 1) return 0.5;
  return Math.min(1, Math.max(0, (focusY - 1 / (2 * zoom)) / (1 - 1 / zoom)));
}

export default function ClipEditorPage() {
  const { id } = useParams<{ id: string }>();
  const { token, notify, permissions } = useAuth();
  const [data, setData] = useState<EditorData | null>(null);
  // Below the large breakpoint the side panels open as a sheet from the bottom, one at a time.
  const [sheet, setSheet] = useState<'transcript' | 'tools' | null>(null);
  useEffect(() => {
    if (!sheet) return;
    const close = (event: KeyboardEvent) => { if (event.key === 'Escape') setSheet(null); };
    window.addEventListener('keydown', close);
    return () => window.removeEventListener('keydown', close);
  }, [sheet]);
  const [state, setState] = useState<'loading' | 'ready' | 'error'>('loading');
  const [fallbackUrl, setFallbackUrl] = useState<string | null>(null);
  const [captions, setCaptions] = useState<EditorCaptions | null>(null);
  const [history, setHistory] = useState<History | null>(null);
  const [exporting, setExporting] = useState<ExportState>({ state: 'idle' });
  // While an export runs the tools are locked. A ref as well, so an edit in the same moment as the press is refused.
  const locked = exportBusy(exporting);
  const lockedRef = useRef(false);
  lockedRef.current = locked;
  const [finished, setFinished] = useState<Finished | null>(null);
  const [posting, setPosting] = useState(false);
  const [approving, setApproving] = useState(false);
  const approvingRef = useRef(false);
  // Seconds since the export started, shown in the Export button so the wait is visible at every width.
  const [exportSec, setExportSec] = useState(0);
  const exportStart = exporting.state === 'starting' || exporting.state === 'running' ? exporting.startedAt : null;
  useEffect(() => {
    if (exportStart === null) { setExportSec(0); return; }
    const count = () => setExportSec(Math.max(0, Math.round((Date.now() - exportStart) / 1000)));
    count();
    const tick = setInterval(count, 1000);
    return () => clearInterval(tick);
  }, [exportStart]);
  // Where the editor was opened from (the review queue passes ?return=/approvals), so back and "done" lead there
  // instead of dropping the reviewer out of the queue. Only same-site paths are followed.
  const [returnTo, setReturnTo] = useState<string | null>(null);
  useEffect(() => {
    const value = new URLSearchParams(window.location.search).get('return');
    if (value && value.startsWith('/') && !value.startsWith('//')) setReturnTo(value);
  }, []);
  const [saved, setSaved] = useState<'saved' | 'saving' | 'failed' | null>(null);
  const [source, setSource] = useState<SourceInfo | null>(null);
  const [tab, setTab] = useState<'transcript' | 'source'>('transcript');
  const [presets, setPresets] = useState<StyleOption[]>([]);
  const [music, setMusic] = useState<{ id: string; name: string }[]>([]);
  const [selectedText, setSelectedText] = useState<string | null>(null);
  // The version shown beside the one it replaced (after an export, or asked for).
  const [comparing, setComparing] = useState<number | null>(null);
  // A drag in the preview: moving the framing window, or a text box.
  const drag = useRef<{ kind: 'frame' | 'text'; id?: string; x0: number; y0: number; from: [number, number] } | null>(null);
  // The playhead, outside React state: only what draws it follows it.
  const [clock] = useState(() => createClock());
  const [playing, setPlaying] = useState(false);
  const [muted, setMuted] = useState(false);
  // Colour needs the video shared with WebGL (CORS); storage that refuses gets plain playback instead.
  const [corsVideo, setCorsVideo] = useState(true);
  const [slow, setSlow] = useState(false);
  const [previewFailed, setPreviewFailed] = useState(false);
  // Dragging the playhead or a trim handle; playback goes on afterwards if it was running.
  const [scrubbing, setScrubbing] = useState(false);
  const resume = useRef(false);
  // While a seek is on its way the newest wanted moment waits here, so dragging never queues up seeks.
  const wanted = useRef<number | null>(null);
  // Parts of the clip the export keeps when it removes pauses; playback skips the rest.
  const keptParts = useRef<{ startSec: number; endSec: number }[] | null>(null);
  // The export's cold open, and whether playback is inside it (it plays first from the start, then the clip).
  const coldOpen = useRef<ColdOpen | null>(null);
  const inColdOpen = useRef(false);
  const video = useRef<HTMLVideoElement>(null);
  const frame = useRef<HTMLDivElement>(null);

  const load = useCallback(async function run(wait = false, quiet = false): Promise<void> {
    if (!token) return;
    // After an export the editor stays on screen until the new version is in, instead of going back to a blank page.
    if (!quiet) setState('loading');
    // Everything the editor needs, asked for at once: the clip, the recording's lines around it (for the
    // "Full source" tab and a draft with a new length), the music library and the styles to choose from.
    // `wait=0` opens at once on the current version while the recording's proxy is made in the background.
    const q = wait ? '' : '?wait=0';
    const [res, sourceRes, tracks, styles, versions] = await Promise.all([
      apiRequest<EditorData>(`/api/v1/clips/${id}/editor${q}`, { token }),
      apiRequest<SourceInfo>(`/api/v1/clips/${id}/editor/source${q}`, { token }),
      apiRequest<{ assets: { id: string; name: string }[] }>('/api/v1/media-assets?kind=MUSIC', { token }),
      apiRequest<{ builtIn: StyleOption[]; custom: StyleOption[] }>('/api/v1/editing-styles', { token }),
      // Opened (or reloaded) while a version is being made: follow it, as if the page had never been left.
      quiet ? null : apiRequest<{ versions: VersionProgress[] }>(`/api/v1/clips/${id}/versions`, { token }),
    ]);
    if (!res.ok || !res.json.data) { setState('error'); return; }
    const sourceInfo = sourceRes.ok && sourceRes.json.data ? sourceRes.json.data : { lines: [], earliestSec: 0, latestSec: 0, previewFrom: 0, previewTo: 0, minSec: 3, maxSec: 180 };
    setSource(sourceInfo);
    setData(res.json.data);
    // The draft's edits when there is one, otherwise the current version's.
    const loaded = res.json.data;
    const spec = loaded.spec;
    const trim = spec.trim ?? { startSec: loaded.clip.startSec, endSec: loaded.clip.endSec };
    const retrimmed = trim.startSec !== loaded.clip.startSec || trim.endSec !== loaded.clip.endSec;
    // A draft with a new length and no captions of its own needs the recording's lines: wait for them.
    if (!wait && loaded.mediaPending && retrimmed && !spec.captions) { await run(true, quiet); return; }
    setHistory({ past: [], future: [], present: {
      // Drafts saved before the timeline fix carried an extra `cut` field per cut; keep only start and end.
      trim, cuts: (spec.cuts ?? loaded.currentCuts).map((c) => ({ startSec: c.startSec, endSec: c.endSec })),
      captions: spec.captions ?? (retrimmed ? linesAsCaptions(sourceInfo.lines, trim) : loaded.captions ?? []),
      style: spec.look ?? loaded.currentStyle,
      reframe: spec.reframe !== undefined ? spec.reframe : loaded.currentReframe ?? null,
      texts: spec.texts ?? loaded.currentTexts ?? [],
      layout: spec.layout ?? loaded.clip.layout,
      splits: spec.splits ?? [],
      format: spec.format ?? loaded.currentFormat ?? 'VERTICAL_9_16',
    } });
    setMusic(tracks.ok && tracks.json.data ? tracks.json.data.assets.map((a) => ({ id: a.id, name: a.name })) : []);
    setPresets(styles.ok && styles.json.data ? [...styles.json.data.builtIn, ...styles.json.data.custom] : []);
    if (!res.json.data.media) {
      const media = await apiRequest<{ signedUrl: string | null }>(`/api/v1/clips/${id}/media-url`, { token });
      setFallbackUrl(media.ok ? media.json.data?.signedUrl ?? null : null);
    }
    const underway = versions ? pendingVersion(versions.json.data?.versions ?? []) : null;
    if (underway) setExporting(followVersion(underway, madeHere(id, underway.version)));
    setState('ready');
  }, [id, token]);
  useEffect(() => { void load(); }, [load]);

  // While the recording's proxy is being made, the editor shows the current version and asks every few
  // seconds; once it is ready the full editor (source, framing, live captions) switches on without a reload.
  const mediaPending = state === 'ready' && !!data?.mediaPending;
  useEffect(() => {
    if (!mediaPending || !token) return;
    let cancelled = false;
    let tries = 0;
    const timer = setInterval(async () => {
      tries += 1;
      const res = await apiRequest<EditorData>(`/api/v1/clips/${id}/editor?wait=0`, { token });
      const next = res.ok ? res.json.data : null;
      if (cancelled) return;
      if (next?.media) {
        const sourceRes = await apiRequest<SourceInfo>(`/api/v1/clips/${id}/editor/source?wait=0`, { token });
        if (cancelled) return;
        if (sourceRes.ok && sourceRes.json.data) setSource(sourceRes.json.data);
        setData((prev) => (prev ? { ...prev, media: next.media, shots: next.shots, mediaPending: false } : prev));
      } else if (!next?.mediaPending || tries >= 60) {
        // Built and failed, or still not ready after about 4 minutes: stay on the current version.
        setData((prev) => (prev ? { ...prev, mediaPending: false } : prev));
      }
    }, 4000);
    return () => { cancelled = true; clearInterval(timer); };
  }, [mediaPending, id, token]);

  const clip = data?.clip;
  const media = data?.media ?? null;
  // Where the clip starts and ends in the recording: the draft's new length, or the current version's.
  const original = useMemo(() => (clip ? { startSec: clip.startSec, endSec: clip.endSec } : { startSec: 0, endSec: 0 }), [clip]);
  const trim = history?.present.trim ?? original;
  const retrimmed = trim.startSec !== original.startSec || trim.endSec !== original.endSec;
  const duration = trim.endSec - trim.startSec;
  // Proxy time <-> clip time. The fallback (the current version) already starts at the clip's start.
  const offset = media && clip ? trim.startSec - media.startSec : 0;

  // Keep playback inside the clip (looping) and the clock in clip time.
  useEffect(() => {
    let frameId = 0;
    const tick = () => {
      const element = video.current;
      if (element) {
        const t = element.currentTime - offset;
        if (!element.paused) {
          // As the export plays: any cold open, then each kept part once (skipping removed pauses), then again.
          const next = nextPlayback(t, { parts: keptParts.current, coldOpen: coldOpen.current, inColdOpen: inColdOpen.current, durationSec: duration });
          if (next.seekTo !== null) element.currentTime = offset + next.seekTo;
          inColdOpen.current = next.inColdOpen;
        }
        clock.set(Math.max(0, Math.min(duration, wanted.current === null ? t : wanted.current - offset)));
      }
      frameId = requestAnimationFrame(tick);
    };
    frameId = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(frameId);
  }, [offset, duration, clock]);

  /** Shows a moment of the video (its own time), one seek at a time; the newest wins. */
  const show = useCallback((at: number) => {
    const element = video.current;
    if (!element) return;
    if (element.seeking) { wanted.current = at; return; }
    element.currentTime = at;
  }, []);
  const onSeeked = () => {
    const at = wanted.current;
    wanted.current = null;
    if (at !== null && video.current) video.current.currentTime = at;
  };
  const seek = (t: number) => {
    inColdOpen.current = false;
    const at = Math.max(0, Math.min(duration - 0.05, t));
    clock.set(at);
    show(offset + at);
  };
  const scrub = (active: boolean) => {
    const element = video.current;
    setScrubbing(active);
    if (active) { resume.current = !!element && !element.paused; element?.pause(); }
    else if (resume.current) { resume.current = false; void element?.play().catch(() => undefined); }
  };
  const toggle = () => {
    const element = video.current;
    if (!element) return;
    if (element.paused) {
      // Played from the start, the preview opens as the export does: with the cold open.
      const open = coldOpen.current;
      const start = keptParts.current?.[0]?.startSec ?? 0;
      if (open?.parts.length && !inColdOpen.current && element.currentTime - offset <= start + 0.05) {
        element.currentTime = offset + open.parts[0]!.startSec;
        inColdOpen.current = true;
      }
      void element.play().catch(() => undefined);
    } else element.pause();
  };

  const edits = history?.present ?? null;
  const words = useMemo(() => flatWords(edits?.captions ?? []), [edits]);
  const canEdit = permissions.includes('clip.edit') && !locked;
  const editable = canEdit && words.length > 0;
  // With a new length the words are only timed when it is exported, so caption fixes wait until then.
  const fixable = editable && !retrimmed && !!data?.captions?.length;
  // What differs from the current version: the length, cuts, and captions only when a word was fixed or hidden.
  const captionsEdited = !!data && !!edits && !retrimmed && JSON.stringify(edits.captions) !== JSON.stringify(data.captions ?? []);
  const cutsChanged = !!data && !!edits && JSON.stringify(edits.cuts) !== JSON.stringify(data.currentCuts);
  const styleChanged = !!data && !!edits && JSON.stringify(edits.style) !== JSON.stringify(data.currentStyle);
  const reframeChanged = !!data && !!edits && JSON.stringify(edits.reframe) !== JSON.stringify(data.currentReframe ?? null);
  const textsChanged = !!data && !!edits && JSON.stringify(edits.texts) !== JSON.stringify(data.currentTexts ?? []);
  const layoutChanged = !!data && !!edits && edits.layout !== data.clip.layout;
  const formatChanged = !!data && !!edits && edits.format !== (data.currentFormat ?? 'VERTICAL_9_16');
  const changed = retrimmed || captionsEdited || cutsChanged || styleChanged || reframeChanged || textsChanged || layoutChanged || formatChanged;
  const draftBody = useMemo(() => (edits ? {
    ...(retrimmed ? { trim: edits.trim } : {}),
    ...(styleChanged ? { style: edits.style } : {}),
    ...(reframeChanged ? { reframe: edits.reframe } : {}),
    ...(textsChanged ? { texts: edits.texts } : {}),
    ...(layoutChanged ? { layout: edits.layout } : {}),
    ...(formatChanged ? { format: edits.format } : {}),
    cuts: edits.cuts, ...(captionsEdited ? { captions: exportCaptions(edits.captions) } : {}),
  } : null), [edits, captionsEdited, retrimmed, styleChanged, reframeChanged, textsChanged, layoutChanged, formatChanged]);
  // A new start or end: cuts move with the start, and captions become the recording's lines until it is exported.
  const setTrim = (target: TimeRange | ((p: Edits) => TimeRange), key?: string) => apply((p) => {
    const next = typeof target === 'function' ? target(p) : target;
    const back = next.startSec === original.startSec && next.endSec === original.endSec;
    return {
      ...p,
      trim: next,
      splits: p.splits.map((s) => Math.round((s + p.trim.startSec - next.startSec) * 1000) / 1000).filter((s) => s > 0 && s < next.endSec - next.startSec),
      cuts: shiftCuts(p.cuts, p.trim.startSec - next.startSec, next.endSec - next.startSec),
      // Framing points and text boxes are timed from the start too; what falls outside the new length goes.
      reframe: p.reframe && shiftPoints(p.reframe, p.trim.startSec - next.startSec, next.endSec - next.startSec),
      texts: p.texts.flatMap((box) => {
        const startSec = box.startSec + p.trim.startSec - next.startSec;
        const endSec = Math.min(next.endSec - next.startSec, box.endSec + p.trim.startSec - next.startSec);
        return startSec >= 0 && endSec - startSec >= 0.1 ? [{ ...box, startSec, endSec }] : [];
      }),
      captions: back ? data?.captions ?? [] : linesAsCaptions(source?.lines ?? [], next),
    };
  }, key);
  // How far the trim handles reach, in clip time: within the recording the editor has and the lengths clips allow.
  const limits = useMemo(() => ({
    earliestSec: Math.min(0, (source?.earliestSec ?? trim.startSec) - trim.startSec),
    latestSec: Math.max(duration, (source?.latestSec ?? trim.endSec) - trim.startSec),
    minSec: source?.minSec ?? 3, maxSec: source?.maxSec ?? 180,
  }), [source, trim.startSec, trim.endSec, duration]);
  const trimBy = (edge: 'start' | 'end', deltaSec: number, key: string) => {
    const r = (v: number) => Math.round(v * 100) / 100;
    setTrim((p) => (edge === 'start' ? { startSec: r(p.trim.startSec + deltaSec), endSec: p.trim.endSec } : { startSec: p.trim.startSec, endSec: r(p.trim.endSec + deltaSec) }), key);
  };
  const draftKey = draftBody ? JSON.stringify(draftBody) : '';

  // Changes to the same setting within a moment (dragging a slider) count as one change for undo.
  const lastChange = useRef<{ key: string; at: number } | null>(null);
  const apply = useCallback((change: (present: Edits) => Edits, key?: string) => {
    if (lockedRef.current) return;
    const now = Date.now();
    const merge = !!key && lastChange.current?.key === key && now - lastChange.current.at < 1000;
    lastChange.current = key ? { key, at: now } : null;
    setHistory((h) => (h ? merge
      ? { ...h, present: change(h.present), future: [] }
      : { past: [...h.past.slice(-99), h.present], present: change(h.present), future: [] } : h));
  }, []);
  const tryStyle = (next: StyleChoice, key: string) => apply((p) => ({ ...p, style: next }), key);
  const saveStyle = async (name: string) => {
    const spec = edits?.style.spec;
    if (!token || !spec) return 'Pick a style first.';
    const res = await apiRequest<{ id: string; name: string }>('/api/v1/editing-styles', {
      token, method: 'POST', body: { name, description: 'Made in the clip editor.', spec },
    });
    if (!res.ok || !res.json.data) return typeof res.json.error === 'string' ? res.json.error : 'Could not save the style. Try again.';
    const saved = res.json.data;
    setPresets((list) => [...list, { id: saved.id, name: saved.name, spec }]);
    apply((p) => ({ ...p, style: { id: saved.id, spec: p.style.spec } }));
    return null;
  };
  const undo = useCallback(() => { if (!lockedRef.current) setHistory((h) => (h && h.past.length
    ? { past: h.past.slice(0, -1), present: h.past.at(-1)!, future: [h.present, ...h.future] } : h)); }, []);
  const redo = useCallback(() => { if (!lockedRef.current) setHistory((h) => (h && h.future.length
    ? { past: [...h.past, h.present], present: h.future[0]!, future: h.future.slice(1) } : h)); }, []);
  const seekRef = useRef(seek);
  seekRef.current = seek;
  const toggleRef = useRef(toggle);
  toggleRef.current = toggle;
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      const target = e.target as HTMLElement | null;
      // An open dialog answers its own keys.
      if (target?.closest?.('dialog')) return;
      const typing = !!target && (['INPUT', 'TEXTAREA', 'SELECT'].includes(target.tagName) || target.isContentEditable);
      // Space plays or pauses; J, K and L step back, pause and play (anywhere but in a text field).
      if (!typing && !e.ctrlKey && !e.metaKey && !e.altKey) {
        const element = video.current;
        const key = e.key.toLowerCase();
        if (e.key === ' ') { e.preventDefault(); toggleRef.current(); }
        if (key === 'k') element?.pause();
        if (key === 'l') void element?.play().catch(() => undefined);
        if (key === 'j') seekRef.current(clock.get() - 2);
        // Arrows go frame by frame; with Shift, a second.
        if ((e.key === 'ArrowLeft' || e.key === 'ArrowRight') && !target?.closest?.('[role="tablist"]')) {
          e.preventDefault();
          element?.pause();
          seekRef.current(clock.get() + (e.key === 'ArrowLeft' ? -1 : 1) * (e.shiftKey ? 1 : 1 / 30));
        }
      }
      if (!(e.ctrlKey || e.metaKey) || typing) return;
      if (e.key.toLowerCase() === 'z' && !e.shiftKey) { e.preventDefault(); undo(); }
      if ((e.key.toLowerCase() === 'z' && e.shiftKey) || e.key.toLowerCase() === 'y') { e.preventDefault(); redo(); }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [undo, redo, clock]);

  // The preview's layers for these edits, built by the server like the export (debounced while editing).
  const previewed = useRef(false);
  useEffect(() => {
    if (!token || !draftBody) return;
    let cancelled = false;
    const timer = setTimeout(() => {
      void apiRequest<EditorCaptions>(`/api/v1/clips/${id}/editor/preview`, { token, method: 'POST', body: draftBody })
        .then((caps) => { if (cancelled) return; if (caps.ok && caps.json.data) { previewed.current = true; setCaptions(caps.json.data); setPreviewFailed(false); } else setPreviewFailed(true); });
    }, previewed.current ? 300 : 0);
    return () => { cancelled = true; clearTimeout(timer); };
    // eslint-disable-next-line react-hooks/exhaustive-deps -- refetch when the edits change, not when the result arrives
  }, [id, token, draftKey]);

  // Autosave: the edits as a draft on the clip, or no draft once they match the current version again.
  const firstSave = useRef(true);
  useEffect(() => {
    if (!token || !data || !edits || !permissions.includes('clip.edit')) return;
    if (firstSave.current) { firstSave.current = false; return; }
    // A change while locked is the new version arriving, not an edit.
    if (lockedRef.current) return;
    const timer = setTimeout(() => {
      setSaved('saving');
      const request = changed
        ? apiRequest(`/api/v1/clips/${id}/draft`, { token, method: 'PUT', body: {
          baseVersion: data.clip.currentVersion,
          spec: { ...data.spec, baseVersion: data.clip.currentVersion, trim: edits.trim, cuts: edits.cuts, captions: captionsEdited ? edits.captions : undefined,
            look: styleChanged ? edits.style : undefined, reframe: reframeChanged ? edits.reframe : undefined,
            texts: textsChanged ? edits.texts : undefined, layout: edits.layout, splits: edits.splits, format: edits.format },
        } })
        : apiRequest(`/api/v1/clips/${id}/draft`, { token, method: 'DELETE' });
      void request.then((res) => setSaved(res.ok ? 'saved' : 'failed'));
    }, 800);
    return () => clearTimeout(timer);
    // eslint-disable-next-line react-hooks/exhaustive-deps -- save when the edits change
  }, [id, token, draftKey]);

  // A cut never leaves less than the shortest clip allowed: that edit could not be previewed or exported.
  const withCut = <T extends { cuts: { startSec: number; endSec: number }[] }>(p: T, range: { startSec: number; endSec: number }): T => {
    const cuts = addCut(p.cuts, range);
    return keptSeconds(cuts, duration) < CLIP_EDIT_MIN_SEC ? p : { ...p, cuts };
  };
  const cut = (from: number, to: number) => apply((p) => withCut(p, cutRangeFor(words, from, to, duration)));
  const restore = (from: number, to: number) => apply((p) => ({ ...p, cuts: removeCut(p.cuts, cutRangeFor(words, from, to, duration)) }));
  const hide = (indices: number[]) => apply((p) => ({ ...p, captions: withWordsHidden(p.captions, indices.map((i) => words[i]!)) }));
  const fixWord = (index: number, text: string) => apply((p) => ({ ...p, captions: withWordText(p.captions, words[index]!, text) }));

  const exportClip = async () => {
    if (!token || !data || !edits || !draftBody || lockedRef.current) return;
    if (captionsEdited && !draftBody.captions?.length) {
      setExporting({ state: 'failed', message: 'Keep at least one caption, or show a hidden word again.' });
      return;
    }
    // Shown and locked from the press, so a second one does nothing and no edit slips in behind the export.
    const startedAt = Date.now();
    lockedRef.current = true;
    drag.current = null;
    setFinished(null);
    setExporting({ state: 'starting', startedAt });
    const res = await apiRequest<{ version: { version: number } }>(`/api/v1/clips/${id}/versions`, {
      token, method: 'POST', body: {
        baseVersion: data.clip.currentVersion, notes: 'Edited in the clip editor.',
        // The version takes the tuned look itself, under the style it started from.
        edits: { ...draftBody, ...(styleChanged ? {
          style: edits.style.spec,
          ...(edits.style.id && edits.style.id !== data.currentStyle.id ? { editingStyleId: edits.style.spec ? edits.style.id : null } : {}),
        } : { style: undefined }) },
      },
    });
    if (!res.ok || !res.json.data) {
      // Refused because a version is already on its way (from another tab, or an answer that got lost): follow that one.
      const others = res.status === 409 ? await apiRequest<{ versions: VersionProgress[] }>(`/api/v1/clips/${id}/versions`, { token }) : null;
      const underway = pendingVersion(others?.json.data?.versions ?? []);
      if (underway) { setExporting(followVersion(underway, madeHere(id, underway.version))); return; }
      setExporting({ state: 'failed', message: typeof res.json.error === 'string' ? res.json.error : 'Could not export the clip. Try again.' });
      return;
    }
    const { version } = res.json.data.version;
    try { window.sessionStorage.setItem(exportKey(id), String(version)); } catch { /* storage blocked: the draft is kept */ }
    setExporting({ state: 'running', version, stage: 'waiting', startedAt, mine: true });
  };

  /** The finished version as it stands for review: whether it waits for approval and has somewhere to go. */
  const readFinished = useCallback(async (version: number): Promise<Finished> => {
    const [clipRes, destRes] = await Promise.all([
      apiRequest<PostableClip & { compliancePassed: boolean; qualityIssue?: string | null; publishPosts?: { status: string }[] }>(`/api/v1/clips/${id}`, { token }),
      apiRequest<ClipDestinations[]>(`/api/v1/clips/destinations?ids=${id}`, { token }),
    ]);
    const full = clipRes.ok ? clipRes.json.data : null;
    return {
      version,
      clip: full ? {
        id: full.id, title: full.title, approvalStatus: full.approvalStatus, executionStatus: full.executionStatus,
        compliancePassed: full.compliancePassed, qualityIssue: full.qualityIssue ?? null,
      } : null,
      pickAccounts: needsAccountPick(full?.publishPosts, destRes.ok ? destRes.json.data?.[0]?.total : null),
    };
  }, [id, token]);

  /** Approves the version just made, and posts it where it is set to go. */
  const approveFinished = async () => {
    if (!token || !finished || approvingRef.current) return;
    if (finished.pickAccounts) { setPosting(true); return; }
    approvingRef.current = true;
    setApproving(true);
    const res = await apiRequest<{ publishedPosts?: unknown[]; tiktokInboxPosts?: unknown[]; heldPosts?: unknown[] }>(`/api/v1/clips/${id}/decision`, {
      method: 'POST', token, body: { decision: 'APPROVED' },
    });
    if (res.ok) notify(approvalToast(res.json.data?.publishedPosts?.length ?? 0, res.json.data?.tiktokInboxPosts?.length ?? 0, res.json.data?.heldPosts?.length ?? 0), 'success');
    else notify(typeof res.json.error === 'string' ? res.json.error : 'Could not approve this clip. Try again.', 'error');
    // Read back either way: someone else, or Autopilot, may have decided it first.
    const fresh = await readFinished(finished.version);
    if (fresh.clip) setFinished(fresh);
    approvingRef.current = false;
    setApproving(false);
  };
  // While a version is being made: check on it until it is done, then open it in place.
  const runningVersion = exporting.state === 'running' ? exporting.version : null;
  const runningMine = exporting.state === 'running' && exporting.mine;
  useEffect(() => {
    if (runningVersion === null || !token) return;
    let stopped = false;
    let asking = false;
    const timer = setInterval(() => {
      // One question at a time: a slow answer must not finish the same export twice.
      if (asking) return;
      asking = true;
      void (async () => {
        const res = await apiRequest<{ versions: VersionProgress[] }>(`/api/v1/clips/${id}/versions`, { token });
        asking = false;
        if (stopped) return;
        const row = res.json.data?.versions.find((v) => v.version === runningVersion);
        if (!row) return;
        if (row.renderStatus === 'COMPLETED') {
          stopped = true;
          clearInterval(timer);
          // The draft became this version. One that did not come from here may hold other edits, so it is kept.
          if (runningMine) {
            await apiRequest(`/api/v1/clips/${id}/draft`, { token, method: 'DELETE' });
            try { window.sessionStorage.removeItem(exportKey(id)); } catch { /* nothing kept */ }
          }
          previewed.current = false;
          const [done] = await Promise.all([readFinished(runningVersion), load(false, true)]);
          setSaved(null);
          setFinished(done);
          setExporting({ state: 'idle' });
        } else if (row.renderStatus === 'FAILED') {
          stopped = true;
          clearInterval(timer);
          setExporting({ state: 'failed', message: friendlyError(row.errorMessage, 'Could not export the clip. Your edits are kept. Try again.') });
        } else {
          const stage = stageOf(row.renderStatus);
          setExporting((now) => (now.state === 'running' && now.version === runningVersion && now.stage !== stage ? { ...now, stage } : now));
        }
      })();
    }, 2000);
    return () => { stopped = true; clearInterval(timer); };
  }, [runningVersion, runningMine, id, token, load, readFinished]);

  // The export's shape; the window over the 16:9 source follows the speaker's close-up, else shows the whole scene.
  // 16:9 shows the recording as it is: no window.
  const shape = frameSizeOf(edits?.format);
  const landscape = shape.width > shape.height;
  // Speaker close-ups are timed from the current version's start; with a new start they move with it.
  const shift = original.startSec - trim.startSec;
  // Manual framing replaces the speaker close-ups, as in the render.
  const manual = edits?.reframe && edits.layout === 'CENTER_CROP_9_16' && !landscape ? edits.reframe : null;
  const shots = useMemo(() => (manual ? [manualShot(manual.points, duration)] : shotsForFrame(data?.shots ?? [], { width: shape.width, height: shape.height }).map((s) => ({
    ...s, start: s.start + shift, end: s.end + shift, ...(s.path ? { path: s.path.map(([t, c]) => [t + shift, c] as [number, number]) } : {}),
  }))), [data, shift, manual, duration, shape.width, shape.height]);
  keptParts.current = captions?.keptParts ?? null;
  coldOpen.current = captions?.coldOpen ?? null;
  const layerTime = useCallback((t: number) => layerClock(t, captions?.keptParts ?? null, captions?.blendSec ?? 0, captions?.coldOpen ?? null, inColdOpen.current), [captions]);
  // Timeline markers sit at their place in the clip; those inside the cold open's repeat are left off.
  const markerTime = (finishedSec: number) => clipTimeAfterColdOpen(finishedSec, captions?.keptParts ?? null, captions?.blendSec ?? 0, captions?.coldOpen ?? null);
  const closeUp = useCallback((t: number) => (landscape ? null : shotCenter(shots, t)), [shots, landscape]);
  const pair = useCallback((t: number) => (landscape ? null : shotPair(shots, t)), [shots, landscape]);
  // The picture as the export frames it: nothing until the server has answered, the whole recording if it cannot.
  const view = useMemo<StageView | null>(() => {
    if (!captions && !previewFailed) return null;
    const wide = { kind: 'wide', scale: captions?.wideScene?.scale ?? 1, focusX: captions?.wideScene?.focusX ?? 0.5 } as const;
    return {
      scene: landscape ? { kind: 'whole' } : captions?.scene && captions.scene.kind !== 'whole' ? captions.scene : wide,
      closeUp,
      // On a canvas the export keeps the wide picture for these moments.
      pair: captions?.canvas ? undefined : pair,
      zoom: (t) => {
        const at = layerTime(t);
        const shot = captions?.zoomShots?.find((s) => at >= s.startSec && at < s.endSec);
        if (shot) return { scale: shot.zoom, originY: rhythmOriginY(shot.zoom, shot.focusY) };
        return { scale: captions?.punchIns.some((p) => at >= p.startSec && at <= p.endSec) ? captions.zoom : 1, originY: 0.5 };
      },
      vignetteAngle: captions?.colour?.vignetteAngle ?? null,
      place: captions?.canvas ?? null,
    };
  }, [captions, previewFailed, landscape, closeUp, pair, layerTime]);

  if (state === 'loading') {
    return <div className="flex h-screen items-center justify-center bg-background"><BrandLoader label="Opening the editor…" /></div>;
  }
  if (state === 'error' || !data || !clip) {
    return (
      <div className="flex h-screen flex-col items-center justify-center gap-3 bg-background text-sm">
        <p>Could not open the editor.</p>
        <Button variant="outline" onClick={() => void load()}>Try again</Button>
      </div>
    );
  }


  // The new version is up and nothing was changed since: its own next step takes the place of Export.
  const ready = finished && !changed && !locked ? finished : null;
  const canApprove = !!ready?.clip?.compliancePassed && AWAITING.includes(ready.clip.approvalStatus) && permissions.includes('clip.review')
    && (!ready.pickAccounts || permissions.includes('post.schedule'));
  const back = { href: returnTo ?? `/clips/${clip.id}`, label: returnTo ? 'Back to review' : 'Open clip' };
  const status = ready
    ? ready.clip?.approvalStatus === 'APPROVED' ? `Version ${ready.version} is approved.`
      : ready.clip?.qualityIssue ? `Version ${ready.version} is ready. Check before approving: ${ready.clip.qualityIssue}`
        : `Version ${ready.version} is ready.${canApprove ? ' Watch it here, then send it out.' : ''}`
    : exportLine(exporting);

  return (
    <div className="flex h-screen flex-col bg-background text-foreground">
      <header className="flex h-14 shrink-0 items-center justify-between gap-3 border-b border-border px-4">
        <div className="flex min-w-0 items-center gap-3">
          <Link href={returnTo ?? `/clips/${clip.id}`} className="rounded-md p-1.5 text-muted-foreground hover:bg-secondary hover:text-foreground" aria-label={returnTo ? 'Back to the review queue' : 'Back to the clip'}>
            <ArrowLeft className="h-4 w-4" />
          </Link>
          <h1 className="truncate text-sm font-semibold">{data.spec.title ?? clip.title}</h1>
          <span className="hidden shrink-0 text-xs text-muted-foreground sm:inline">Version {clip.currentVersion}</span>
        </div>
        {permissions.includes('clip.edit') ? (
          <div className="flex shrink-0 items-center gap-1 sm:gap-2">
            <span className="hidden text-xs text-muted-foreground md:inline" aria-live="polite">
              {locked || ready ? '' : saved === 'saving' ? 'Saving…' : saved === 'failed' ? 'Your edits could not be saved' : changed ? 'Edits saved as a draft' : ''}
            </span>
            {/* Discard sits away from Export (undo and redo between them), so a slip does not throw edits away. */}
            <Button size="sm" variant="ghost" className={ready ? 'hidden sm:inline-flex' : undefined} disabled={!changed || locked}
              onClick={() => apply(() => ({
                trim: original, cuts: data.currentCuts, captions: data.captions ?? [], style: data.currentStyle,
                reframe: data.currentReframe ?? null, texts: data.currentTexts ?? [], layout: data.clip.layout, splits: [],
                format: data.currentFormat ?? 'VERTICAL_9_16',
              }))} aria-label="Discard edits">
              <RotateCcw className="h-4 w-4 sm:hidden" /><span className="hidden sm:inline">Discard edits</span>
            </Button>
            {clip.currentVersion > 1 && (
              <Button size="sm" variant="ghost" className="hidden sm:inline-flex" onClick={() => setComparing(clip.currentVersion)}>Compare versions</Button>
            )}
            <Button size="icon" variant="ghost" className={ready ? 'hidden sm:inline-flex' : undefined} onClick={undo} disabled={locked || !history?.past.length} aria-label="Undo"><Undo2 className="h-4 w-4" /></Button>
            <Button size="icon" variant="ghost" className={ready ? 'hidden sm:inline-flex' : undefined} onClick={redo} disabled={locked || !history?.future.length} aria-label="Redo"><Redo2 className="h-4 w-4" /></Button>
            {ready && canApprove ? (
              <Button className="h-10" disabled={approving} onClick={() => void approveFinished()}>{approving ? 'Posting…' : 'Approve & post'}</Button>
            ) : ready ? (
              <Button className="h-10" asChild><Link href={back.href}>{back.label}</Link></Button>
            ) : <Button className="h-10" disabled={!changed || locked} onClick={() => void exportClip()}>
              {locked
                ? <><Loader2 className="mr-1 h-3.5 w-3.5 animate-spin motion-reduce:animate-none" />Exporting <span className="ml-1 tabular-nums">{Math.floor(exportSec / 60)}:{String(exportSec % 60).padStart(2, '0')}</span></>
                : 'Export'}
            </Button>}
          </div>
        ) : (
          <p className="hidden text-xs text-muted-foreground md:block">You need editor access to edit this clip.</p>
        )}
      </header>
      {/* Where the export is, on its own line at every width: while it runs the tools do not answer, and this says why. */}
      {permissions.includes('clip.edit') && (status ? (
        <div className="flex min-h-10 items-center gap-2 border-b border-border px-4 py-1 text-xs">
          <p role="status" className={`flex items-center gap-2 ${exporting.state === 'failed' && !ready ? 'text-destructive' : 'text-muted-foreground'}`}>
            {locked && <Loader2 className="h-3 w-3 shrink-0 animate-spin motion-reduce:animate-none" aria-hidden="true" />}{status}
          </p>
          {/* On a wider screen Compare versions is in the header already. */}
          {ready && <Button size="sm" variant="ghost" className="ml-auto shrink-0 sm:hidden" onClick={() => setComparing(ready.version)}>Compare versions</Button>}
        </div>
      ) : (saved === 'saving' || saved === 'failed') && (
        <p role="status" className={`border-b border-border px-4 py-1.5 text-xs md:hidden ${saved === 'failed' ? 'text-destructive' : 'text-muted-foreground'}`}>
          {saved === 'saving' ? 'Saving…' : 'Your edits could not be saved'}
        </p>
      ))}

      {sheet && <button type="button" aria-label="Close the panel" onClick={() => setSheet(null)} className="fixed inset-0 z-30 bg-black/50 lg:hidden" />}
      <div className="grid min-h-0 flex-1 grid-cols-1 lg:grid-cols-[17rem_minmax(0,1fr)_20rem] xl:grid-cols-[20rem_minmax(0,1fr)_23rem]">
        <aside aria-label="Transcript and source" className={`${sheet === 'transcript' ? 'fixed inset-x-0 bottom-0 z-40 flex h-[65vh] rounded-t-2xl border-t border-border bg-card shadow-2xl max-lg:animate-sheet' : 'hidden'} min-h-0 flex-col lg:border-r lg:border-border lg:static lg:z-auto lg:flex lg:h-auto lg:rounded-none lg:border-t-0 lg:bg-transparent lg:shadow-none`}>
          <SheetHeader title="Transcript" onClose={() => setSheet(null)} />
          <div className="flex border-b border-border text-[13px] font-medium" role="tablist">
            {(['transcript', 'source'] as const).map((name) => (
              <button key={name} type="button" role="tab" aria-selected={tab === name} onClick={() => setTab(name)}
                className={`flex-1 px-4 py-3 focus-visible:outline-hidden focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring ${tab === name ? 'border-b-2 border-foreground' : 'text-muted-foreground hover:text-foreground'}`}>
                {name === 'transcript' ? 'Transcript' : 'Full source'}
              </button>
            ))}
          </div>
          {tab === 'source' && (
            <SourcePanel source={source} trim={trim} original={original} editable={canEdit && !!media} onTrim={setTrim}
              onSeek={(sec) => seek(sec - trim.startSec)} />
          )}
          {data.draft?.stale && changed && (
            <p className="border-b border-border px-4 py-2 text-xs text-muted-foreground">
              These edits were made on version {data.draft.baseVersion}. The clip has a newer version now.
            </p>
          )}
          {tab === 'source' ? null : words.length ? (
            <TranscriptPanel words={words} cuts={edits?.cuts ?? []} clock={clock} editable={editable} fixable={fixable} onSeek={seek}
              onCut={cut} onRestore={restore} onHide={hide} onEditText={fixWord} />
          ) : (
            <div className="min-h-0 flex-1 overflow-y-auto px-4 py-3 text-sm leading-7">
              <p className="text-muted-foreground">{clip.transcript}</p>
              <p className="mt-3 text-xs text-muted-foreground">Remake this clip to edit by text.</p>
            </div>
          )}
        </aside>

        <Stage video={video} clock={clock} duration={duration} shape={shape} playing={playing} slow={slow && !!media} muted={muted} onMuted={setMuted}
          onToggle={toggle} onSeek={seek} notes={media ? captions?.notes ?? [] : []} box={frame} className={manual && canEdit ? 'cursor-ew-resize' : undefined}
          caption={!media && fallbackUrl ? (
            <p className="flex items-center justify-center gap-1.5 px-4 pb-2 text-center text-xs text-muted-foreground">
              {data?.mediaPending ? <><Loader2 className="h-3 w-3 shrink-0 animate-spin motion-reduce:animate-none" aria-hidden="true" /> Getting the full recording ready. You can watch this version meanwhile.</>
                : 'Showing the current version. The original recording is not available.'}
            </p>
          ) : null}
          onPointerDown={(e) => {
            if (!canEdit || !edits || e.button !== 0) return;
            const handle = (e.target as HTMLElement).closest<HTMLElement>('[data-text-id]');
            const box = handle ? edits.texts.find((b) => b.id === handle.dataset.textId) : undefined;
            if (box) {
              setSelectedText(box.id);
              drag.current = { kind: 'text', id: box.id, x0: e.clientX, y0: e.clientY, from: [box.x, box.y] };
            } else if (manual) {
              drag.current = { kind: 'frame', x0: e.clientX, y0: e.clientY, from: [closeUp(clock.get()) ?? 0.5, 0] };
            } else return;
            e.currentTarget.setPointerCapture(e.pointerId);
          }}
          onPointerMove={(e) => {
            const d = drag.current;
            if (!d) return;
            const { clientWidth, clientHeight } = e.currentTarget;
            const dx = e.clientX - d.x0;
            const dy = e.clientY - d.y0;
            if (d.kind === 'frame') {
              // Dragging the picture right moves the window left over the recording.
              const aspect = video.current?.videoWidth ? video.current.videoWidth / video.current.videoHeight : 16 / 9;
              const centerX = Math.round(Math.min(1, Math.max(0, d.from[0] - dx / (clientHeight * aspect))) * 1000) / 1000;
              const t = Math.round(clock.get() * 10) / 10;
              apply((p) => ({ ...p, reframe: withPoint(p.reframe ?? { points: [] }, { t, centerX }) }), 'reframe.drag');
            } else {
              const x = Math.round(Math.min(shape.width, Math.max(0, d.from[0] + (dx * shape.width) / clientWidth)));
              const y = Math.round(Math.min(shape.height, Math.max(0, d.from[1] + (dy * shape.height) / clientHeight)));
              apply((p) => ({ ...p, texts: p.texts.map((b) => (b.id === d.id ? { ...b, x, y } : b)) }), `text.${d.id}.drag`);
            }
          }}
          onPointerUp={() => { drag.current = null; }}
          onPointerCancel={() => { drag.current = null; }}>
          {media ? (
            <>
              {/* Only decodes and plays the sound: the canvas over it draws the framed, coloured picture. */}
              <video ref={video} key={corsVideo ? 'cors' : 'plain'} src={media.proxyUrl} muted={muted} playsInline preload="auto" crossOrigin={corsVideo ? 'anonymous' : undefined}
                onError={() => { if (corsVideo) setCorsVideo(false); }}
                onLoadedMetadata={() => { wanted.current = null; if (!clock.get()) seek(0); }} onSeeked={onSeeked} onPlay={() => setPlaying(true)} onPause={() => setPlaying(false)}
                className="absolute inset-0 h-full w-full object-cover opacity-0" />
              <StageCanvas video={video} clock={clock} offset={offset} frame={shape} view={view} onSlow={setSlow}
                colour={captions?.colour && corsVideo ? { clipId: clip.id, token, color: edits?.style.spec?.color ?? null } : null} />
              {captions && <CaptionLayer ass={captions.ass} overlayAss={captions.overlayAss} clock={clock} layerTime={layerTime} cues={edits ? exportCaptions(edits.captions) : []}
                stickers={captions.stickers} progressBar={captions.progressBar} frame={captions.frame ?? shape} />}
              {/* Paused: the export's own frame at this moment, made on the server, fades in over the preview. */}
              <ExactFrame clipId={clip.id} token={token} clock={clock} playing={playing || scrubbing} draft={changed ? draftBody : null} />
              {canEdit && edits && <TextHandles clock={clock} texts={edits.texts} selected={selectedText} shape={shape} />}
            </>
          ) : fallbackUrl ? (
            // The current version, which already has its captions burnt in.
            <video ref={video} src={fallbackUrl} muted={muted} playsInline preload="auto" className="cn-composited absolute inset-0 h-full w-full object-cover"
              onSeeked={onSeeked} onPlay={() => setPlaying(true)} onPause={() => setPlaying(false)} />
          ) : (
            <p className="absolute inset-0 flex items-center justify-center p-6 text-center text-xs text-white/70">No video for this clip yet.</p>
          )}
        </Stage>

        <aside aria-label="Style, layout and text" className={`${sheet === 'tools' ? 'fixed inset-x-0 bottom-0 z-40 flex h-[65vh] rounded-t-2xl border-t border-border bg-card shadow-2xl max-lg:animate-sheet' : 'hidden'} min-h-0 flex-col lg:border-l lg:border-border lg:static lg:z-auto lg:flex lg:h-auto lg:rounded-none lg:border-t-0 lg:bg-transparent lg:shadow-none`}>
          <SheetHeader title="Style, layout and text" onClose={() => setSheet(null)} />
          {edits && (
            <ToolRail style={edits.style} presets={presets} editable={canEdit} onChange={tryStyle} onSave={saveStyle} music={music}
              crop={<AtPlayhead clock={clock}>{(time) => <CropPanel format={edits.format} onFormat={(format) => apply((p) => ({ ...p, format }), 'format')}
                layout={edits.layout} onLayout={(layout) => apply((p) => ({ ...p, layout }), 'layout')}
                reframe={edits.reframe} onReframe={(reframe, key) => apply((p) => ({ ...p, reframe }), key)}
                time={time} center={closeUp(time) ?? 0.5} editable={canEdit} />}</AtPlayhead>}
              text={<AtPlayhead clock={clock}>{(time) => <TextPanel texts={edits.texts} onTexts={(texts, key) => apply((p) => ({ ...p, texts }), key)} selected={selectedText}
                onSelect={setSelectedText} time={time} durationSec={duration} editable={canEdit} />}</AtPlayhead>} />
          )}
        </aside>
      </div>

      {/* Phones and tablets: the side panels open as sheets from these two buttons. */}
      <nav aria-label="Editor panels" className="flex shrink-0 gap-2 border-t border-border px-4 py-2 lg:hidden">
        <Button size="sm" variant={sheet === 'transcript' ? 'selected' : 'secondary'} className="flex-1" aria-expanded={sheet === 'transcript'}
          onClick={() => setSheet(sheet === 'transcript' ? null : 'transcript')}>
          <FileText className="mr-1.5 h-3.5 w-3.5" /> Transcript
        </Button>
        <Button size="sm" variant={sheet === 'tools' ? 'selected' : 'secondary'} className="flex-1" aria-expanded={sheet === 'tools'}
          onClick={() => setSheet(sheet === 'tools' ? null : 'tools')} disabled={!edits}>
          <SlidersHorizontal className="mr-1.5 h-3.5 w-3.5" /> Style &amp; text
        </Button>
      </nav>

      <footer className="shrink-0 border-t border-border px-4 py-2">
        <Timeline duration={duration} clock={clock} playing={playing} onSeek={seek} onScrub={scrub} limits={limits} media={media}
          onPeek={(t) => show(Math.max(0, offset + t))} offset={offset}
          words={words} cuts={edits?.cuts ?? []} splits={edits?.splits ?? []}
          onSplit={() => apply((p) => ({ ...p, splits: [...p.splits, snapToPause(clock.get(), words)].sort((a, b) => a - b) }))}
          onSegment={(segment) => apply((p) => (segment.cut ? { ...p, cuts: removeCut(p.cuts, segment) } : withCut(p, segment)))}
          texts={edits?.texts ?? []} selectedText={selectedText} onSelectText={setSelectedText}
          onDeleteText={(textId) => { setSelectedText(null); apply((p) => ({ ...p, texts: p.texts.filter((b) => b.id !== textId) }), `text.delete.${textId}`); }}
          onTextTime={(textId, startSec, endSec, key) => apply((p) => ({ ...p, texts: p.texts.map((b) => (b.id === textId ? { ...b, startSec, endSec } : b)) }), key)}
          stickers={(captions?.stickers ?? []).flatMap((st) => markerTime(st.atSec) ?? [])}
          zooms={[...(captions?.punchIns ?? []), ...(captions?.zoomShots ?? []).filter((z) => z.zoom > 1)].flatMap((z) => {
            const startSec = markerTime(z.startSec);
            const endSec = markerTime(z.endSec);
            return startSec === null || endSec === null ? [] : [{ startSec, endSec }];
          })}
          music={!!edits?.style.spec?.audio.musicTrackId} onTrim={trimBy} editable={canEdit && !!media} />
      </footer>
      {comparing !== null && <CompareVersions key={comparing} clipId={clip.id} token={token} current={comparing} onClose={() => setComparing(null)}
        done={canApprove ? undefined : back} />}
      {posting && finished?.clip && <PostClipDialog clip={finished.clip} open onClose={() => setPosting(false)}
        onDone={async () => { const fresh = await readFinished(finished.version); if (fresh.clip) setFinished(fresh); }} />}
    </div>
  );
}

/** The top of a side panel when it opens as a sheet on a small screen: a grab bar and a close button. */
function SheetHeader({ title, onClose }: { title: string; onClose: () => void }) {
  return (
    <div className="relative flex h-11 shrink-0 items-center justify-center border-b border-border lg:hidden">
      <span className="h-1 w-10 rounded-full bg-muted-foreground/40" aria-hidden="true" />
      <Button size="icon" variant="ghost" onClick={onClose} aria-label={`Close ${title.toLowerCase()}`} className="absolute right-2"><X className="h-4 w-4" /></Button>
    </div>
  );
}
