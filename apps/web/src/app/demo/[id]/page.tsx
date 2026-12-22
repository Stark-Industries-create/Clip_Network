'use client';

import React, { useEffect, useRef, useState } from 'react';
import Link from 'next/link';
import { useParams } from 'next/navigation';
import { CalendarDays, Lock, Scissors } from 'lucide-react';
import { AppShell } from '@/components/layout/AppShell';
import { Button } from '@/components/ui/button';
import { useAuth } from '@/components/providers/AuthProvider';
import { apiRequest } from '@/lib/saas-types';
import { humanize } from '@/lib/humanize';
import { cn } from '@/lib/utils';
import { Slider } from '@/components/ui/slider';
import { PageStack, Panel } from '@/components/ui/section';
import { Skeleton, SkeletonRegion } from '@/components/ui/skeleton';
import { Input } from '@/components/ui/input';
import { VideoPlayer } from '@/components/ui/video-player';

type DemoClip = {
  id: string; title: string; startSec: number; endSec: number; durationSec: number | null; transcript: string | null;
  layout: string; captionStyle: string; enableSfx: boolean; complianceScore: number | null;
  mediaUrl: string | null; thumbnailUrl: string | null;
};
type DemoProjectDetail = { id: string; title: string; durationSec: number | null; creator: string; platform: string; clips: DemoClip[] };

const PLATFORMS = ['TikTok', 'YouTube Shorts', 'Instagram Reels'];

