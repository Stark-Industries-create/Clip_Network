'use client';

import { HOME_FAQS as FAQS } from '@/lib/site-content';
import React, { useEffect, useState } from 'react';
import Link from 'next/link';
import { ArrowRight, Check, CheckCircle2, ChevronDown } from 'lucide-react';
import { FALLBACK_PLANS } from '@/components/home/fallback-plans';
import { Button } from '@/components/ui/button';
import { Badge } from '@/components/ui/badge';
import { PublicFooter, PublicNavbar } from '@/components/layout/PublicChrome';
import { useAuth } from '@/components/providers/AuthProvider';
import { useRouter } from 'next/navigation';
import { HeroClipWall, MotionToggle } from '@/components/home/HeroClip';
import { RotatingHeadline } from '@/components/home/RotatingHeadline';
import { BrandLogo, type Brand } from '@/components/home/BrandLogo';
import { SignalFlow } from '@/components/home/SignalFlow';
import { StyleGallery } from '@/components/home/StyleGallery';
import { AudienceResults, ProofStrip } from '@/components/home/ProofStrip';
import type { PlanDef } from '@/lib/saas-types';
import { Timecode } from '@/components/brand/Poster';
import { appHref, hrefFor } from '@/lib/hosts';
import { SiteWaitlist } from '@/components/site/SiteWaitlist';
import { useWaitlistMode } from '@/components/auth/WaitlistForm';
import { PENDING_LINK_KEY, withPendingLink } from '@/lib/pending-link';
import { streamLinkProblem } from '@/components/home/stream-links';
import { creditComparisonLine, streamHoursLabel } from '@/components/home/plan-hours';

type TickerItem = string | { from: [Brand, string]; to: [Brand, string] };

/** Routes show both platforms' real marks; logos keep their brand colour where it reads on lime. */
const TICKER: TickerItem[] = [
  { from: ['twitch', 'Twitch'], to: ['tiktok', 'TikTok'] },
  'Live streams, replays and podcasts',
  { from: ['kick', 'Kick'], to: ['youtube', 'YouTube Shorts'] },
  'Captions on every word',
  { from: ['youtube', 'YouTube'], to: ['instagram', 'Instagram Reels'] },
  'Brand-checked before posting',
  { from: ['twitch', 'Twitch'], to: ['facebook', 'Facebook Reels'] },
  'For clippers, creators and agencies',
  'Posted on your schedule',
  { from: ['kick', 'Kick'], to: ['x', 'X'] },
  'Nothing goes out without your OK',
];

const TICKER_LOGO_COLOR: Partial<Record<Brand, string>> = {
  twitch: 'text-[#9146FF]', youtube: 'text-[#FF0000]', facebook: 'text-[#0866FF]',
};

const tickerText = (item: TickerItem) => (typeof item === 'string' ? item : `${item.from[1]} to ${item.to[1]}`);

function TickerMark({ brand, name }: { brand: Brand; name: string }) {
  return (
    <span className="inline-flex items-center gap-1.5">
      <BrandLogo brand={brand} className={`h-[0.85em] w-[0.85em] shrink-0 not-italic ${TICKER_LOGO_COLOR[brand] ?? ''}`} />
      {name}
    </span>
  );
}

/** The lime band under the hero. The list is doubled so the loop is seamless; screen readers get it once. */
function Ticker() {
  return (
    <div className="overflow-hidden border-y border-black bg-primary text-primary-foreground">
      <p className="sr-only">{TICKER.map(tickerText).join('. ')}.</p>
      <div aria-hidden className="animate-ticker flex w-max items-center gap-8 py-3.5">
        {[...TICKER, ...TICKER].map((item, i) => (
          <span key={i} className="flex items-center gap-8 font-poster text-xl italic sm:text-2xl">
            {typeof item === 'string' ? item : (
              <span className="inline-flex items-center gap-2">
                <TickerMark brand={item.from[0]} name={item.from[1]} /> to <TickerMark brand={item.to[0]} name={item.to[1]} />
              </span>
            )}
            <span className="h-2 w-2 rotate-45 bg-black" />
          </span>
        ))}
      </div>
    </div>
  );
}

