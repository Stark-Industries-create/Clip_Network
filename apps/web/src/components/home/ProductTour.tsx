'use client';

import React, { useState } from 'react';
import { CalendarDays, Check, Gauge, Instagram, Link2, MousePointerClick, Youtube } from 'lucide-react';
import { cn } from '@/lib/utils';
import { grade, scoreTone } from '@/lib/clip-scores';
import { usePrefersReducedMotion } from './HeroClip';

/**
 * The product itself on the landing page, as three panels drawn from the real screens: the one-click
 * dashboard bar, the score and grade review card, and the posting calendar. The drawn screens are purely
 * illustrative (aria-hidden); each panel carries a sentence that says what the screen does. The style
 * buttons on the dashboard bar are real: picking one changes the clip playing in the review card.
 */

const STYLES = [
  { id: 'high-energy', name: 'High energy' },
  { id: 'podcast-premium', name: 'Podcast premium' },
  { id: 'comedy', name: 'Comedy' },
  { id: 'bold-creator', name: 'Bold creator' },
  { id: 'cinematic', name: 'Cinematic' },
  { id: 'clean-minimal', name: 'Clean minimal' },
] as const;

type StyleId = (typeof STYLES)[number]['id'];

function Clip({ id, reduced }: { id: string; reduced: boolean }) {
  return (
    <video
      key={id}
      className="h-full w-full object-cover"
      src={`/media/styles/${id}.mp4`}
      poster={`/media/styles/${id}.jpg`}
      muted
      loop
      playsInline
      autoPlay={!reduced}
      preload="metadata"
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
    <article className={cn('flex min-w-0 flex-col gap-4 rounded-2xl border border-border bg-card/60 p-4 sm:p-5', className)}>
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
          <span className="truncate font-mono text-xs text-foreground sm:text-sm">youtube.com/@nasa</span>
          <span className="h-4 w-px shrink-0 animate-pulse bg-primary motion-reduce:animate-none" />
        </div>
        <span className="inline-flex h-11 items-center justify-center gap-1.5 rounded-lg bg-primary px-5 text-sm font-semibold text-primary-foreground">
          <MousePointerClick className="h-4 w-4" /> Start clipping
        </span>
      </div>
      <div role="group" aria-label="Pick an editing style to preview" className="mt-3 flex flex-wrap gap-1.5">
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

/** Grades for the sample moment from the space station interview, each with the one-line reason shown in the app. */
const GRADES = [
  { label: 'Hook', score: 96, reason: 'Opens on a surprising number in the first 2 seconds.' },
  { label: 'Flow', score: 90, reason: 'Makes sense without the rest of the interview.' },
  { label: 'Value', score: 85, reason: 'A concrete fact about getting to the space station.' },
  { label: 'Trend', score: 77, reason: 'Fits space and science viewers on short video.' },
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
            <p className="truncate text-sm font-medium">&ldquo;Eleven days to get to one&rdquo;</p>
            <p className="text-xs text-muted-foreground">Space station interview · 0:38</p>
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
  0: [{ id: 'high-energy', time: '17:00', platform: 'tiktok' }],
  1: [{ id: 'podcast-premium', time: '12:30', platform: 'shorts' }, { id: 'comedy', time: '19:00', platform: 'reels' }],
  2: [{ id: 'clean-minimal', time: '18:30', platform: 'shorts' }],
  3: [{ id: 'bold-creator', time: '18:00', platform: 'tiktok' }],
  4: [{ id: 'cinematic', time: '20:15', platform: 'shorts' }],
  5: [{ id: 'clean-minimal', time: '11:00', platform: 'reels' }, { id: 'high-energy', time: '21:00', platform: 'tiktok' }],
};

function PlatformMark({ platform }: { platform: Post['platform'] }) {
  if (platform === 'shorts') return <Youtube className="h-3 w-3" />;
  if (platform === 'reels') return <Instagram className="h-3 w-3" />;
  return <span className="font-display text-[9px] font-bold leading-none">TT</span>;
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
                  <img src={`/media/styles/${post.id}.jpg`} alt="" className="h-9 w-5 shrink-0 rounded object-cover" />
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
  const [style, setStyle] = useState<StyleId>('high-energy');
  const reduced = usePrefersReducedMotion();
  return (
    <div className="grid gap-4 lg:grid-cols-2 lg:gap-5">
      <Panel
        icon={MousePointerClick}
        title="1-click dashboard"
        line="Paste a Twitch, YouTube or Kick link, pick an editing style and press once. Clipping starts on the newest broadcast. Try a style below."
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
