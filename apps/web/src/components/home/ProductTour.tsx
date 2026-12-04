'use client';

import React, { useEffect, useRef, useState } from 'react';
import { CalendarDays, Check, Gauge, Link2, MousePointerClick } from 'lucide-react';
import { BrandLogo } from './BrandLogo';
import { cn } from '@/lib/utils';
import { grade, scoreTone } from '@/lib/clip-scores';
import { usePrefersReducedMotion } from './HeroClip';

/**
 * The product itself on the landing page, as three panels drawn from the real screens: the one-click
 * dashboard bar, the score and grade review card, and the posting calendar. The drawn screens are purely
 * illustrative (aria-hidden); each panel carries a sentence that says what the screen does. The clips are
 * moments from a Double Coverage Podcast clip posted on Instagram; picking one on the dashboard bar plays it in
 * the review card and highlights it on the calendar.
 */

const STYLES = [
  { id: 'double-coverage-1', name: 'Cold open' },
  { id: 'double-coverage-2', name: 'Guest story' },
  { id: 'double-coverage-3', name: 'The laugh' },
  { id: 'double-coverage-4', name: 'Back-and-forth' },
] as const;

type StyleId = (typeof STYLES)[number]['id'];

/**
 * Plays only while on screen. The panel sits far down the landing page; autoplaying at load downloaded the
 * clip (about half a megabyte) before anyone scrolled there. With preload="none" nothing is fetched until it plays.
 */
function Clip({ id, reduced }: { id: string; reduced: boolean }) {
  const video = useRef<HTMLVideoElement>(null);
  useEffect(() => {
    const element = video.current;
    if (!element || reduced || typeof IntersectionObserver === 'undefined') return;
    const observer = new IntersectionObserver(
      ([entry]) => {
        if (entry.isIntersecting) void element.play().catch(() => undefined);
        else element.pause();
      },
      { rootMargin: '200px 0px' },
    );
    observer.observe(element);
    return () => observer.disconnect();
  }, [id, reduced]);
  return (
    <video
      ref={video}
      key={id}
      className="h-full w-full object-cover"
      src={`/media/posted/${id}.mp4`}
      poster={`/media/posted/${id}.jpg`}
      muted
      loop
      playsInline
      preload="none"
    />
  );
}

/** A panel: a heading, the sentence that explains it, then the drawn screen. */
function Panel({ icon: Icon, title, line, className, children }: {
  icon: React.ComponentType<{ className?: string }>;
  title: string;
  line: string;
  className?: string;
  children: React.ReactNode;
}) {
  return (
    <article className={cn('flex min-w-0 flex-col gap-4 rounded-lg border border-border bg-card p-4 sm:p-5', className)}>
      <div className="space-y-1.5">
        <h3 className="flex items-center gap-2 font-display text-base font-semibold">
          <Icon className="h-4 w-4 text-primary" aria-hidden /> {title}
        </h3>
        <p className="text-sm leading-relaxed text-muted-foreground">{line}</p>
      </div>
      {children}
    </article>
  );
}