/**
 * Paste a Twitch, Kick or YouTube channel or replay on the home page: it is kept for after sign-up (or
 * sign-in), where onboarding or the dashboard's paste box starts clipping it. Nothing is clipped before an
 * account exists. Links from other sites, and clips that are already short, are caught here first.
 */
function HomePasteBox({ id = 'home-channel', className = '', formClassName = '', glass = false }: {
  id?: string; className?: string; formClassName?: string; glass?: boolean;
}) {
  const router = useRouter();
  const { token } = useAuth();
  const [link, setLink] = useState('');
  const [error, setError] = useState('');
  function start(event: React.FormEvent) {
    event.preventDefault();
    const value = link.trim();
    if (!value) { document.getElementById(id)?.focus(); return; }
    const problem = streamLinkProblem(value);
    if (problem) { setError(problem); document.getElementById(id)?.focus(); return; }
    // Same host: session storage carries it. Split hosts: the app reads it from ?link= (lib/pending-link.ts).
    try { window.sessionStorage.setItem(PENDING_LINK_KEY, value.slice(0, 300)); } catch { /* still go on */ }
    router.push(appHref(withPendingLink(token ? '/dashboard' : '/register', value)));
  }
  const errorId = `${id}-error`;
  return (
    <div className={`w-full max-w-xl ${className}`}>
      <form onSubmit={start} className={`flex w-full flex-col gap-2 rounded-xl border p-2 shadow-sm sm:flex-row ${glass ? 'border-foreground/10 bg-card/45 backdrop-blur-md' : 'border-border bg-card'} ${formClassName}`}>
        <label htmlFor={id} className="sr-only">Stream channel or replay link</label>
        <input id={id} value={link} onChange={(e) => { setLink(e.target.value); setError(''); }} autoComplete="off" spellCheck={false}
          placeholder="Paste a stream: twitch.tv/name, kick.com/name, youtube.com/@name"
          aria-invalid={error ? true : undefined} aria-describedby={error ? errorId : undefined}
          className={`h-11 min-w-0 flex-1 rounded-lg px-3 text-sm outline-hidden focus-visible:ring-2 focus-visible:ring-primary ${glass ? 'bg-background/55' : 'bg-background'}`} />
        <Button type="submit" className="h-11 px-5 font-medium">{token ? 'Clip it' : 'Get clips free'}</Button>
      </form>
      {error && <p id={errorId} role="alert" className="mt-2 px-1 text-left text-xs font-medium text-destructive">{error}</p>}
    </div>
  );
}

/** The hero's main action: the beta email form for visitors, the channel paste box for signed-in people. */
function HeroSignup() {
  const { token } = useAuth();
  if (token) return <HomePasteBox glass className="mx-auto text-left" />;
  return <SiteWaitlist source="/" glass className="mx-auto" fallback={<HomePasteBox glass className="mx-auto text-left" />} />;
}

/** The closing band's action, on lime: the same choice as the hero. */
function FinalSignup() {
  const { token } = useAuth();
  const paste = <HomePasteBox id="final-channel-link" className="mx-auto text-left text-foreground" formClassName="border-black/20" />;
  if (token) return paste;
  return <SiteWaitlist source="/#end" tone="lime" className="mx-auto" fallback={paste} />;
}

/**
 * On phones, once the hero paste box has scrolled away, a slim bar at the bottom keeps the main action one tap
 * away. It hides again over the final call to action, which offers the same thing.
 */
function StickyCta() {
  const { token } = useAuth();
  // During the beta the bar takes people back up to the email form instead of to sign-up.
  const beta = useWaitlistMode() !== false && !token;
  const [show, setShow] = useState(false);
  useEffect(() => {
    const hero = document.getElementById('hero-cta');
    const last = document.getElementById('final-channel');
    if (!hero || !('IntersectionObserver' in window)) return;
    const seen = new Map<Element, boolean>();
    const observer = new IntersectionObserver((entries) => {
      entries.forEach((entry) => seen.set(entry.target, entry.isIntersecting));
      setShow(!seen.get(hero) && !(last && seen.get(last)) && hero.getBoundingClientRect().top < 0);
    });
    observer.observe(hero);
    if (last) observer.observe(last);
    return () => observer.disconnect();
  }, []);
  return (
    <div aria-hidden={!show}
      className={`fixed inset-x-0 bottom-0 z-40 border-t border-border bg-background/90 p-3 backdrop-blur-md transition-transform duration-200 ease-out motion-reduce:transition-none sm:hidden ${show ? 'translate-y-0' : 'pointer-events-none translate-y-full'}`}>
      <Button className="h-11 w-full font-medium" asChild tabIndex={show ? 0 : -1}>
        {beta
          ? <a href="#hero-cta">Join the beta <ArrowRight className="h-4 w-4" aria-hidden /></a>
          : <Link href={appHref(token ? '/dashboard' : '/register')}>{token ? 'Open workspace' : 'Get clips free'} <ArrowRight className="h-4 w-4" aria-hidden /></Link>}
      </Button>
      {!token && (
        <p className="mt-1.5 text-center text-[11px] text-muted-foreground">
          {beta ? 'Private beta · Friends you invite move you up' : '10 clips a month free · No card needed'}
        </p>
      )}
    </div>
  );
}

