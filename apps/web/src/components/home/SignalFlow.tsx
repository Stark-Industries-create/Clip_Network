'use client';

import React, { useEffect, useRef, useState } from 'react';
import { ArrowRight, Upload } from 'lucide-react';
import { BrandLogo, type Brand } from '@/components/home/BrandLogo';
import { usePrefersReducedMotion } from '@/components/home/HeroClip';

/**
 * How the system works, drawn as a broadcast signal path: channels and long videos come in on the left, Clip Network finds
 * and finishes the clips in the middle, and the approved ones go out to every platform on the right. Lime
 * pulses travel along the wires while the panel is on screen; they stop off screen and with reduced motion.
 */

/** Followed channels, plus any long video uploaded by hand: podcasts, interviews, webinars, classes. */
const SOURCES: { brand?: Brand; name: string; detail: string }[] = [
  { brand: 'youtube', name: 'YouTube', detail: 'Videos, podcasts and streams' },
  { brand: 'twitch', name: 'Twitch', detail: 'Every stream, grabbed for you' },
  { brand: 'kick', name: 'Kick', detail: 'Every stream, grabbed for you' },
  { name: 'Any long video', detail: 'Podcasts, interviews, webinars' },
];

const TARGETS: { brand: Brand; name: string; time: string }[] = [
  { brand: 'tiktok', name: 'TikTok', time: 'Mon 17:00' },
  { brand: 'youtube', name: 'YouTube Shorts', time: 'Tue 12:30' },
  { brand: 'instagram', name: 'Instagram Reels', time: 'Tue 19:00' },
  { brand: 'facebook', name: 'Facebook Reels', time: 'Wed 18:30' },
  { brand: 'x', name: 'X', time: 'Thu 18:00' },
];

const BRAND_COLOR: Partial<Record<Brand, string>> = {
  twitch: 'text-[#9146FF]',
  youtube: 'text-[#FF0000]',
  kick: 'text-[#53FC18]',
  facebook: 'text-[#0866FF]',
};

/** The work done on every recording, in order. */
const STAGES = ['Finds the moments people watch', 'Adds captions that pop', 'Keeps it on brand', 'You tap approve'];

/** Loudness of the recording drawn as bars; the lime runs are the moments picked. Fixed, so server and client agree. */
const BARS = Array.from({ length: 56 }, (_, i) => 22 + Math.round(Math.abs(Math.sin(i * 1.7) * 48 + Math.sin(i * 0.43) * 30)));
const PICKED = (i: number) => (i >= 9 && i <= 14) || (i >= 27 && i <= 31) || (i >= 44 && i <= 49);

const CLIPS = [
  { src: '/media/flow/podcast.jpg', score: 94, alt: 'Vertical clip cut from a podcast episode' },
  { src: '/media/flow/webinar.jpg', score: 88, alt: 'Vertical clip cut from a webinar' },
  { src: '/media/flow/fitness.jpg', score: 81, alt: 'Vertical clip cut from a fitness video' },
];

/**
 * Wires from `count` evenly spaced rows on one side to the middle of the other, in a 100 x 100 box that
 * stretches to the column; `reverse` fans out instead of in.
 */
function Wires({ count, reverse = false, running }: { count: number; reverse?: boolean; running: boolean }) {
  const ys = Array.from({ length: count }, (_, i) => ((i + 0.5) / count) * 100);
  return (
    <svg viewBox="0 0 100 100" preserveAspectRatio="none" aria-hidden className="h-full w-full overflow-visible">
      {ys.map((y, i) => {
        const d = reverse ? `M0 50 C50 50 50 ${y} 100 ${y}` : `M0 ${y} C50 ${y} 50 50 100 50`;
        return (
          <g key={y}>
            <path d={d} fill="none" stroke="currentColor" strokeWidth={1.5} vectorEffect="non-scaling-stroke" className="text-white/15" />
            <path
              d={d}
              fill="none"
              stroke="hsl(75 95% 52%)"
              strokeWidth={2.5}
              strokeLinecap="round"
              vectorEffect="non-scaling-stroke"
              pathLength={100}
              strokeDasharray="8 92"
              className="animate-flow"
              style={{ animationDelay: `${i * -0.45}s`, animationPlayState: running ? 'running' : 'paused' }}
            />
          </g>
        );
      })}
    </svg>
  );
}

/** A short vertical wire between stacked groups on phones. */
function DownWire({ running }: { running: boolean }) {
  return (
    <div aria-hidden className="mx-auto h-10 w-[2px] overflow-hidden bg-white/15 lg:hidden">
      <div className="h-3 w-full bg-[hsl(75_95%_52%)] animate-flow-down" style={{ animationPlayState: running ? 'running' : 'paused' }} />
    </div>
  );
}

function Port({ brand, name, detail, side }: { brand?: Brand; name: string; detail: string; side: 'in' | 'out' }) {
  return (
    <li className="flex items-center gap-3 rounded-md border border-white/10 bg-white/[0.04] px-3 py-2.5">
      <span className="flex h-8 w-8 shrink-0 items-center justify-center rounded-md bg-white/[0.06]">
        {brand ? (
          <BrandLogo brand={brand} className={`h-4 w-4 ${BRAND_COLOR[brand] ?? 'text-white'}`} />
        ) : (
          <Upload className="h-4 w-4 text-[hsl(75_95%_52%)]" aria-hidden />
        )}
      </span>
      <span className="min-w-0">
        <span className="block truncate text-sm font-semibold text-white">{name}</span>
        <span className="block truncate font-mono text-[11px] text-white/55">{detail}</span>
      </span>
      {side === 'out' && <span aria-hidden className="ml-auto h-1.5 w-1.5 shrink-0 rounded-full bg-[hsl(75_95%_52%)]" />}
    </li>
  );
}