/** (a) The dashboard bar: paste a link, pick a style, one click. */
function DashboardBar({ style, onStyle }: { style: StyleId; onStyle: (id: StyleId) => void }) {
  return (
    <div className="rounded-xl border border-border bg-background p-3 shadow-2xl shadow-black/30 sm:p-4">
      <div aria-hidden="true" className="flex flex-col gap-2 sm:flex-row">
        <div className="flex h-11 min-w-0 flex-1 items-center gap-2 rounded-lg border border-border bg-card px-3 text-sm">
          <Link2 className="h-4 w-4 shrink-0 text-muted-foreground" />
          <span className="truncate font-mono text-xs text-foreground sm:text-sm">youtube.com/@yourpodcast</span>
          <span className="h-4 w-px shrink-0 animate-pulse bg-primary motion-reduce:animate-none" />
        </div>
        <span className="inline-flex h-11 items-center justify-center gap-1.5 rounded-lg bg-primary px-5 text-sm font-semibold text-primary-foreground">
          <MousePointerClick className="h-4 w-4" /> Start clipping
        </span>
      </div>
      <div role="group" aria-label="Pick a clip to preview" className="mt-3 flex flex-wrap gap-1.5">
        {STYLES.map((s) => {
          const on = s.id === style;
          return (
            <button
              key={s.id}
              type="button"
              aria-pressed={on}
              onClick={() => onStyle(s.id)}
              className={cn(
                'inline-flex h-8 items-center gap-1 rounded-full border px-3 text-xs font-medium transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring',
                on ? 'border-primary bg-primary/15 text-primary' : 'border-border text-muted-foreground hover:bg-secondary hover:text-foreground',
              )}
            >
              {on && <Check className="h-3 w-3" aria-hidden />} {s.name}
            </button>
          );
        })}
      </div>
    </div>
  );
}

/** Example grades for the podcast clip, each with the kind of one-line reason the app shows. */
const GRADES = [
  { label: 'Hook', score: 96, reason: 'Title card and a bold line in the first 2 seconds.' },
  { label: 'Flow', score: 90, reason: 'Makes sense without the rest of the episode.' },
  { label: 'Value', score: 85, reason: 'A real story told start to finish.' },
  { label: 'Trend', score: 77, reason: 'Fits podcast and interview viewers on short video.' },
];

/** (b) The review card: the clip, its score, four grades with reasons, and the approve button. */
function ScoreCard({ style, reduced }: { style: StyleId; reduced: boolean }) {
  const score = 94;
  return (
    <div aria-hidden="true" className="grid gap-4 rounded-xl border border-border bg-background p-3 shadow-2xl shadow-black/30 sm:grid-cols-[minmax(0,9.5rem)_1fr] sm:p-4">
      <div className="relative mx-auto aspect-[9/16] w-36 overflow-hidden rounded-lg bg-black sm:w-full">
        <Clip id={style} reduced={reduced} />
        <span className={cn('absolute left-2 top-2 rounded-md bg-background/85 px-1.5 py-0.5 font-display text-sm font-bold tabular-nums backdrop-blur', scoreTone(score))}>
          {score}
        </span>
      </div>
      <div className="flex min-w-0 flex-col gap-3">
        <div className="flex items-baseline justify-between gap-2">
          <div className="min-w-0">
            <p className="truncate text-sm font-medium">&ldquo;The 8th grade dropout and the lawyer&rdquo;</p>
            <p className="text-xs text-muted-foreground">Double Coverage Podcast · 0:58</p>
          </div>
          <span className={cn('shrink-0 font-display text-3xl font-semibold tabular-nums', scoreTone(score))}>{score}</span>
        </div>
        <ul className="space-y-2">
          {GRADES.map((g) => (
            <li key={g.label} className="flex items-start gap-2.5">
              <span className={cn('inline-flex h-6 w-9 shrink-0 items-center justify-center rounded-md border border-border bg-card font-mono text-[11px] font-semibold', scoreTone(g.score))}>
                {grade(g.score)}
              </span>
              <span className="min-w-0 text-xs leading-snug">
                <span className="font-medium text-foreground">{g.label}</span>{' '}
                <span className="text-muted-foreground">{g.reason}</span>
              </span>
            </li>
          ))}
        </ul>
        <div className="mt-auto flex gap-2">
          <span className="inline-flex h-8 flex-1 items-center justify-center gap-1 rounded-md bg-primary px-3 text-xs font-semibold text-primary-foreground">
            <Check className="h-3.5 w-3.5" /> Approve
          </span>
          <span className="inline-flex h-8 items-center rounded-md border border-border px-3 text-xs">Changes</span>
        </div>
      </div>
    </div>
  );
}