const SOURCES: [Brand, string][] = [['twitch', 'Twitch'], ['kick', 'Kick'], ['youtube', 'YouTube']];
const DESTINATIONS: [Brand, string][] = [
  ['tiktok', 'TikTok'], ['youtube', 'YouTube Shorts'], ['instagram', 'Instagram Reels'], ['facebook', 'Facebook'], ['x', 'X'],
];

function PlatformChip({ brand, name }: { brand: Brand; name: string }) {
  return (
    <li className="inline-flex items-center gap-1.5 rounded-md border border-foreground/15 bg-background/70 px-2.5 py-1 text-xs font-medium backdrop-blur-sm">
      <BrandLogo brand={brand} className={`h-3.5 w-3.5 shrink-0 ${TICKER_LOGO_COLOR[brand] ?? ''}`} />
      {name}
    </li>
  );
}

/** The hero's platform row: the channels clips come from, then the apps they post to. */
function PlatformBadges() {
  return (
    <div className="flex flex-col items-center gap-2">
      <div className="flex flex-wrap items-center justify-center gap-1.5">
        <span className="w-10 text-right font-mono text-[11px] text-foreground/90 [text-shadow:0_0_10px_hsl(var(--background))]">From</span>
        <ul aria-label="Clips from" className="flex flex-wrap justify-center gap-1.5">
          {SOURCES.map(([brand, name]) => <PlatformChip key={brand} brand={brand} name={name} />)}
          <li className="inline-flex items-center rounded-md border border-foreground/15 bg-background/70 px-2.5 py-1 text-xs font-medium backdrop-blur-sm">Podcasts and uploads</li>
        </ul>
      </div>
      <div className="flex flex-wrap items-center justify-center gap-1.5">
        <span className="w-10 text-right font-mono text-[11px] text-foreground/90 [text-shadow:0_0_10px_hsl(var(--background))]">To</span>
        <ul aria-label="Posted to" className="flex flex-wrap justify-center gap-1.5">
          {DESTINATIONS.map(([brand, name]) => <PlatformChip key={name} brand={brand} name={name} />)}
        </ul>
      </div>
    </div>
  );
}

/** The platform and hub pages linked under the hero, with the words people search for as their anchors. */
const HERO_LINKS: [string, string][] = [
  ['/twitch-clip-maker', 'Twitch clipper'],
  ['/kick-vod-clipper', 'Kick VOD clipper'],
  ['/youtube-clip-maker', 'YouTube clipper'],
  ['/auto-clipper', 'Auto clipper'],
];

