'use client';

import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import Link from 'next/link';
import { useParams } from 'next/navigation';
import { ArrowLeft, FileText, Loader2, Pause, Play, Redo2, RotateCcw, SlidersHorizontal, Undo2, Volume2, VolumeX, X } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { useAuth } from '@/components/providers/AuthProvider';
import { apiRequest } from '@/lib/saas-types';
import { CaptionLayer, type ProgressBar, type Sticker } from '@/components/editor/CaptionLayer';
import { ExactFrame } from '@/components/editor/ExactFrame';
import { GradedVideo, Vignette } from '@/components/editor/GradedVideo';
import { TranscriptPanel } from '@/components/editor/TranscriptPanel';
import { SourcePanel, type SourceInfo } from '@/components/editor/SourcePanel';
import { ToolRail, type StyleChoice, type StyleOption } from '@/components/editor/ToolRail';
import { CropPanel, TextPanel, withPoint, type Reframe } from '@/components/editor/EditorPanels';
import { Timeline } from '@/components/editor/Timeline';
import { CompareVersions } from '@/components/editor/CompareVersions';
import { clipTimeOf, snapToPause } from '@/lib/timeline';
import { CLIP_EDIT_MIN_SEC, frameSizeOf, type OutputFormat, type TextBox } from '@clip-network/shared';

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
interface Shot { start: number; end: number; center: number; path?: [number, number][] }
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
  keptParts: { startSec: number; endSec: number }[] | null; blendSec: number; colour: { vignetteAngle: number | null; autoExposure: boolean } | null;
  /** The export's frame in pixels (absent from an older API: 9:16). */
  frame?: { width: number; height: number };
}

/**
 * Clip time on the finished timeline when the export removes pauses (the render's `mapTime`, snapping a time
 * inside a removed pause to the next kept part): captions, stickers, zooms, graphics and the bar are timed on it.
 */
function finishedTime(t: number, parts: readonly { startSec: number; endSec: number }[] | null, blendSec: number) {
  if (!parts?.length) return t;
  let at = 0;
  for (const part of parts) {
    if (t <= part.endSec) return at + Math.max(0, t - part.startSec);
    at += part.endSec - part.startSec - blendSec;
  }
  return at + blendSec;
}

const clock = (sec: number) => `${Math.floor(Math.max(0, sec) / 60)}:${(Math.max(0, sec) % 60).toFixed(1).padStart(4, '0')}`;

