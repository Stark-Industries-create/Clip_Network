'use client';

import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import Link from 'next/link';
import { useParams } from 'next/navigation';
import { ArrowLeft, Loader2, Pause, Play, Volume2, VolumeX } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { useAuth } from '@/components/providers/AuthProvider';
import { apiRequest } from '@/lib/saas-types';
import { CaptionLayer, type ProgressBar, type Sticker } from '@/components/editor/CaptionLayer';
import { ExactFrame } from '@/components/editor/ExactFrame';

interface Word { startSec: number; endSec: number; text: string }
interface Cue { startSec: number; endSec: number; text: string; speaker?: string; words?: Word[] }
interface Shot { start: number; end: number; center: number; path?: [number, number][] }
interface Media {
  startSec: number; durationSec: number; proxyUrl: string; spriteUrl: string;
  spriteCount: number; thumbWidth: number; peaks: number[]; peakStepSec: number;
}
interface EditorData {
  clip: { id: string; title: string; startSec: number; endSec: number; durationSec: number; currentVersion: number; layout: string; transcript: string };
  spec: { baseVersion: number; title?: string; layout?: string; style?: { id: string | null } };
  draft: { baseVersion: number; updatedAt: string; stale: boolean } | null;
  captions: Cue[] | null;
  shots: Shot[];
  media: Media | null;
}
/** The captions file the export burns in (clip seconds), and whether anything could still change it. */
interface EditorCaptions {
  ass: string; exact: boolean; notes: string[]; stickers: Sticker[];
  overlayAss: string | null; progressBar: ProgressBar | null; punchIns: { startSec: number; endSec: number }[]; zoom: number;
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

/**
 * Full-screen clip editor (M9.1): the clip's transcript, a 9:16 preview that follows the same speaker
 * framing as the render, and a timeline with the filmstrip, waveform and words. Editing tools come in the
 * next steps; exporting still goes through "Make new version" on the clip page.
 */
export default function ClipEditorPage() {
  const { id } = useParams<{ id: string }>();
  const { token, permissions } = useAuth();
  const [data, setData] = useState<EditorData | null>(null);
  const [state, setState] = useState<'loading' | 'ready' | 'error'>('loading');
  const [fallbackUrl, setFallbackUrl] = useState<string | null>(null);
  const [captions, setCaptions] = useState<EditorCaptions | null>(null);
  const [time, setTime] = useState(0);
  const [playing, setPlaying] = useState(false);
  const [muted, setMuted] = useState(false);
  const video = useRef<HTMLVideoElement>(null);
  const frame = useRef<HTMLDivElement>(null);
  const [frameHeight, setFrameHeight] = useState(640);

  const load = useCallback(async () => {
    if (!token) return;
    setState('loading');
    const res = await apiRequest<EditorData>(`/api/v1/clips/${id}/editor`, { token });
    if (!res.ok || !res.json.data) { setState('error'); return; }
    setData(res.json.data);
    void apiRequest<EditorCaptions>(`/api/v1/clips/${id}/editor/captions`, { token })
      .then((caps) => setCaptions(caps.ok ? caps.json.data ?? null : null));
    if (!res.json.data.media) {
      const media = await apiRequest<{ signedUrl: string | null }>(`/api/v1/clips/${id}/media-url`, { token });
      setFallbackUrl(media.ok ? media.json.data?.signedUrl ?? null : null);
    }
    setState('ready');
  }, [id, token]);
  useEffect(() => { void load(); }, [load]);

  useEffect(() => {
    const element = frame.current;
    if (!element) return;
    const observer = new ResizeObserver(() => setFrameHeight(element.clientHeight));
    observer.observe(element);
    return () => observer.disconnect();
  }, [state]);

  const clip = data?.clip;
  const media = data?.media ?? null;
  const duration = clip ? clip.endSec - clip.startSec : 0;
  // Proxy time <-> clip time. The fallback (the current version) already starts at the clip's start.
  const offset = media && clip ? clip.startSec - media.startSec : 0;

  // Keep playback inside the clip (looping) and the clock in clip time.
  useEffect(() => {
    let frameId = 0;
    const tick = () => {
      const element = video.current;
      if (element) {
        const t = element.currentTime - offset;
        if (t >= duration - 0.02 && !element.paused) element.currentTime = offset;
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

  const words = useMemo(() => (data?.captions ?? []).flatMap((cue) => cue.words?.length
    ? cue.words
    : [{ startSec: cue.startSec, endSec: cue.endSec, text: cue.text }]), [data]);
  const activeWord = words.findIndex((w) => time >= w.startSec && time < w.endSec);

  // The 9:16 window over the 16:9 source: follow the speaker's close-up, else show the whole scene.
  const center = media ? shotCenter(data?.shots ?? [], time) : null;
  const frameWidth = (frameHeight * 9) / 16;
  const sourceWidth = (frameHeight * 16) / 9;
  const zoom = captions?.punchIns.some((p) => time >= p.startSec && time <= p.endSec) ? captions.zoom : 1;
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

  const thumbs = media ? Math.max(1, Math.round(media.spriteCount * (duration / media.durationSec))) : 0;
  const peaks = media ? media.peaks.slice(Math.floor(offset / media.peakStepSec), Math.ceil((offset + duration) / media.peakStepSec)) : [];

  return (
    <div className="flex h-screen flex-col bg-background text-foreground">
      <header className="flex h-14 shrink-0 items-center justify-between gap-3 border-b border-border px-4">
        <div className="flex min-w-0 items-center gap-3">
          <Link href={`/clips/${clip.id}`} className="rounded-md p-1.5 text-muted-foreground hover:bg-secondary hover:text-foreground" aria-label="Back to the clip">
            <ArrowLeft className="h-4 w-4" />
          </Link>
          <h1 className="truncate font-display text-sm font-semibold">{data.spec.title ?? clip.title}</h1>
          <span className="hidden shrink-0 text-xs text-muted-foreground sm:inline">Version {clip.currentVersion}</span>
        </div>
        <p className="hidden text-xs text-muted-foreground md:block">
          {permissions.includes('clip.edit') ? 'Editing tools are on the way. To change this clip now, use "Make new version" on the clip page.' : 'You can watch this clip; editing needs the editor role.'}
        </p>
      </header>

      <div className="grid min-h-0 flex-1 grid-cols-1 lg:grid-cols-[18rem_minmax(0,1fr)_16rem]">
        <aside className="hidden min-h-0 flex-col border-r border-border lg:flex">
          <h2 className="border-b border-border px-4 py-3 text-sm font-semibold">Transcript</h2>
          <div className="min-h-0 flex-1 overflow-y-auto px-4 py-3 text-sm leading-7">
            {words.length ? (
              <p>
                {words.map((w, i) => (
                  <React.Fragment key={i}>
                    <button type="button" onClick={() => seek(w.startSec)}
                      className={`rounded px-0.5 transition-colors ${i === activeWord ? 'bg-primary text-primary-foreground' : 'hover:bg-secondary'}`}>
                      {w.text}
                    </button>{' '}
                  </React.Fragment>
                ))}
              </p>
            ) : (
              <>
                <p className="text-muted-foreground">{clip.transcript}</p>
                <p className="mt-3 text-xs text-muted-foreground">Word timings appear here once this clip has been rendered again.</p>
              </>
            )}
          </div>
        </aside>

        <main className="flex min-h-0 flex-col items-center justify-center gap-3 p-4">
          <div ref={frame} className="relative h-full max-h-[70vh] min-h-[320px] overflow-hidden rounded-xl bg-black" style={{ aspectRatio: '9 / 16' }}>
            {media ? (
              // The style's punch-ins zoom the framed picture from its centre, under the captions (zoompan in the render).
              <div className="absolute inset-0" style={zoom === 1 ? undefined : { transform: `scale(${zoom})` }}>
                <video ref={video} src={media.proxyUrl} muted={muted} playsInline preload="auto"
                  onLoadedMetadata={() => seek(0)} onPlay={() => setPlaying(true)} onPause={() => setPlaying(false)}
                  className={center === null ? 'absolute inset-0 h-full w-full object-contain' : 'absolute top-0 h-full max-w-none'}
                  style={center === null ? undefined : { width: sourceWidth, left }} />
              </div>
            ) : fallbackUrl ? (
              <video ref={video} src={fallbackUrl} muted={muted} playsInline preload="auto" className="absolute inset-0 h-full w-full object-cover"
                onPlay={() => setPlaying(true)} onPause={() => setPlaying(false)} />
            ) : (
              <p className="absolute inset-0 flex items-center justify-center p-6 text-center text-xs text-white/70">No video for this clip yet.</p>
            )}
            {/* The fallback video is the current version, which already has its captions burnt in. */}
            {media && captions && <CaptionLayer ass={captions.ass} overlayAss={captions.overlayAss} exact={captions.exact} time={time} cues={data.captions ?? []}
              stickers={captions.stickers} progressBar={captions.progressBar} />}
            {/* Paused: the export's own frame at this moment, made on the server. */}
            {media && <ExactFrame clipId={clip.id} token={token} time={time} playing={playing} />}
          </div>
          {media && captions?.notes.map((note) => <p key={note} className="max-w-sm text-center text-xs text-muted-foreground">{note}</p>)}
          {!media && fallbackUrl && <p className="text-xs text-muted-foreground">Showing the current version: the original recording is not available for this clip.</p>}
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

        <aside className="hidden border-l border-border p-4 text-xs lg:block">
          <h2 className="mb-3 text-sm font-semibold">This clip</h2>
          <dl className="space-y-2">
            <div className="flex justify-between gap-2"><dt className="text-muted-foreground">Length</dt><dd>{duration.toFixed(1)} s</dd></div>
            <div className="flex justify-between gap-2"><dt className="text-muted-foreground">Speaker close-ups</dt><dd>{data.shots.length}</dd></div>
            <div className="flex justify-between gap-2"><dt className="text-muted-foreground">Timed words</dt><dd>{words.length || 'Not yet'}</dd></div>
            <div className="flex justify-between gap-2"><dt className="text-muted-foreground">Saved draft</dt><dd>{data.draft ? 'Yes' : 'None'}</dd></div>
          </dl>
        </aside>
      </div>

      <footer className="shrink-0 border-t border-border px-4 py-3">
        <div className="relative cursor-pointer select-none space-y-1" role="slider" tabIndex={0} aria-label="Timeline"
          aria-valuemin={0} aria-valuemax={Math.round(duration)} aria-valuenow={Math.round(time)}
          onClick={(e) => { const box = e.currentTarget.getBoundingClientRect(); seek(((e.clientX - box.left) / box.width) * duration); }}
          onKeyDown={(e) => { if (e.key === 'ArrowRight') seek(time + 1); if (e.key === 'ArrowLeft') seek(time - 1); if (e.key === ' ') { e.preventDefault(); toggle(); } }}>
          {media && (
            <div className="h-12 overflow-hidden rounded-md bg-muted" aria-hidden
              style={{
                backgroundImage: `url(${media.spriteUrl})`,
                backgroundSize: `${(media.spriteCount / thumbs) * 100}% 100%`,
                backgroundPosition: `${media.spriteCount > thumbs ? ((offset / media.durationSec) * media.spriteCount / (media.spriteCount - thumbs)) * 100 : 0}% 0`,
              }} />
          )}
          <div className="flex h-6 items-end gap-px" aria-hidden>
            {peaks.map((p, i) => <span key={i} className="flex-1 rounded-sm bg-primary/60" style={{ height: `${Math.max(4, p * 100)}%` }} />)}
          </div>
          <div className="relative h-5 overflow-hidden rounded bg-secondary/60" aria-hidden>
            {words.map((w, i) => (
              <span key={i} className={`absolute bottom-0.5 top-0.5 rounded-sm ${i === activeWord ? 'bg-primary' : 'bg-foreground/25'}`}
                style={{ left: `${(w.startSec / duration) * 100}%`, width: `${Math.max(0.2, ((w.endSec - w.startSec) / duration) * 100)}%` }} />
            ))}
          </div>
          <span className="pointer-events-none absolute -top-1 bottom-0 w-0.5 bg-primary" style={{ left: `${(time / Math.max(0.01, duration)) * 100}%` }} aria-hidden />
        </div>
      </footer>
    </div>
  );
}