export default function LandingPage() {
  const { plans } = useAuth();
  const shownPlans = plans.length ? plans : FALLBACK_PLANS;
  const [openFaq, setOpenFaq] = useState<number | null>(0);

  return (
    <div className="min-h-screen bg-background text-foreground">
      <PublicNavbar />

      <main>
        {/* HERO: the pitch and paste box, centred, over a full-width wall of clips playing behind it */}
        <section className="relative overflow-hidden border-b border-border">
          <HeroClipWall />
          {/* Pauses the clip wall, the ticker below and the rotating headline. */}
          <MotionToggle className="absolute bottom-3 left-3 z-10 sm:bottom-4 sm:left-4" />
          <div className="relative mx-auto max-w-[1280px] px-4 py-20 sm:px-6 lg:py-32">
            <div>
              <div className="mx-auto flex max-w-6xl flex-col items-center space-y-7 text-center">
                <RotatingHeadline />

                {/* The paste box sits right under the headline; the explanation follows it. */}
                <div id="hero-cta" className="flex w-full scroll-mt-28 justify-center">
                  <HeroSignup />
                </div>

                <p className="font-mono text-xs text-foreground/90 [text-shadow:0_0_14px_hsl(var(--background)),0_0_4px_hsl(var(--background))] dark:text-muted-foreground dark:[text-shadow:none]">
                  10 free clips a month <span aria-hidden className="px-1.5 text-border">/</span> no card needed
                </p>

                {/* Where clips come from and where they go, as marks people recognise at a glance. */}
                <PlatformBadges />

                {/* The control promise, true by default: automatic posting is off until a workspace turns on Autopilot. */}
                <p className="inline-flex items-center gap-2 rounded-md border border-primary/40 bg-background/70 px-3 py-1.5 text-sm backdrop-blur-sm">
                  <Check className="h-4 w-4 shrink-0 text-primary" aria-hidden />
                  Nothing posts without your OK, unless you turn on Autopilot.
                </p>

                {/* Where each source is explained, so search engines and people reach the platform pages from home. */}
                <nav aria-label="Clip by platform"
                  className="flex flex-wrap items-center justify-center gap-x-4 gap-y-2 font-mono text-xs text-foreground/90 [text-shadow:0_0_14px_hsl(var(--background)),0_0_4px_hsl(var(--background))] dark:text-muted-foreground dark:[text-shadow:none]">
                  {HERO_LINKS.map(([path, label]) => (
                    <Link key={path} href={hrefFor(path)} className="underline decoration-border underline-offset-4 hover:text-foreground hover:decoration-primary">{label}</Link>
                  ))}
                </nav>
              </div>
            </div>
          </div>
        </section>

        {/* TICKER: what goes in, what comes out, in a lime band like a broadcast lower third */}
        <Ticker />

        {/* WHO IT IS FOR: clippers, creators and agencies, using only facts true of the product today */}
        <section aria-labelledby="audience-title" className="border-b border-border">
          <div className="mx-auto max-w-[1280px] space-y-10 px-4 py-20 sm:px-6">
            <div className="max-w-3xl space-y-3">
              <Timecode code="00:01" label="Who it is for" />
              <h2 id="audience-title" className="font-poster text-4xl text-balance sm:text-5xl lg:text-6xl">
                Made for clippers, creators and agencies.
              </h2>
            </div>
            <AudienceResults />
          </div>
        </section>

        {/* HOW IT WORKS: one sentence and the signal path, long video to every feed */}
        <section id="how-it-works" className="bg-[hsl(40_16%_91%)] text-[hsl(240_10%_7%)] dark:bg-[hsl(40_23%_97%)]">
          <div className="mx-auto max-w-[1280px] px-4 py-20 sm:px-6 space-y-12">
            <div className="flex flex-col sm:flex-row sm:items-end justify-between gap-4">
              <div className="max-w-3xl space-y-3">
                <Timecode code="00:02" label="How it works" onLime />
                <h2 className="font-poster text-4xl text-balance sm:text-5xl lg:text-6xl">
                  One long video in. Clips everywhere.
                </h2>
                <p className="max-w-2xl text-base leading-relaxed text-black/70">
                  Add a channel or upload a video. We find and caption the best moments. You approve, and they post
                  to 5 apps on your schedule.
                </p>
              </div>
              <Link href="/product" className="inline-flex items-center gap-1.5 text-sm font-semibold underline decoration-2 underline-offset-4 hover:decoration-[hsl(75_95%_42%)]">
                See the full tour <ArrowRight className="h-4 w-4" aria-hidden />
              </Link>
            </div>

            {/* The three steps as one signal path: videos in, clips made, posted everywhere. */}
            <SignalFlow />
          </div>
        </section>

        {/* PROOF: what the product does in numbers, and the platforms it works with */}
        <ProofStrip />

        {/* POSTED CLIPS: real clips posted on Instagram, playing on hover, sound on click */}
        <section id="styles" className="border-b border-border">
          <div className="mx-auto max-w-[1280px] space-y-8 px-4 py-16 sm:px-6">
            <div className="flex flex-wrap items-end justify-between gap-4">
              <div className="max-w-3xl space-y-3">
                <Timecode code="00:03" label="Posted clips" />
                <h2 className="font-poster text-4xl text-balance sm:text-5xl lg:text-6xl">Straight from the feed.</h2>
                <p className="text-base leading-relaxed text-muted-foreground">
                  Moments from a Double Coverage Podcast clip, as it went out on Instagram. Point at one to play it;
                  click for sound.
                </p>
              </div>
              <a href="https://www.instagram.com/doublecoveragedaily5/" target="_blank" rel="noreferrer"
                className="inline-flex items-center gap-1.5 text-sm font-semibold underline decoration-2 underline-offset-4 hover:decoration-primary">
                See the account on Instagram <ArrowRight className="h-4 w-4" aria-hidden />
              </a>
            </div>
            <StyleGallery />
          </div>
        </section>

        {/* SECTION 7: APPROVAL & COMPLIANCE DIFFERENTIATOR */}
        <section className="border-b border-border">
          <div className="mx-auto max-w-[1280px] px-4 py-20 sm:px-6">
            <div className="grid gap-10 lg:grid-cols-12 lg:items-center">
              <div className="lg:col-span-6 space-y-4">
                <Timecode code="00:04" label="Brand safety" />
                <h2 className="font-poster text-4xl text-balance sm:text-5xl lg:text-6xl">
                  Nothing posts until it passes your checks.
                </h2>
                <p className="text-sm leading-relaxed text-muted-foreground">
                  Brand campaigns and creator networks can’t afford a bad upload. Clip Network
                  checks every clip against your rules and waits for your approval by default.
                </p>
                <ul className="space-y-2.5 pt-2 text-sm">
                  {[
                    'Checks that each clip covers your required topics',
                    'Holds back clips with banned words or clickbait',
                    'Makes sure no unwanted logos appear in clips',
                    'Approval required by default; auto-posting is only on for accounts you choose',
                  ].map((item) => (
                    <li key={item} className="flex items-start gap-2.5">
                      <CheckCircle2 className="mt-0.5 h-4 w-4 shrink-0 text-muted-foreground" />
                      <span>{item}</span>
                    </li>
                  ))}
                </ul>
              </div>

              <div className="lg:col-span-6 rounded-lg border border-border bg-background p-6 space-y-4">
                <div className="font-mono text-xs text-muted-foreground">What happens to each clip</div>
                <div className="space-y-3 text-xs">
                  <div className="flex flex-col items-start gap-2 rounded border border-border p-3 sm:flex-row sm:items-center sm:justify-between">
                    <span>1. Brand-safety check</span>
                    <Badge variant="outline">Score at or above your minimum (75 by default), no rule broken</Badge>
                  </div>
                  <div className="flex flex-col items-start gap-2 rounded border border-border p-3 sm:flex-row sm:items-center sm:justify-between">
                    <span>2. Approval queue</span>
                    <Badge variant="secondary">Waiting for approval (default)</Badge>
                  </div>
                  <div className="flex flex-col items-start gap-2 rounded border border-foreground/50 p-3 sm:flex-row sm:items-center sm:justify-between">
                    <span>3. You approve (or Autopilot does)</span>
                    <Badge variant="default">Approved, ready to post</Badge>
                  </div>
                </div>
              </div>
            </div>
          </div>
        </section>

        {/* PRICING: four plans, each told by price, who it is for and hours of streams a month; the full comparison is on /pricing */}
        <section className="border-b border-border bg-card/30">
          <div className="mx-auto max-w-[1280px] space-y-8 px-4 py-20 sm:px-6">
            <div className="flex flex-col justify-between gap-4 sm:flex-row sm:items-end">
              <div className="space-y-2">
                <Timecode code="00:05" label="Pricing" />
                <h2 className="font-poster text-4xl text-balance sm:text-5xl lg:text-6xl">Start free. Upgrade when you need more.</h2>
              </div>
              <Link href="/pricing" className="inline-flex items-center gap-1.5 text-sm font-semibold underline decoration-2 underline-offset-4 hover:decoration-primary">
                Compare every plan <ArrowRight className="h-4 w-4" aria-hidden />
              </Link>
            </div>

            <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-4">
              {shownPlans.map((p) => (
                <div
                  key={p.id}
                  className={`relative flex flex-col gap-5 rounded-lg border p-6 transition-[transform,border-color] duration-300 hover:-translate-y-1 motion-reduce:transition-none motion-reduce:hover:translate-y-0 ${
                    p.highlighted ? 'border-foreground bg-background' : 'border-border bg-card hover:border-foreground/30'
                  }`}
                >
                  {p.highlighted && (
                    <span className="absolute -top-2.5 left-6 rounded-sm bg-foreground px-2 py-0.5 font-mono text-[11px] font-bold text-background">Recommended</span>
                  )}
                  <div className="space-y-1">
                    <div className="font-display text-base font-semibold">{p.name}</div>
                    <p className="text-sm text-muted-foreground">{p.tagline}</p>
                  </div>
                  <div className="tabular-nums">
                    <span className="font-poster text-5xl">${p.priceMonthlyUsd}</span>
                    <span className="text-sm text-muted-foreground"> / month</span>
                  </div>
                  <div className="space-y-1 border-t border-border pt-4 tabular-nums">
                    <div className="text-lg font-semibold">{streamHoursLabel(p.id)} a month</div>
                    <div className="text-sm text-muted-foreground">{p.monthlyClipLimit.toLocaleString()} clips, {p.maxCreators} creators, {p.maxSocialAccounts} social accounts</div>
                  </div>
                  <Button variant={p.highlighted ? 'default' : 'outline'} className="mt-auto w-full" asChild>
                    <Link href={appHref(p.id === 'FREE' ? '/register' : `/register?plan=${p.id.toLowerCase()}`)}>{p.id === 'FREE' ? 'Start free' : `Choose ${p.name}`}</Link>
                  </Button>
                </div>
              ))}
            </div>

            {/* Hours against per-minute credits, then what every plan shares, each said once instead of on each card. */}
            <p className="max-w-3xl text-sm text-foreground/85">{creditComparisonLine()}</p>
            <p className="flex flex-wrap items-center gap-x-2 gap-y-1 text-sm text-muted-foreground">
              <Check className="h-4 w-4 text-foreground" aria-hidden />
              Every plan: all editing styles, brand checks, approvals and posting to 5 apps. Free needs no card.
            </p>
          </div>
        </section>

        {/* SECTION 10: FAQ */}
        <section className="border-b border-border">
          <div className="mx-auto max-w-[960px] px-4 py-20 sm:px-6 space-y-8">
            <div className="space-y-2">
              <Timecode code="00:06" label="Questions" />
              <h2 className="font-poster text-4xl text-balance sm:text-5xl lg:text-6xl">
                Questions about clips, brand safety, and billing.
              </h2>
            </div>

            <div className="divide-y divide-border border-y border-border">
              {FAQS.map((item, idx) => {
                const isOpen = openFaq === idx;
                return (
                  <div key={item.q} className="py-4">
                    <button
                      type="button"
                      aria-expanded={isOpen}
                      onClick={() => setOpenFaq(isOpen ? null : idx)}
                      className="flex w-full items-center justify-between text-left gap-4"
                    >
                      <span className="text-sm font-medium">{item.q}</span>
                      <ChevronDown
                        className={`h-4 w-4 shrink-0 text-muted-foreground transition-transform ${
                          isOpen ? 'rotate-180' : ''
                        }`}
                      />
                    </button>
                    {isOpen && (
                      <p className="mt-2.5 text-xs leading-relaxed text-muted-foreground pr-8">
                        {item.a}
                      </p>
                    )}
                  </div>
                );
              })}
            </div>
          </div>
        </section>

        {/* FINAL CALL TO ACTION: solid lime, black type, the paste box again */}
        <section className="bg-primary text-primary-foreground">
          <div className="mx-auto max-w-[1280px] space-y-7 px-4 py-20 text-center sm:px-6 lg:py-24">
            <h2 className="font-poster mx-auto max-w-4xl text-5xl text-balance sm:text-6xl lg:text-7xl">
              Your next video is <span className="italic">already clips.</span>
            </h2>
            <p className="mx-auto max-w-lg text-base text-black/75">
              Paste a channel to get your first clips. Free for 10 clips a month, no card needed.
            </p>
            <div id="final-channel" className="flex justify-center"><FinalSignup /></div>
          </div>
        </section>
      </main>

      <PublicFooter />
      <StickyCta />
    </div>
  );
}