const DAYS = ['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun'];
type Post = { id: StyleId; time: string; platform: 'tiktok' | 'shorts' | 'reels' };
const POSTS: Record<number, Post[]> = {
  0: [{ id: 'double-coverage-1', time: '17:00', platform: 'tiktok' }],
  1: [{ id: 'double-coverage-2', time: '12:30', platform: 'shorts' }, { id: 'double-coverage-3', time: '19:00', platform: 'reels' }],
  2: [{ id: 'double-coverage-4', time: '18:30', platform: 'shorts' }],
  3: [{ id: 'double-coverage-1', time: '18:00', platform: 'reels' }],
};

function PlatformMark({ platform }: { platform: Post['platform'] }) {
  if (platform === 'shorts') return <BrandLogo brand="youtube" className="h-3 w-3 text-[#FF0000]" />;
  if (platform === 'reels') return <BrandLogo brand="instagram" className="h-3 w-3" />;
  return <BrandLogo brand="tiktok" className="h-3 w-3" />;
}

/** (c) The calendar: approved clips at their posting times, one mark per platform. */
function ScheduleCalendar({ style }: { style: StyleId }) {
  return (
    <div aria-hidden="true" className="rounded-xl border border-border bg-background p-3 shadow-2xl shadow-black/30 sm:p-4">
      <div className="mb-3 flex items-center justify-between gap-2">
        <span className="font-display text-sm font-semibold">This week</span>
        <span className="text-xs text-muted-foreground">8 posts · 3 accounts</span>
      </div>
      <div className="grid grid-cols-4 gap-1.5 sm:gap-2">
        {DAYS.slice(0, 4).map((day, i) => (
          <div key={day} className={cn('min-h-32 min-w-0 rounded-lg border bg-card p-1.5', i === 1 ? 'border-primary/60' : 'border-border')}>
            <span className="text-[11px] font-medium text-muted-foreground">{day}</span>
            <div className="mt-1.5 space-y-1.5">
              {(POSTS[i] ?? []).map((post, j) => (
                <div key={j} className={cn('flex items-center gap-1.5 rounded-md p-1', post.id === style ? 'bg-primary/15 ring-1 ring-primary/50' : 'bg-secondary/70')}>
                  <img src={`/media/posted/${post.id}.jpg`} alt="" className="h-9 w-5 shrink-0 rounded object-cover" />
                  <div className="min-w-0 text-[10px] leading-tight">
                    <span className="block font-medium tabular-nums">{post.time}</span>
                    <span className="inline-flex items-center text-muted-foreground"><PlatformMark platform={post.platform} /></span>
                  </div>
                </div>
              ))}
            </div>
          </div>
        ))}
      </div>
      <p className="mt-3 text-[11px] text-muted-foreground">Fri – Sun: 3 more posts lined up</p>
    </div>
  );
}

export function ProductPreview() {
  const [style, setStyle] = useState<StyleId>('double-coverage-1');
  const reduced = usePrefersReducedMotion();
  return (
    <div className="grid gap-4 lg:grid-cols-2 lg:gap-5">
      <Panel
        icon={MousePointerClick}
        title="1-click dashboard"
        line="Paste a Twitch, YouTube or Kick link, pick an editing style and press once. Clipping starts on the newest broadcast. Pick a clip below to preview it."
        className="lg:col-span-2"
      >
        <DashboardBar style={style} onStyle={setStyle} />
      </Panel>
      <Panel
        icon={Gauge}
        title="AI score and grades"
        line="Every clip arrives with a score out of 100 and grades for its hook, flow, value and trend fit, each with the reason. Approve it or ask for changes."
      >
        <ScoreCard style={style} reduced={reduced} />
      </Panel>
      <Panel
        icon={CalendarDays}
        title="Auto-schedule calendar"
        line="Approved clips line up on the calendar at the times you pick and post to each TikTok, Shorts and Reels account once."
      >
        <ScheduleCalendar style={style} />
      </Panel>
    </div>
  );
}