function clock(sec: number) {
  const s = Math.max(0, Math.round(sec));
  return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`;
}

/**
 * A read-only sample project: vertical playback, the editor's trim controls (played back here, never
 * saved) and a scheduling preview. Nothing on this page changes the sample.
 */
export default function DemoProjectPage() {
  const { id } = useParams<{ id: string }>();
  const { token } = useAuth();
  const [project, setProject] = useState<DemoProjectDetail | null>(null);
  const [missing, setMissing] = useState(false);
  const [active, setActive] = useState(0);
  const [trim, setTrim] = useState<[number, number]>([0, 0]);
  const [platforms, setPlatforms] = useState<string[]>(['TikTok']);
  const video = useRef<HTMLVideoElement>(null);

  useEffect(() => {
    if (!token || !id) return;
    void apiRequest<DemoProjectDetail>(`/api/v1/demo/projects/${encodeURIComponent(id)}`, { token }).then((res) => {
      if (res.ok && res.json.data) setProject(res.json.data);
      else setMissing(true);
    });
  }, [token, id]);

  const clip = project?.clips[active];
  const length = clip ? (clip.durationSec ?? clip.endSec - clip.startSec) : 0;
  useEffect(() => { setTrim([0, length]); }, [clip?.id, length]);

  // The trim handles play back only the kept part, like the real editor's preview.
  function keepInsideTrim() {
    const v = video.current;
    if (!v || trim[1] <= trim[0]) return;
    if (v.currentTime < trim[0] || v.currentTime >= trim[1]) v.currentTime = trim[0];
  }

  return (
    <AppShell title={project?.title ?? 'Demo project'} subtitle="Sample project · read-only">
      {missing && (
        <div className="rounded-lg border border-border bg-card p-6 text-sm">
          This sample project is not available. <Link href="/dashboard" className="font-medium text-primary underline">Back to Home</Link>
        </div>
      )}
      {!project && !missing && (
        <SkeletonRegion label="Loading the sample project" className="space-y-6">
          <Skeleton className="h-9 w-full rounded-lg" />
          <div className="grid gap-6 lg:grid-cols-[minmax(0,320px)_1fr]">
            <Skeleton className="mx-auto aspect-[9/16] w-full max-w-[320px] rounded-xl" />
            <div className="space-y-6">
              <Skeleton className="h-64 w-full rounded-lg" />
              <Skeleton className="h-44 w-full rounded-lg" />
            </div>
          </div>
        </SkeletonRegion>
      )}
      {project && clip && (
        <PageStack className="space-y-6">
          <div role="note" className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-border surface px-4 py-2 text-xs">
            <span className="inline-flex items-center gap-1.5">
              <Lock className="h-3.5 w-3.5" aria-hidden /> A sample from {project.creator}. Try the controls; nothing here is saved or posted.
            </span>
            <Link href="/dashboard" className="font-semibold text-primary hover:underline">Paste your own replay →</Link>
          </div>

          <div className="grid gap-6 lg:grid-cols-[minmax(0,320px)_1fr]">
            <div className="mx-auto w-full max-w-[320px]">
              <div className="aspect-[9/16] overflow-hidden rounded-xl bg-black">
                {clip.mediaUrl
                  ? (
                    <VideoPlayer
                      ref={video} key={clip.id} src={clip.mediaUrl} poster={clip.thumbnailUrl ?? undefined} playsInline
                      onTimeUpdate={keepInsideTrim} onPlay={keepInsideTrim} className="h-full w-full"
                    />
                  )
                  : <p className="p-6 text-sm text-white/80">This clip cannot be played right now.</p>}
              </div>
              {project.clips.length > 1 && (
                <div className="mt-3 flex flex-wrap gap-2" role="tablist" aria-label="Clips in this project">
                  {project.clips.map((c, i) => (
                    <button
                      key={c.id} type="button" role="tab" aria-selected={i === active} onClick={() => setActive(i)}
                      className={cn('rounded-md border px-3 py-1 text-xs', i === active ? 'border-primary bg-primary/10' : 'border-border hover:bg-secondary')}
                    >
                      Clip {i + 1}
                    </button>
                  ))}
                </div>
              )}
            </div>

            <div className="space-y-6">
              <Panel
                title={<span className="inline-flex items-center gap-2"><Scissors className="h-4 w-4 text-muted-foreground" aria-hidden /> Edit</span>}
                description={clip.title}
              >
                <div className="grid gap-4 sm:grid-cols-2">
                  <label className="text-xs">
                    <span className="font-medium">Starts at {clock(trim[0])}</span>
                    <Slider min={0} max={length} step={0.5} value={trim[0]} className="mt-1 w-full"
                      onChange={(e) => setTrim(([, end]) => [Math.min(Number(e.target.value), end - 1), end])}
                    />
                  </label>
                  <label className="text-xs">
                    <span className="font-medium">Ends at {clock(trim[1])}</span>
                    <Slider min={0} max={length} step={0.5} value={trim[1]} className="mt-1 w-full"
                      onChange={(e) => setTrim(([start]) => [start, Math.max(Number(e.target.value), start + 1)])}
                    />
                  </label>
                </div>
                <dl className="mt-4 grid grid-cols-2 gap-3 text-xs sm:grid-cols-4">
                  <div><dt className="text-muted-foreground">Layout</dt><dd className="font-medium">{humanize(clip.layout)}</dd></div>
                  <div><dt className="text-muted-foreground">Captions</dt><dd className="font-medium">{humanize(clip.captionStyle)}</dd></div>
                  <div><dt className="text-muted-foreground">Sound effects</dt><dd className="font-medium">{clip.enableSfx ? 'On' : 'Off'}</dd></div>
                  <div>
                    <dt className="text-muted-foreground">Brand check</dt>
                    <dd className="font-medium">{clip.complianceScore != null ? `${Math.round(clip.complianceScore)}/100` : 'Passed'}</dd>
                  </div>
                </dl>
                {clip.transcript && <p className="mt-4 max-h-32 overflow-y-auto text-sm leading-relaxed text-muted-foreground">{clip.transcript}</p>}
              </Panel>

              <Panel
                title={<span className="inline-flex items-center gap-2"><CalendarDays className="h-4 w-4 text-muted-foreground" aria-hidden /> Schedule</span>}
                description="Pick where and when it would post. Your own clips post to the accounts you connect."
              >
                <div className="flex flex-wrap gap-2">
                  {PLATFORMS.map((p) => {
                    const on = platforms.includes(p);
                    return (
                      <button
                        key={p} type="button" aria-pressed={on}
                        onClick={() => setPlatforms((list) => (on ? list.filter((x) => x !== p) : [...list, p]))}
                        className={cn('rounded-md border px-3 py-1 text-xs', on ? 'border-primary bg-primary/10' : 'border-border hover:bg-secondary')}
                      >
                        {p}
                      </button>
                    );
                  })}
                </div>
                <label className="mt-3 block text-xs">
                  <span className="font-medium">Post at</span>
                  <Input type="datetime-local" className="mt-1 w-auto" />
                </label>
                <div className="mt-4 flex flex-wrap items-center gap-3">
                  <Button size="sm" disabled>Schedule</Button>
                  <span className="text-xs text-muted-foreground">
                    Samples cannot be posted.{' '}
                    <Link href="/dashboard" className="font-medium text-primary underline underline-offset-2">Clip your own replay</Link>
                  </span>
                </div>
              </Panel>
            </div>
          </div>
        </PageStack>
      )}
    </AppShell>
  );
}
