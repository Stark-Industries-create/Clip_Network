'use client';

import * as React from 'react';
import { ChevronLeft, ChevronRight, Pause, Play, Volume2, VolumeX } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { timecode } from '@/components/momentum/SessionReel';
import type { ClipListItem } from '@/lib/saas-types';
import { aspectOf, isLandscapeFormat } from '@/lib/formats';
import { cn } from '@/lib/utils';
import { plateText } from './review-ui';

export { plateText } from './review-ui';

export interface StagePlayerHandle { toggle(): void; toggleMute(): void; seek(deltaSec: number): void }

export interface StagePlayerProps {
  clip: ClipListItem; url: string | null; urlState: 'loading' | 'ready' | 'none';
  nextUrl: string | null; muted: boolean; onMutedChange(m: boolean): void;
  autoplay: boolean; size: 'stage' | 'mobile';
  /** Phone control row only: the Previous and Next clip buttons. Optional, so the stage size needs neither. */
  onPrevious?(): void;
  onNext?(): void;
  /**
   * The video could not load its source (most often a signed link that expired while the clip sat paused). The
   * page fetches a new link and passes it in as `url`; the player then picks up where it was.
   */
  onMediaError?(): void;
}

/** True when the reviewer asked for less motion or less data: the clip then waits for Play instead of starting. */
export function prefersQuietPlayback(): boolean {
  if (typeof window === 'undefined') return false;
  const saveData = Boolean((navigator as Navigator & { connection?: { saveData?: boolean } }).connection?.saveData);
  return saveData || Boolean(window.matchMedia?.('(prefers-reduced-motion: reduce)').matches);
}

/**
 * The same as state, for what is drawn (the big Play button). It starts false on the server and settles after
 * mount, and follows a change of the motion setting.
 */
export function useQuietPlayback(): boolean {
  const [quiet, setQuiet] = React.useState(false);
  React.useEffect(() => {
    const media = window.matchMedia?.('(prefers-reduced-motion: reduce)');
    const update = () => setQuiet(prefersQuietPlayback());
    update();
    media?.addEventListener?.('change', update);
    return () => media?.removeEventListener?.('change', update);
  }, []);
  return quiet;
}

/**
 * The clip under review, large and in its own shape. It starts muted on its own (unless motion or data saving is
 * on), so the reviewer sees the moment without a click. Captions are burned in, so nothing is drawn over the video.
 * Only one video ever plays: on a new clip the old source is paused and unloaded before the new one starts, and
 * the next clip warms in a hidden element that only reads its first bytes.
 */
