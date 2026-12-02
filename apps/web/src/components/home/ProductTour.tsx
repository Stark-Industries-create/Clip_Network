'use client';

import React, { useState } from 'react';
import { CalendarDays, Check, CheckSquare, Instagram, Scissors, Sparkles, Youtube } from 'lucide-react';
import { cn } from '@/lib/utils';
import { usePrefersReducedMotion } from './HeroClip';

/**
 * The product itself on the landing page: the approval queue, the editor and the posting calendar, drawn
 * from the real screens and playing real clips from the style gallery. Purely illustrative (aria-hidden);
 * each tab carries a sentence that says what the screen does.
 */

const TABS = [
  { id: 'approve', label: 'Approve', icon: CheckSquare, line: 'Every clip arrives scored, with the reasons it was picked. Approve it, ask for changes or fix it yourself.' },
  { id: 'edit', label: 'Edit', icon: Scissors, line: 'Trim by the transcript, restyle captions and change the layout. The preview is the exact frame that gets exported.' },
  { id: 'schedule', label: 'Schedule', icon: CalendarDays, line: 'Approved clips line up on the calendar and post to each account once, at the time you pick.' },
] as const;

type TabId = (typeof TABS)[number]['id'];

function Clip({ id, reduced }: { id: string; reduced: boolean }) {
  return (
    <video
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

function Window({ path, children }: { path: string; children: React.ReactNode }) {
  return (
    <div className="overflow-hidden rounded-2xl border border-border bg-background shadow-2xl shadow-black/40">
      <div className="flex items-center gap-2 border-b border-border bg-card px-4 py-2.5">
        <span className="h-2.5 w-2.5 rounded-full bg-muted-foreground/30" />
        <span className="h-2.5 w-2.5 rounded-full bg-muted-foreground/30" />
        <span className="h-2.5 w-2.5 rounded-full bg-muted-foreground/30" />
        <span className="ml-3 truncate rounded-md bg-secondary px-3 py-0.5 font-mono text-[11px] text-muted-foreground">clipnetwork.io{path}</span>
      </div>
      {children}
    </div>
  );
}

const QUEUE = [
  { id: 'high-energy', title: '"Eleven days to get to one"', score: 94, reasons: ['Surprising number', 'Hook in the first 2 s'], creator: 'Space station live' },
  { id: 'podcast-premium', title: '"Here is what changes up there"', score: 88, reasons: ['Clear story arc', 'Quotable line'], creator: 'Space station live' },
  { id: 'comedy', title: '"Nobody expected that answer"', score: 81, reasons: ['Laughter peak', 'Fast cut'], creator: 'Q&A stream' },
];

function ApproveScreen({ reduced }: { reduced: boolean }) {
  return (
    <div className="grid gap-4 p-4 sm:grid-cols-[minmax(0,13rem)_1fr] sm:p-5">
      <div className="mx-auto aspect-[9/16] w-40 overflow-hidden rounded-xl bg-black sm:w-full">
        <Clip id="high-energy" reduced={reduced} />
      </div>
      <div className="min-w-0 space-y-3">
        <div className="flex items-center justify-between">
          <span className="font-display text-sm font-semibold">Approval queue</span>
          <span className="rounded-full bg-primary/15 px-2 py-0.5 text-[11px] font-medium text-primary">3 waiting</span>
        </div>
        {QUEUE.map((item, index) => (
          <div key={item.id} className={cn('flex gap-3 rounded-xl border bg-card p-3', index === 0 ? 'border-primary/60' : 'border-border')}>
            <img src={`/media/styles/${item.id}.jpg`} alt="" className="h-16 w-9 shrink-0 rounded-md object-cover" />
            <div className="min-w-0 flex-1">
              <div className="flex items-start justify-between gap-2">
                <p className="truncate text-sm font-medium">{item.title}</p>
                <span className="shrink-0 rounded-md bg-success/15 px-1.5 py-0.5 font-mono text-[11px] font-semibold text-success">{item.score}/100</span>
              </div>
              <p className="text-xs text-muted-foreground">{item.creator}</p>
              <div className="mt-1.5 flex flex-wrap gap-1">
                {item.reasons.map((r) => <span key={r} className="rounded bg-secondary px-1.5 py-0.5 text-[11px] text-muted-foreground">{r}</span>)}
              </div>
            </div>
            {index === 0 && (
              <div className="hidden shrink-0 flex-col gap-1.5 md:flex">
                <span className="inline-flex h-7 items-center gap-1 rounded-md bg-primary px-2.5 text-xs font-semibold text-primary-foreground"><Check className="h-3.5 w-3.5" /> Approve</span>
                <span className="inline-flex h-7 items-center rounded-md border border-border px-2.5 text-xs">Changes</span>
              </div>
            )}
          </div>
        ))}
      </div>
    </div>
  );
}

const WORDS = ['six', 'months,', 'eleven', 'days', 'to', 'get', 'to', 'one', 'of', 'them'];

function EditScreen({ reduced }: { reduced: boolean }) {
  return (
    <div>
      <div className="grid gap-4 p-4 sm:p-5 md:grid-cols-[1fr_minmax(0,11rem)_1fr]">
        <div className="hidden space-y-2 md:block">
          <span className="text-[11px] font-medium uppercase tracking-wider text-muted-foreground">Transcript</span>
          <p className="text-sm leading-7">
            {WORDS.map((w, i) => (
              <span key={i} className={cn('mr-1 rounded px-0.5', i === 3 ? 'bg-primary text-primary-foreground' : i < 3 ? 'text-foreground' : 'text-muted-foreground')}>{w}</span>
            ))}
          </p>
          <p className="text-sm leading-7 text-muted-foreground line-through decoration-destructive/70">um so anyway</p>
          <p className="text-sm leading-7 text-muted-foreground">and that is just the first stop</p>
        </div>
        <div className="mx-auto aspect-[9/16] w-40 overflow-hidden rounded-xl bg-black md:w-full">
          <Clip id="bold-creator" reduced={reduced} />
        </div>
        <div className="hidden space-y-3 text-xs md:block">
          <span className="text-[11px] font-medium uppercase tracking-wider text-muted-foreground">Captions</span>
          <div className="flex h-8 items-center justify-between rounded-lg border border-border bg-card px-2.5">Bold creator <span className="text-muted-foreground">▾</span></div>
          {([['Size', 70], ['Outline', 40], ['Words per line', 55]] as const).map(([label, pct]) => (
            <div key={label} className="space-y-1">
              <span className="text-muted-foreground">{label}</span>
              <div className="h-1.5 rounded-full bg-secondary"><div className="h-full rounded-full bg-primary" style={{ width: `${pct}%` }} /></div>
            </div>
          ))}
          <div className="flex h-8 items-center justify-between rounded-lg border border-border bg-card px-2.5">Facecam split <span className="text-muted-foreground">▾</span></div>
        </div>
      </div>
      <div className="border-t border-border bg-card px-4 py-3 sm:px-5">
        <div className="relative flex h-10 overflow-hidden rounded-md border-2 border-primary">
          {Array.from({ length: 10 }, (_, i) => (
            <img key={i} src={`/media/styles/${['bold-creator', 'high-energy', 'comedy'][i % 3]}.jpg`} alt="" className="h-full min-w-0 flex-1 object-cover opacity-80" />
          ))}
          <span className="absolute inset-y-0 left-[38%] w-0.5 bg-foreground" />
        </div>
        <div className="mt-2 flex h-3 gap-0.5">
          {Array.from({ length: 48 }, (_, i) => (
            <span key={i} className="flex-1 self-end rounded-sm bg-muted-foreground/40" style={{ height: `${30 + ((i * 37) % 70)}%` }} />
          ))}
        </div>
      </div>
    </div>
  );
}

const DAYS = ['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun'];
type Post = { id: string; time: string; platform: 'tiktok' | 'shorts' | 'reels' };
const POSTS: Record<number, Post[]> = {
  0: [{ id: 'high-energy', time: '17:00', platform: 'tiktok' }],
  1: [{ id: 'podcast-premium', time: '12:30', platform: 'shorts' }, { id: 'comedy', time: '19:00', platform: 'reels' }],
  3: [{ id: 'bold-creator', time: '18:00', platform: 'tiktok' }],
  4: [{ id: 'cinematic', time: '20:15', platform: 'shorts' }],
  5: [{ id: 'clean-minimal', time: '11:00', platform: 'reels' }, { id: 'high-energy', time: '21:00', platform: 'tiktok' }],
};

function PlatformMark({ platform }: { platform: Post['platform'] }) {
  if (platform === 'shorts') return <Youtube className="h-3 w-3" />;
  if (platform === 'reels') return <Instagram className="h-3 w-3" />;
  return <span className="font-display text-[9px] font-bold leading-none">TT</span>;
}

function ScheduleScreen() {
  return (
    <div className="p-4 sm:p-5">
      <div className="mb-3 flex items-center justify-between">
        <span className="font-display text-sm font-semibold">This week</span>
        <span className="text-xs text-muted-foreground">7 posts · 3 accounts</span>
      </div>
      <div className="grid grid-cols-4 gap-2 sm:grid-cols-7">
        {DAYS.map((day, i) => (
          <div key={day} className={cn('min-h-36 rounded-xl border bg-card p-2', i === 1 ? 'border-primary/60' : 'border-border', i > 3 && 'hidden sm:block')}>
            <span className="text-[11px] font-medium text-muted-foreground">{day}</span>
            <div className="mt-1.5 space-y-1.5">
              {(POSTS[i] ?? []).map((post, j) => (
                <div key={j} className="flex items-center gap-1.5 rounded-md bg-secondary/70 p-1">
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
    </div>
  );
}

export function ProductTour() {
  const [tab, setTab] = useState<TabId>('approve');
  const reduced = usePrefersReducedMotion();
  const active = TABS.find((t) => t.id === tab) ?? TABS[0];
  return (
    <div className="space-y-6">
      <div role="tablist" aria-label="Product tour" className="flex flex-wrap gap-2">
        {TABS.map((t) => {
          const Icon = t.icon;
          const on = t.id === tab;
          return (
            <button
              key={t.id}
              type="button"
              role="tab"
              id={`tour-tab-${t.id}`}
              aria-selected={on}
              aria-controls="tour-panel"
              onClick={() => setTab(t.id)}
              className={cn(
                'inline-flex h-9 items-center gap-2 rounded-full border px-4 text-sm font-medium transition-colors',
                on ? 'border-primary bg-primary text-primary-foreground' : 'border-border text-muted-foreground hover:bg-secondary hover:text-foreground',
              )}
            >
              <Icon className="h-4 w-4" aria-hidden /> {t.label}
            </button>
          );
        })}
      </div>
      <div id="tour-panel" role="tabpanel" aria-labelledby={`tour-tab-${tab}`} className="space-y-4">
        <p className="flex max-w-2xl items-start gap-2 text-sm text-muted-foreground">
          <Sparkles className="mt-0.5 h-4 w-4 shrink-0 text-primary" aria-hidden /> {active.line}
        </p>
        <div aria-hidden="true" key={tab}>
          <Window path={tab === 'approve' ? '/approvals' : tab === 'edit' ? '/clips/…/edit' : '/calendar'}>
            {tab === 'approve' && <ApproveScreen reduced={reduced} />}
            {tab === 'edit' && <EditScreen reduced={reduced} />}
            {tab === 'schedule' && <ScheduleScreen />}
          </Window>
        </div>
      </div>
    </div>
  );
}