export function SignalFlow() {
  const reduced = usePrefersReducedMotion();
  const panel = useRef<HTMLDivElement>(null);
  const [visible, setVisible] = useState(false);

  useEffect(() => {
    const element = panel.current;
    if (!element || typeof IntersectionObserver === 'undefined') return;
    const observer = new IntersectionObserver(([entry]) => setVisible(entry.isIntersecting), { rootMargin: '200px 0px' });
    observer.observe(element);
    return () => observer.disconnect();
  }, []);

  const running = visible && !reduced;

  return (
    <div
      ref={panel}
      role="figure"
      aria-label="A YouTube, Twitch or Kick channel, or any long video such as a podcast or webinar, goes into Clip Network, which finds the best moments and captions them; the clips you approve are posted to TikTok, YouTube Shorts, Instagram Reels, Facebook Reels and X."
      className="rounded-lg bg-[hsl(240_10%_7%)] p-4 text-white sm:p-6 lg:p-8"
    >
      {/* The promise in one line, with the way in right beside it. */}
      <div className="mb-6 flex flex-col gap-4 border-b border-white/10 pb-6 sm:flex-row sm:items-center sm:justify-between">
        <p className="font-poster text-2xl text-balance sm:text-3xl">
          One long video in. <span className="text-[hsl(75_95%_52%)]">Clips on 5 apps</span> out.
        </p>
        <a
          href="#hero-cta"
          className="inline-flex shrink-0 items-center justify-center gap-1.5 rounded-md bg-[hsl(75_95%_52%)] px-4 py-2.5 text-sm font-bold text-black transition-transform hover:-translate-y-0.5 focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[hsl(75_95%_52%)]"
        >
          Clip my channel free <ArrowRight className="h-4 w-4" aria-hidden />
        </a>
      </div>

      <div className="grid items-stretch gap-0 lg:grid-cols-[minmax(0,1fr)_4.5rem_minmax(0,1.35fr)_4.5rem_minmax(0,1fr)]">
        {/* IN: the channels followed */}
        <div className="flex flex-col">
          <p className="mb-3 font-mono text-xs text-white/55">1 · Your videos</p>
          <ul className="flex flex-1 flex-col justify-around gap-2.5">
            {SOURCES.map((s) => <Port key={s.name} brand={s.brand} name={s.name} detail={s.detail} side="in" />)}
          </ul>
        </div>

        <div className="hidden pt-7 lg:block"><Wires count={SOURCES.length} running={running} /></div>
        <DownWire running={running} />

        {/* THE DESK: one recording becomes ranked, finished clips */}
        <div className="flex flex-col">
          <p className="mb-3 font-mono text-xs text-white/55">2 · We make the clips</p>
          <div className="flex-1 space-y-4 rounded-md border border-[hsl(75_95%_52%)]/40 bg-white/[0.03] p-4">
            <div className="flex items-center justify-between font-mono text-[11px] text-white/55">
              <span className="flex items-center gap-1.5 text-[hsl(75_95%_52%)]">
                <span className="h-1.5 w-1.5 rounded-full bg-[hsl(75_95%_52%)] motion-safe:animate-pulse" /> New video in
              </span>
              <span>3 best moments found</span>
            </div>
            <div aria-hidden className="flex h-12 items-center gap-[2px]">
              {BARS.map((h, i) => (
                <span key={i} className={`flex-1 rounded-[1px] ${PICKED(i) ? 'bg-[hsl(75_95%_52%)]' : 'bg-white/20'}`} style={{ height: `${Math.min(h, 100)}%` }} />
              ))}
            </div>
            <div className="grid grid-cols-3 gap-2.5">
              {CLIPS.map((clip) => (
                <div key={clip.src} className="relative overflow-hidden rounded-md bg-black">
                  {/* eslint-disable-next-line @next/next/no-img-element */}
                  <img src={clip.src} alt={clip.alt} loading="lazy" decoding="async" className="aspect-[9/16] w-full object-cover opacity-90" />
                  <span className="absolute left-1.5 top-1.5 rounded-sm bg-black/75 px-1.5 py-0.5 font-mono text-[11px] font-bold tabular-nums text-[hsl(75_95%_52%)]">{clip.score}</span>
                  <span aria-hidden className="absolute inset-x-1.5 bottom-2 h-1.5 rounded-sm bg-white/85" />
                </div>
              ))}
            </div>
            <ol className="grid gap-1.5 sm:grid-cols-2">
              {STAGES.map((stage, i) => (
                <li key={stage} className="flex items-center gap-2 text-xs text-white/80">
                  <span className="font-mono text-[11px] text-white/70">0{i + 1}</span>
                  {stage}
                </li>
              ))}
            </ol>
          </div>
        </div>

        <div className="hidden pt-7 lg:block"><Wires count={TARGETS.length} reverse running={running} /></div>
        <DownWire running={running} />

        {/* OUT: each approved clip, once per account, at the time picked */}
        <div className="flex flex-col">
          <p className="mb-3 font-mono text-xs text-white/55">3 · Posted everywhere</p>
          <ul className="flex flex-1 flex-col justify-around gap-2">
            {TARGETS.map((t) => <Port key={t.name} brand={t.brand} name={t.name} detail={`Goes live ${t.time}`} side="out" />)}
          </ul>
        </div>
      </div>
    </div>
  );
}