/** The close-up centre (0-1 of the source width) at clip time `t`, or null for the wide shot. Same as the render. */
function shotCenter(shots: readonly Shot[], t: number) {
  const shot = shots.find((s) => t >= s.start && t < s.end);
  if (!shot) return null;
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

/** Everything the editor changes: the transcript edits and the look being tried. */
/** `splits` divide the timeline into parts to select; they change nothing in the export on their own. */
type Edits = TranscriptEdits & { style: StyleChoice; reframe: Reframe; texts: TextBox[]; layout: string; splits: number[]; format: OutputFormat };

/** Manual framing as one close-up over the clip, the window following the points (the render's `manualShot`). */
function manualShot(points: readonly { t: number; centerX: number }[], durationSec: number): Shot {
  const sorted = [...points].sort((a, b) => a.t - b.t);
  return { start: 0, end: durationSec, center: sorted[0]!.centerX, ...(sorted.length >= 2 ? { path: sorted.map((p) => [p.t, p.centerX] as [number, number]) } : {}) };
}
interface History { past: Edits[]; present: Edits; future: Edits[] }
type Export = { state: 'idle' } | { state: 'running'; version: number } | { state: 'failed'; message: string };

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
  const { token, permissions } = useAuth();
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
  const [exporting, setExporting] = useState<Export>({ state: 'idle' });
  // Seconds since the export started, shown in the Export button so the wait is visible at every width.
  const [exportSec, setExportSec] = useState(0);
  useEffect(() => {
    if (exporting.state !== 'running') { setExportSec(0); return; }
    const started = Date.now();
    const tick = setInterval(() => setExportSec(Math.round((Date.now() - started) / 1000)), 1000);
    return () => clearInterval(tick);
  }, [exporting.state]);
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
  const [time, setTime] = useState(0);
  const [playing, setPlaying] = useState(false);
  const [muted, setMuted] = useState(false);
  // Colour needs the video shared with WebGL (CORS); storage that refuses gets plain playback instead.
  const [corsVideo, setCorsVideo] = useState(true);
  const [colourOff, setColourOff] = useState(false);
  const stopColour = useCallback(() => setColourOff(true), []);
  // Parts of the clip the export keeps when it removes pauses; playback skips the rest.
  const keptParts = useRef<{ startSec: number; endSec: number }[] | null>(null);
  const video = useRef<HTMLVideoElement>(null);
  const frame = useRef<HTMLDivElement>(null);
  const [frameHeight, setFrameHeight] = useState(640);
  const [frameBoxWidth, setFrameBoxWidth] = useState(360);

  const load = useCallback(async function run(wait = false): Promise<void> {
    if (!token) return;
    setState('loading');
    // Everything the editor needs, asked for at once: the clip, the recording's lines around it (for the
    // "Full source" tab and a draft with a new length), the music library and the styles to choose from.
    // `wait=0` opens at once on the current version while the recording's proxy is made in the background.
    const q = wait ? '' : '?wait=0';
    const [res, sourceRes, tracks, styles] = await Promise.all([
      apiRequest<EditorData>(`/api/v1/clips/${id}/editor${q}`, { token }),
      apiRequest<SourceInfo>(`/api/v1/clips/${id}/editor/source${q}`, { token }),
      apiRequest<{ assets: { id: string; name: string }[] }>('/api/v1/media-assets?kind=MUSIC', { token }),
      apiRequest<{ builtIn: StyleOption[]; custom: StyleOption[] }>('/api/v1/editing-styles', { token }),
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
    if (!wait && loaded.mediaPending && retrimmed && !spec.captions) { await run(true); return; }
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

  useEffect(() => {
    const element = frame.current;
    if (!element) return;
    const observer = new ResizeObserver(() => { setFrameHeight(element.clientHeight); setFrameBoxWidth(element.clientWidth); });
    observer.observe(element);
    return () => observer.disconnect();
  }, [state]);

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
        const parts = keptParts.current;
        if (parts && !element.paused) {
          // Jump over a removed pause to the next kept part; after the last one, back to the first.
          if (!parts.some((p) => t >= p.startSec - 0.01 && t < p.endSec)) {
            const next = parts.find((p) => p.startSec > t);
            element.currentTime = offset + (next ?? parts[0]!).startSec;
          }
        } else if (t >= duration - 0.02 && !element.paused) element.currentTime = offset;
        setTime(Math.max(0, Math.min(duration, t)));
      }
      frameId = requestAnimationFrame(tick);
    };
    frameId = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(frameId);
  }, [offset, duration]);

  const seek = (t: number) => {
    const element = video.current;
    if (element) element.currentTime = offset + Math.max(0, Math.min(duration - 0.05, t));
  };
  const toggle = () => {
    const element = video.current;
    if (!element) return;
    if (element.paused) void element.play().catch(() => undefined); else element.pause();
  };

  const edits = history?.present ?? null;
  const words = useMemo(() => flatWords(edits?.captions ?? []), [edits]);
  const activeWord = words.findIndex((w) => time >= w.startSec && time < w.endSec);
  const canEdit = permissions.includes('clip.edit');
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
  // Dragging a trim handle: the edge moves by `deltaSec`, within the recording the editor can reach and the
  // lengths clips allow.
  const trimBy = (edge: 'start' | 'end', deltaSec: number, key: string) => setTrim((p) => {
    const min = source?.minSec ?? 3;
    const max = source?.maxSec ?? 180;
    const earliest = Math.min(source?.earliestSec ?? p.trim.startSec, p.trim.startSec);
    const latest = Math.max(source?.latestSec ?? p.trim.endSec, p.trim.endSec);
    const r = (v: number) => Math.round(v * 100) / 100;
    if (edge === 'start') {
      const startSec = Math.min(p.trim.endSec - min, Math.max(earliest, p.trim.endSec - max, p.trim.startSec + deltaSec));
      return { startSec: r(startSec), endSec: p.trim.endSec };
    }
    const endSec = Math.max(p.trim.startSec + min, Math.min(latest, p.trim.startSec + max, p.trim.endSec + deltaSec));
    return { startSec: p.trim.startSec, endSec: r(endSec) };
  }, key);
  const draftKey = draftBody ? JSON.stringify(draftBody) : '';

  // Changes to the same setting within a moment (dragging a slider) count as one change for undo.
  const lastChange = useRef<{ key: string; at: number } | null>(null);
  const apply = useCallback((change: (present: Edits) => Edits, key?: string) => {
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
    if (!res.ok || !res.json.data) return typeof res.json.error === 'string' ? res.json.error : 'The style could not be saved.';
    const saved = res.json.data;
    setPresets((list) => [...list, { id: saved.id, name: saved.name, spec }]);
    apply((p) => ({ ...p, style: { id: saved.id, spec: p.style.spec } }));
    return null;
  };
  const undo = useCallback(() => setHistory((h) => (h && h.past.length
    ? { past: h.past.slice(0, -1), present: h.past.at(-1)!, future: [h.present, ...h.future] } : h)), []);
  const redo = useCallback(() => setHistory((h) => (h && h.future.length
    ? { past: [...h.past, h.present], present: h.future[0]!, future: h.future.slice(1) } : h)), []);
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      const target = e.target as HTMLElement | null;
      const typing = !!target && (['INPUT', 'TEXTAREA', 'SELECT'].includes(target.tagName) || target.isContentEditable);
      // Space plays or pauses; J, K and L step back, pause and play (anywhere but in a text field).
      if (!typing && !e.ctrlKey && !e.metaKey && !e.altKey) {
        const element = video.current;
        const key = e.key.toLowerCase();
        if (e.key === ' ') { e.preventDefault(); if (element) { if (element.paused) void element.play().catch(() => undefined); else element.pause(); } }
        if (key === 'k') element?.pause();
        if (key === 'l') void element?.play().catch(() => undefined);
        if (key === 'j' && element) element.currentTime = Math.max(0, element.currentTime - 2);
      }
      if (!(e.ctrlKey || e.metaKey) || typing) return;
      if (e.key.toLowerCase() === 'z' && !e.shiftKey) { e.preventDefault(); undo(); }
      if ((e.key.toLowerCase() === 'z' && e.shiftKey) || e.key.toLowerCase() === 'y') { e.preventDefault(); redo(); }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [undo, redo]);

  // The preview's layers for these edits, built by the server like the export (debounced while editing).
  const previewed = useRef(false);
  useEffect(() => {
    if (!token || !draftBody) return;
    let cancelled = false;
    const timer = setTimeout(() => {
      void apiRequest<EditorCaptions>(`/api/v1/clips/${id}/editor/preview`, { token, method: 'POST', body: draftBody })
        .then((caps) => { if (!cancelled && caps.ok && caps.json.data) { previewed.current = true; setCaptions(caps.json.data); } });
    }, previewed.current ? 300 : 0);
    return () => { cancelled = true; clearTimeout(timer); };
    // eslint-disable-next-line react-hooks/exhaustive-deps -- refetch when the edits change, not when the result arrives
  }, [id, token, draftKey]);

  // Autosave: the edits as a draft on the clip, or no draft once they match the current version again.
  const firstSave = useRef(true);
  useEffect(() => {
    if (!token || !data || !edits || !permissions.includes('clip.edit')) return;
    if (firstSave.current) { firstSave.current = false; return; }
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
    if (!token || !data || !edits || !draftBody) return;
    if (captionsEdited && !draftBody.captions?.length) {
      setExporting({ state: 'failed', message: 'Keep at least one caption, or show a hidden word again.' });
      return;
    }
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
      setExporting({ state: 'failed', message: typeof res.json.error === 'string' ? res.json.error : 'The clip could not be exported. Try again.' });
      return;
    }
    setExporting({ state: 'running', version: res.json.data.version.version });
  };
  // While a version is being made: check on it until it is done, then open it (the draft is no longer needed).
  useEffect(() => {
    if (exporting.state !== 'running' || !token) return;
    const timer = setInterval(() => {
      void apiRequest<{ versions: { version: number; renderStatus: string; errorMessage?: string | null }[] }>(`/api/v1/clips/${id}/versions`, { token })
        .then(async (res) => {
          const row = res.json.data?.versions.find((v) => v.version === exporting.version);
          if (row?.renderStatus === 'COMPLETED') {
            clearInterval(timer);
            await apiRequest(`/api/v1/clips/${id}/draft`, { token, method: 'DELETE' });
            setExporting({ state: 'idle' });
            setComparing(exporting.version);
            firstSave.current = true;
            previewed.current = false;
            setCaptions(null);
            void load();
          } else if (row?.renderStatus === 'FAILED') {
            clearInterval(timer);
            setExporting({ state: 'failed', message: friendlyError(row.errorMessage, 'The export failed. Your edits are kept; try again.') });
          }
        });
    }, 2000);
    return () => clearInterval(timer);
  }, [exporting, id, token, load]);

  // The export's shape; the window over the 16:9 source follows the speaker's close-up, else shows the whole scene.
  // 16:9 shows the recording as it is: no window.
  const shape = frameSizeOf(edits?.format);
  const landscape = shape.width > shape.height;
  // Speaker close-ups are timed from the current version's start; with a new start they move with it.
  const shift = original.startSec - trim.startSec;
  // Manual framing replaces the speaker close-ups, as in the render.
  const manual = edits?.reframe && edits.layout === 'CENTER_CROP_9_16' && !landscape ? edits.reframe : null;
  const shots = useMemo(() => (manual ? [manualShot(manual.points, duration)] : (data?.shots ?? []).map((s) => ({
    ...s, start: s.start + shift, end: s.end + shift, ...(s.path ? { path: s.path.map(([t, c]) => [t + shift, c] as [number, number]) } : {}),
  }))), [data, shift, manual, duration]);
  const center = media && !landscape ? shotCenter(shots, time) : null;
  const frameWidth = frameBoxWidth;
  const sourceWidth = (frameHeight * 16) / 9;
  keptParts.current = captions?.keptParts ?? null;
  const layerTime = finishedTime(time, captions?.keptParts ?? null, captions?.blendSec ?? 0);
  const shot = captions?.zoomShots?.find((s) => layerTime >= s.startSec && layerTime < s.endSec);
  const zoom = shot ? shot.zoom
    : captions?.punchIns.some((p) => layerTime >= p.startSec && layerTime <= p.endSec) ? captions.zoom : 1;
  const left = center === null ? 0 : Math.min(0, Math.max(frameWidth - sourceWidth, frameWidth / 2 - center * sourceWidth));

  if (state === 'loading') {
    return <div className="flex h-screen items-center justify-center bg-background text-sm text-muted-foreground"><Loader2 className="mr-2 h-4 w-4 animate-spin" /> Preparing the editor…</div>;
  }
  if (state === 'error' || !data || !clip) {
    return (
      <div className="flex h-screen flex-col items-center justify-center gap-3 bg-background text-sm">
        <p>The editor could not be opened.</p>
        <Button variant="outline" onClick={() => void load()}>Retry</Button>
      </div>
    );
  }


  return (
    <div className="flex h-screen flex-col bg-background text-foreground">
      <header className="flex h-14 shrink-0 items-center justify-between gap-3 border-b border-border px-4">
        <div className="flex min-w-0 items-center gap-3">
          <Link href={returnTo ?? `/clips/${clip.id}`} className="rounded-md p-1.5 text-muted-foreground hover:bg-secondary hover:text-foreground" aria-label={returnTo ? 'Back to the review queue' : 'Back to the clip'}>
            <ArrowLeft className="h-4 w-4" />
          </Link>
          <h1 className="truncate font-display text-sm font-semibold">{data.spec.title ?? clip.title}</h1>
          <span className="hidden shrink-0 text-xs text-muted-foreground sm:inline">Version {clip.currentVersion}</span>
        </div>
        {permissions.includes('clip.edit') ? (
          <div className="flex shrink-0 items-center gap-1 sm:gap-2">
            <span className="hidden text-xs text-muted-foreground md:inline" aria-live="polite">
              {exporting.state === 'running' ? `Making version ${exporting.version}… about half a minute`
                : exporting.state === 'failed' ? exporting.message
                  : saved === 'saving' ? 'Saving…' : saved === 'failed' ? 'Your edits could not be saved' : changed ? 'Edits saved as a draft' : ''}
            </span>
            {/* Discard sits away from Export (undo and redo between them), so a slip does not throw edits away. */}
            <Button size="sm" variant="ghost" disabled={!changed || exporting.state === 'running'}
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
            <Button size="icon" variant="ghost" onClick={undo} disabled={!history?.past.length} aria-label="Undo"><Undo2 className="h-4 w-4" /></Button>
            <Button size="icon" variant="ghost" onClick={redo} disabled={!history?.future.length} aria-label="Redo"><Redo2 className="h-4 w-4" /></Button>
            <Button size="sm" disabled={!changed || exporting.state === 'running'} onClick={() => void exportClip()}>
              {exporting.state === 'running'
                ? <><Loader2 className="mr-1 h-3.5 w-3.5 animate-spin" />Exporting <span className="ml-1 font-mono tabular-nums">{Math.floor(exportSec / 60)}:{String(exportSec % 60).padStart(2, '0')}</span></>
                : <>Export<span className="hidden sm:inline">&nbsp;clip</span></>}
            </Button>
          </div>
        ) : (
          <p className="hidden text-xs text-muted-foreground md:block">You can watch this clip; editing needs the editor role.</p>
        )}
      </header>
      {/* The same save and export status, on its own line where the header has no room for it. */}
      {(exporting.state !== 'idle' || saved === 'saving' || saved === 'failed') && (
        <p role="status" className={`flex items-center gap-2 border-b border-border px-4 py-1.5 text-xs md:hidden ${exporting.state === 'failed' || saved === 'failed' ? 'text-destructive' : 'text-muted-foreground'}`}>
          {exporting.state === 'running' && <Loader2 className="h-3 w-3 animate-spin" />}
          {exporting.state === 'running' ? `Making version ${exporting.version}… about half a minute`
            : exporting.state === 'failed' ? exporting.message
              : saved === 'saving' ? 'Saving…' : 'Your edits could not be saved'}
        </p>
      )}

      {sheet && <button type="button" aria-label="Close the panel" onClick={() => setSheet(null)} className="fixed inset-0 z-30 bg-black/50 lg:hidden" />}
      <div className="grid min-h-0 flex-1 grid-cols-1 lg:grid-cols-[18rem_minmax(0,1fr)_16rem]">
        <aside aria-label="Transcript and source" className={`${sheet === 'transcript' ? 'fixed inset-x-0 bottom-0 z-40 flex h-[65vh] rounded-t-2xl border-t border-border bg-card shadow-2xl' : 'hidden'} min-h-0 flex-col lg:border-r lg:border-border lg:static lg:z-auto lg:flex lg:h-auto lg:rounded-none lg:border-t-0 lg:bg-transparent lg:shadow-none`}>
          <SheetHeader title="Transcript" onClose={() => setSheet(null)} />
          <div className="flex border-b border-border text-sm font-semibold" role="tablist">
            {(['transcript', 'source'] as const).map((name) => (
              <button key={name} type="button" role="tab" aria-selected={tab === name} onClick={() => setTab(name)}
                className={`flex-1 px-4 py-3 ${tab === name ? 'border-b-2 border-primary' : 'text-muted-foreground hover:text-foreground'}`}>
                {name === 'transcript' ? 'Transcript' : 'Full source'}
              </button>
            ))}
          </div>
          {tab === 'source' && (
            <SourcePanel source={source} trim={trim} original={original} editable={canEdit && !!media} onTrim={setTrim}
              onSeek={(sec) => seek(sec - trim.startSec)} />
          )}
          {data.draft?.stale && (
            <p className="border-b border-border px-4 py-2 text-xs text-muted-foreground">
              These edits were made on version {data.draft.baseVersion}; the clip has a newer version now. Check them, or discard them.
            </p>
          )}
          {tab === 'source' ? null : words.length ? (
            <TranscriptPanel words={words} cuts={edits?.cuts ?? []} active={activeWord} editable={editable} fixable={fixable} onSeek={seek}
              onCut={cut} onRestore={restore} onHide={hide} onEditText={fixWord} />
          ) : (
            <div className="min-h-0 flex-1 overflow-y-auto px-4 py-3 text-sm leading-7">
              <p className="text-muted-foreground">{clip.transcript}</p>
              <p className="mt-3 text-xs text-muted-foreground">Word timings appear here once this clip has been made again; editing by text needs them.</p>
            </div>
          )}
        </aside>

        <main className="flex min-h-0 flex-col items-center justify-center gap-3 p-4">
          <div ref={frame} className={`relative touch-none select-none overflow-hidden rounded-xl bg-black ${landscape ? 'w-full' : 'h-full min-h-[320px]'} ${manual && canEdit ? 'cursor-ew-resize' : ''}`}
            // The box takes the export's shape and fits the space: by height for tall shapes, by width for 16:9.
            style={{ aspectRatio: `${shape.width} / ${shape.height}`, maxHeight: '70vh', maxWidth: `min(100%, ${(70 * shape.width) / shape.height}vh)` }}
            onPointerDown={(e) => {
              if (!canEdit || !edits) return;
              const handle = (e.target as HTMLElement).closest<HTMLElement>('[data-text-id]');
              const box = handle ? edits.texts.find((b) => b.id === handle.dataset.textId) : undefined;
              if (box) {
                setSelectedText(box.id);
                drag.current = { kind: 'text', id: box.id, x0: e.clientX, y0: e.clientY, from: [box.x, box.y] };
              } else if (manual) {
                drag.current = { kind: 'frame', x0: e.clientX, y0: e.clientY, from: [center ?? 0.5, 0] };
              } else return;
              e.currentTarget.setPointerCapture(e.pointerId);
            }}
            onPointerMove={(e) => {
              const d = drag.current;
              if (!d) return;
              const dx = e.clientX - d.x0;
              const dy = e.clientY - d.y0;
              if (d.kind === 'frame') {
                // Dragging the picture right moves the window left over the recording.
                const centerX = Math.round(Math.min(1, Math.max(0, d.from[0] - dx / sourceWidth)) * 1000) / 1000;
                apply((p) => ({ ...p, reframe: withPoint(p.reframe ?? { points: [] }, { t: Math.round(time * 10) / 10, centerX }) }), 'reframe.drag');
              } else {
                const x = Math.round(Math.min(shape.width, Math.max(0, d.from[0] + (dx * shape.width) / frameWidth)));
                const y = Math.round(Math.min(shape.height, Math.max(0, d.from[1] + (dy * shape.height) / frameHeight)));
                apply((p) => ({ ...p, texts: p.texts.map((b) => (b.id === d.id ? { ...b, x, y } : b)) }), `text.${d.id}.drag`);
              }
            }}
            onPointerUp={() => { drag.current = null; }}
            onPointerCancel={() => { drag.current = null; }}>
            {media ? (
              // The style's punch-ins zoom the framed picture from its centre, under the captions (zoompan in the render).
              <div className="absolute inset-0" style={zoom === 1 ? undefined : { transform: `scale(${zoom})`, ...(shot ? { transformOrigin: `50% ${rhythmOriginY(zoom, shot.focusY) * 100}%` } : {}) }}>
                <video ref={video} src={media.proxyUrl} muted={muted} playsInline preload="auto" crossOrigin={corsVideo ? 'anonymous' : undefined}
                  onError={() => { if (corsVideo) { setCorsVideo(false); setColourOff(true); } }}
                  onLoadedMetadata={() => seek(0)} onPlay={() => setPlaying(true)} onPause={() => setPlaying(false)}
                  className={center === null ? 'absolute inset-0 h-full w-full object-contain' : 'absolute top-0 h-full max-w-none'}
                  style={center === null ? undefined : { width: sourceWidth, left }} />
                {/* The style's colour (before the zoom, under the captions, as in the render). */}
                {captions?.colour && !colourOff && corsVideo && <GradedVideo video={video} clipId={clip.id} token={token} color={edits?.style.spec?.color ?? null} onUnavailable={stopColour} />}
                {captions?.colour?.vignetteAngle ? <Vignette angle={captions.colour.vignetteAngle} /> : null}
              </div>
            ) : fallbackUrl ? (
              <video ref={video} src={fallbackUrl} muted={muted} playsInline preload="auto" className="absolute inset-0 h-full w-full object-cover"
                onPlay={() => setPlaying(true)} onPause={() => setPlaying(false)} />
            ) : (
              <p className="absolute inset-0 flex items-center justify-center p-6 text-center text-xs text-white/70">No video for this clip yet.</p>
            )}
            {/* The fallback video is the current version, which already has its captions burnt in. */}
            {media && captions && <CaptionLayer ass={captions.ass} overlayAss={captions.overlayAss} exact={captions.exact} time={layerTime} cueTime={time} cues={edits ? exportCaptions(edits.captions) : []}
              stickers={captions.stickers} progressBar={captions.progressBar} frame={captions.frame ?? shape} />}
            {/* Paused: the export's own frame at this moment, made on the server. */}
            {media && <ExactFrame clipId={clip.id} token={token} time={time} playing={playing} draft={changed ? draftBody : null} />}
            {/* Text boxes showing now, as handles to drag into place (libass draws the words themselves). */}
            {media && canEdit && edits?.texts.filter((box) => !box.hidden && time >= box.startSec && time <= box.endSec).map((box) => (
              <div key={box.id} data-text-id={box.id} title="Drag to move"
                className={`absolute h-[7%] w-[40%] -translate-x-1/2 -translate-y-1/2 cursor-move rounded border-2 border-dashed ${selectedText === box.id ? 'border-primary' : 'border-white/50'}`}
                style={{ left: `${(Math.min(box.x, shape.width) / shape.width) * 100}%`, top: `${(Math.min(box.y, shape.height) / shape.height) * 100}%` }} />
            ))}
          </div>
          {media && captions?.notes.map((note) => <p key={note} className="max-w-sm text-center text-xs text-muted-foreground">{note}</p>)}
          {!media && fallbackUrl && (data?.mediaPending
            ? <p className="flex items-center gap-1.5 text-xs text-muted-foreground"><Loader2 className="h-3 w-3 animate-spin" aria-hidden="true" /> Loading the full recording for trimming and the live preview. The first time takes about a minute.</p>
            : <p className="text-xs text-muted-foreground">Showing the current version: the original recording is not available for this clip.</p>)}
          <div className="flex items-center gap-3">
            <Button size="icon" variant="secondary" onClick={toggle} aria-label={playing ? 'Pause' : 'Play'}>
              {playing ? <Pause className="h-4 w-4" /> : <Play className="h-4 w-4" />}
            </Button>
            <span className="font-mono text-xs tabular-nums text-muted-foreground">{clock(time)} / {clock(duration)}</span>
            <Button size="icon" variant="ghost" onClick={() => setMuted(!muted)} aria-label={muted ? 'Sound on' : 'Sound off'}>
              {muted ? <VolumeX className="h-4 w-4" /> : <Volume2 className="h-4 w-4" />}
            </Button>
          </div>
        </main>

        <aside aria-label="Style, layout and text" className={`${sheet === 'tools' ? 'fixed inset-x-0 bottom-0 z-40 flex h-[65vh] rounded-t-2xl border-t border-border bg-card shadow-2xl' : 'hidden'} min-h-0 flex-col lg:border-l lg:border-border lg:static lg:z-auto lg:flex lg:h-auto lg:rounded-none lg:border-t-0 lg:bg-transparent lg:shadow-none`}>
          <SheetHeader title="Style, layout and text" onClose={() => setSheet(null)} />
          <p className="border-b border-border px-3 py-2 font-mono text-xs tabular-nums text-muted-foreground">{duration.toFixed(1)} s</p>
          {edits && (
            <ToolRail style={edits.style} presets={presets} editable={canEdit} onChange={tryStyle} onSave={saveStyle} music={music}
              crop={<CropPanel format={edits.format} onFormat={(format) => apply((p) => ({ ...p, format }), 'format')}
                layout={edits.layout} onLayout={(layout) => apply((p) => ({ ...p, layout }), 'layout')}
                reframe={edits.reframe} onReframe={(reframe, key) => apply((p) => ({ ...p, reframe }), key)}
                time={time} center={center ?? 0.5} editable={canEdit} />}
              text={<TextPanel texts={edits.texts} onTexts={(texts, key) => apply((p) => ({ ...p, texts }), key)} selected={selectedText}
                onSelect={setSelectedText} time={time} durationSec={duration} editable={canEdit} />} />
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
        <Timeline duration={duration} time={time} onSeek={seek} media={media} offset={offset}
          words={words} activeWord={activeWord} cuts={edits?.cuts ?? []} splits={edits?.splits ?? []}
          onSplit={() => apply((p) => ({ ...p, splits: [...p.splits, snapToPause(time, words)].sort((a, b) => a - b) }))}
          onSegment={(segment) => apply((p) => (segment.cut ? { ...p, cuts: removeCut(p.cuts, segment) } : withCut(p, segment)))}
          texts={edits?.texts ?? []} selectedText={selectedText} onSelectText={setSelectedText}
          onTextTime={(textId, startSec, endSec, key) => apply((p) => ({ ...p, texts: p.texts.map((b) => (b.id === textId ? { ...b, startSec, endSec } : b)) }), key)}
          stickers={(captions?.stickers ?? []).map((st) => clipTimeOf(st.atSec, captions?.keptParts ?? null, captions?.blendSec ?? 0))}
          zooms={[...(captions?.punchIns ?? []), ...(captions?.zoomShots ?? []).filter((z) => z.zoom > 1)].map((z) => ({
            startSec: clipTimeOf(z.startSec, captions?.keptParts ?? null, captions?.blendSec ?? 0),
            endSec: clipTimeOf(z.endSec, captions?.keptParts ?? null, captions?.blendSec ?? 0),
          }))}
          music={!!edits?.style.spec?.audio.musicTrackId} onTrim={trimBy} editable={canEdit && !!media} />
      </footer>
      {comparing !== null && <CompareVersions key={comparing} clipId={clip.id} token={token} current={comparing} onClose={() => setComparing(null)}
        done={{ href: returnTo ?? `/clips/${clip.id}`, label: returnTo ? 'Back to review' : 'Review and post' }} />}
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