export const StagePlayer = React.forwardRef<StagePlayerHandle, StagePlayerProps>(function StagePlayer(
  { clip, url, urlState, nextUrl, muted, onMutedChange, autoplay, size, onPrevious, onNext, onMediaError }, ref,
) {
  const videoRef = React.useRef<HTMLVideoElement>(null);
  // Where the clip was, and whether it was playing, when its link failed: the new link resumes from there instead
  // of starting the clip over. Cleared when the clip changes, so another clip never inherits it.
  const resume = React.useRef<{ clipId: string; at: number; playing: boolean } | null>(null);
  const quiet = useQuietPlayback();
  const startsAlone = autoplay && !quiet;
  const [playing, setPlaying] = React.useState(false);
  const [time, setTime] = React.useState(0);
  const [length, setLength] = React.useState(clip.durationSec || 0);
  const plate = plateText(clip, urlState);
  const playable = Boolean(url) && !plate;

  // The source is set by hand rather than through the src prop: React would swap it without stopping the old
  // stream first, and two clips could briefly play over each other.
  React.useEffect(() => {
    const video = videoRef.current;
    if (!video) return;
    video.pause();
    setPlaying(false);
    setTime(0);
    if (url && playable) {
      video.src = url;
      video.load();
      const back = resume.current?.clipId === clip.id ? resume.current : null;
      if (back) {
        if (back.at > 0) {
          video.addEventListener('loadedmetadata', () => { video.currentTime = back.at; setTime(back.at); }, { once: true });
        }
        if (back.playing) void video.play().catch(() => undefined);
        resume.current = null;
      } else if (autoplay && !prefersQuietPlayback()) {
        // Read directly here: on the first clip the hook's state has not settled yet, and a reviewer who asked
        // for less motion must never get an autoplay, even once.
        try { performance.mark('review:play'); } catch { /* marks are best effort */ }
        // Browsers refuse autoplay in some states (a background tab); the Play button is still there.
        void video.play().catch(() => undefined);
      }
    } else if (video.hasAttribute('src')) {
      video.removeAttribute('src');
      video.load();
    }
    // autoplay is read when the clip changes; switching it mid-clip does not restart the clip.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [url, playable]);

  React.useEffect(() => { setLength(clip.durationSec || 0); }, [clip.id, clip.durationSec]);
  React.useEffect(() => { if (resume.current && resume.current.clipId !== clip.id) resume.current = null; }, [clip.id]);

  // Leaving the page stops and unloads the stream, so nothing keeps downloading in the background.
  React.useEffect(() => () => {
    const video = videoRef.current;
    if (!video) return;
    video.pause();
    video.removeAttribute('src');
    video.load();
  }, []);

  React.useEffect(() => {
    if (videoRef.current) videoRef.current.muted = muted;
  }, [muted, url]);

  const toggle = React.useCallback(() => {
    const video = videoRef.current;
    if (!video || !playable) return;
    if (video.paused) void video.play().catch(() => undefined);
    else video.pause();
  }, [playable]);
  const toggleMute = React.useCallback(() => onMutedChange(!muted), [muted, onMutedChange]);
  const seek = React.useCallback((deltaSec: number) => {
    const video = videoRef.current;
    if (!video || !playable) return;
    const end = Number.isFinite(video.duration) ? video.duration : length;
    video.currentTime = Math.min(Math.max(0, video.currentTime + deltaSec), end || 0);
  }, [playable, length]);
  React.useImperativeHandle(ref, () => ({ toggle, toggleMute, seek }), [toggle, toggleMute, seek]);

  const landscape = isLandscapeFormat(clip.outputFormat);
  const poster = clip.thumbnailUrl ?? clip.sourceVideo?.thumbnailUrl ?? undefined;
  const box = size === 'mobile'
    ? 'h-[56vh] max-h-[480px] w-full'
    : landscape
      ? 'w-full self-center'
      // Tall clips fit the screen height; the width follows from the clip's own shape.
      : 'mx-auto lg:mx-0 h-[min(60vh,560px)] max-w-full lg:h-[min(max(420px,calc(100vh-400px)),640px)]';
  const progress = length > 0 ? Math.min(100, (time / length) * 100) : 0;
  const clockLine = `${timecode(time)} / ${timecode(length)}`;

  const playButton = (className: string) => (
    <Button type="button" variant="ghost" size="icon" className={className} disabled={!playable}
      aria-label={playing ? 'Pause' : 'Play'} onClick={toggle}>
      {playing ? <Pause className="h-4 w-4" aria-hidden="true" /> : <Play className="h-4 w-4" aria-hidden="true" />}
    </Button>
  );
  const muteButton = (className: string) => (
    <Button type="button" variant="ghost" size="icon" className={className} disabled={!playable}
      aria-label={muted ? 'Turn sound on' : 'Turn sound off'} onClick={toggleMute}>
      {muted ? <VolumeX className="h-4 w-4" aria-hidden="true" /> : <Volume2 className="h-4 w-4" aria-hidden="true" />}
    </Button>
  );

  return (
    <div className={cn('flex min-w-0 flex-col', landscape && size === 'stage' && 'justify-center')}>
      <div className={cn('relative isolate overflow-hidden rounded-lg border border-border bg-black', box)}
        style={size === 'mobile' ? undefined : { aspectRatio: aspectOf(clip.outputFormat) }}>
        <video
          ref={videoRef}
          muted={muted}
          playsInline
          loop={false}
          preload="auto"
          poster={poster}
          className="cn-composited h-full w-full object-contain"
          onPlay={() => setPlaying(true)}
          onPause={() => setPlaying(false)}
          onEnded={() => setPlaying(false)}
          onTimeUpdate={(e) => setTime(e.currentTarget.currentTime)}
          onLoadedMetadata={(e) => { if (Number.isFinite(e.currentTarget.duration)) setLength(e.currentTarget.duration); }}
          onLoadedData={() => { try { performance.mark('review:firstframe'); } catch { /* best effort */ } }}
          onError={(e) => {
            // Only a failure of the clip's own source counts; an element with no source set also fires error.
            const video = e.currentTarget;
            if (!url || !video.getAttribute('src')) return;
            resume.current = { clipId: clip.id, at: video.currentTime || time, playing: playing || !video.paused };
            onMediaError?.();
          }}
        />
        {plate && (
          <span className="pointer-events-none absolute inset-0 flex items-center justify-center">
            <span className="rounded-md bg-background/80 px-2 py-1 font-mono text-xs text-foreground">{plate}</span>
          </span>
        )}
        {/* With autoplay off (less motion or Save-Data) a large Play sits over the still frame until pressed. */}
        {!plate && !startsAlone && !playing && time === 0 && (
          <span className="absolute inset-0 flex items-center justify-center">
            <Button type="button" variant="ghost" aria-label="Play" disabled={!playable} onClick={toggle}
              className="h-14 w-14 rounded-lg bg-background/80 p-0 hover:bg-background">
              <Play className="h-6 w-6" aria-hidden="true" />
            </Button>
          </span>
        )}
      </div>

      {size === 'mobile' ? (
        <div className="mt-1 grid h-11 grid-cols-[44px_44px_1fr_44px_44px] items-center">
          <Button type="button" variant="ghost" size="icon" className="h-11 w-11" aria-label="Previous clip" disabled={!onPrevious} onClick={onPrevious}>
            <ChevronLeft className="h-5 w-5" aria-hidden="true" />
          </Button>
          {playButton('h-11 w-11')}
          <span className="text-center font-mono text-xs tabular-nums text-muted-foreground">{clockLine}</span>
          {muteButton('h-11 w-11')}
          <Button type="button" variant="ghost" size="icon" className="h-11 w-11" aria-label="Next clip" disabled={!onNext} onClick={onNext}>
            <ChevronRight className="h-5 w-5" aria-hidden="true" />
          </Button>
        </div>
      ) : (
        <div className="mt-2 flex h-8 items-center gap-2">
          {playButton('h-8 w-8')}
          {/* A thin foreground scrub, not lime: lime is kept for the one main action on screen. The native range
              input sits invisibly on top, so dragging, arrow keys and screen readers all work as usual. */}
          <div className="relative flex h-8 min-w-0 flex-1 items-center">
            <input
              type="range"
              aria-label="Position in clip"
              min={0}
              max={length || 0}
              step={0.1}
              value={Math.min(time, length || 0)}
              disabled={!playable}
              onChange={(e) => {
                const video = videoRef.current;
                if (video) video.currentTime = Number(e.currentTarget.value);
                setTime(Number(e.currentTarget.value));
              }}
              className="peer absolute inset-0 z-10 h-full w-full cursor-pointer opacity-0 disabled:cursor-default"
            />
            <span aria-hidden="true" className="absolute inset-x-0 h-0.5 bg-border" />
            <span aria-hidden="true" className="absolute left-0 h-0.5 bg-foreground" style={{ width: `${progress}%` }} />
            <span aria-hidden="true"
              className="absolute h-2.5 w-2.5 -translate-x-1/2 rounded-[2px] bg-foreground peer-focus-visible:ring-2 peer-focus-visible:ring-ring peer-disabled:opacity-40"
              style={{ left: `${progress}%` }} />
          </div>
          <span className="shrink-0 font-mono text-xs tabular-nums text-muted-foreground">{clockLine}</span>
          {muteButton('h-8 w-8')}
        </div>
      )}

      {/* The next clip's first bytes, so J shows its first frame quickly. Never visible and never played. */}
      {nextUrl && <video aria-hidden="true" preload="metadata" muted playsInline src={nextUrl} className="hidden" />}
    </div>
  );
});
