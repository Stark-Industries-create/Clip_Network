'use client';

import React, { useEffect, useState } from 'react';
import Link from 'next/link';
import { ArrowRight, Check, CheckCircle2, ChevronDown } from 'lucide-react';
import { SAAS_PLANS } from '@clip-network/shared';
import { Button } from '@/components/ui/button';
import { Badge } from '@/components/ui/badge';
import { PublicFooter, PublicNavbar } from '@/components/layout/PublicChrome';
import { useAuth } from '@/components/providers/AuthProvider';
import { useRouter } from 'next/navigation';
import { HeroClipWall } from '@/components/home/HeroClip';
import { RotatingHeadline } from '@/components/home/RotatingHeadline';
import { BrandLogo, type Brand } from '@/components/home/BrandLogo';
import { StyleGallery } from '@/components/home/StyleGallery';
import { ProductPreview } from '@/components/home/ProductTour';
import { AudienceResults, ProofStrip } from '@/components/home/ProofStrip';
import type { PlanDef } from '@/lib/saas-types';
import { Timecode } from '@/components/brand/Poster';

/**
 * The plans as the code defines them, shown while the live list loads or if it cannot be fetched, so the
 * pricing section is never empty. Same source the server serves the live list from.
 */
const FALLBACK_PLANS: PlanDef[] = Object.values(SAAS_PLANS).map((p) => ({
  id: p.id,
  name: p.name,
  tagline: p.tagline,
  priceMonthlyUsd: p.priceMonthlyUsd,
  monthlyClipLimit: p.monthlyClipLimit,
  maxCreators: p.maxCreators,
  maxSocialAccounts: p.maxSocialAccounts,
  apiKeysAllowed: p.apiKeysAllowed,
  features: [...p.features],
  highlighted: p.highlighted,
}));

const WORKFLOW_STEPS = [
  {
    num: '01',
    title: 'Paste a channel once',
    desc: 'Add a Twitch, YouTube or Kick channel. Every new broadcast is picked up on its own, so there is nothing to download or re-upload.',
  },
  {
    num: '02',
    title: 'Approve the best moments',
    desc: 'Clips arrive ranked, captioned word by word, with sound on the cuts and a brand check on each. Approve, trim or fix captions in one place.',
  },
  {
    num: '03',
    title: 'Post everywhere, on schedule',
    desc: 'Approved clips go to TikTok, YouTube Shorts, Instagram Reels, Facebook Reels and X, once each, at the times you pick. Results come back to one dashboard.',
  },
];

const FAQS = [
  {
    q: 'How does Clip Network work?',
    a: 'Add the creator channels you clip, set your campaign rules, and choose where clips should post. We find the best stream moments, add captions and sound effects, check each clip against your rules, and line up approved clips for your social accounts.',
  },
  {
    q: 'Which creator platforms are supported?',
    a: 'We clip streams and videos from Twitch, YouTube, and Kick. Clips can post to TikTok, YouTube Shorts, Instagram Reels, Facebook Reels and X.',
  },
  {
    q: 'Can I review clips before publishing?',
    a: 'Yes. By default every clip waits in your Approval queue until someone on your team approves it. If you turn on Autopilot, clips that pass your checks are approved for you, at once or after a wait you choose; clips flagged for a problem always wait for a person.',
  },
  {
    q: 'How do brand checks work?',
    a: 'Every clip is checked against your required campaign topics, banned words, clickbait patterns, and no-logo rule. Clips that fail are held back and never posted.',
  },
  {
    q: 'Can I cancel my subscription?',
    a: 'Yes. Workspace owners and admins can cancel anytime from Settings → Billing. Your workspace moves to the Free plan and keeps its clips.',
  },
  {
    q: 'Does the platform support agencies?',
    a: 'Yes. One workspace holds all your clients: Pro manages up to 50 creators and 50 social accounts. Invite your team as owners, admins, members, or viewers, set posting rules for each creator, and see a history of who did what.',
  },
];


type TickerItem = string | { from: [Brand, string]; to: [Brand, string] };

/** Routes show both platforms' real marks; logos keep their brand colour where it reads on lime. */
const TICKER: TickerItem[] = [
  { from: ['twitch', 'Twitch'], to: ['tiktok', 'TikTok'] },
  { from: ['kick', 'Kick'], to: ['youtube', 'YouTube Shorts'] },
  'Captions on every word',
  { from: ['youtube', 'YouTube'], to: ['instagram', 'Instagram Reels'] },
  'Brand-checked before posting',
  { from: ['twitch', 'Twitch'], to: ['facebook', 'Facebook Reels'] },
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

/** Key under which a channel pasted on the home page waits for the dashboard's paste box after sign-up. */
const PENDING_CHANNEL_KEY = 'cn.pendingChannel';

/**
 * Paste a channel link on the home page: it is kept for after sign-up (or sign-in), where the dashboard's
 * paste box starts clipping it. Nothing is clipped before an account exists.
 */
function HomePasteBox({ id = 'home-channel', className = '', glass = false }: { id?: string; className?: string; glass?: boolean }) {
  const router = useRouter();
  const { token } = useAuth();
  const [link, setLink] = useState('');
  function start(event: React.FormEvent) {
    event.preventDefault();
    const value = link.trim();
    if (!value) { document.getElementById(id)?.focus(); return; }
    try { window.sessionStorage.setItem(PENDING_CHANNEL_KEY, value.slice(0, 300)); } catch { /* still go on */ }
    router.push(token ? '/dashboard' : '/register');
  }
  return (
    <form onSubmit={start} className={`flex w-full max-w-xl flex-col gap-2 rounded-xl border p-2 shadow-sm sm:flex-row ${glass ? 'border-foreground/10 bg-card/45 backdrop-blur-md' : 'border-border bg-card'} ${className}`}>
      <label htmlFor={id} className="sr-only">Channel link</label>
      <input id={id} value={link} onChange={(e) => setLink(e.target.value)} autoComplete="off" spellCheck={false}
        placeholder="Paste a channel: twitch.tv/name, youtube.com/@name, kick.com/name"
        className={`h-11 min-w-0 flex-1 rounded-lg px-3 text-sm outline-hidden focus-visible:ring-2 focus-visible:ring-primary ${glass ? 'bg-background/55' : 'bg-background'}`} />
      <Button type="submit" className="h-11 px-5 font-medium">{token ? 'Clip it' : 'Get clips free'}</Button>
    </form>
  );
}

/**
 * On phones, once the hero paste box has scrolled away, a slim bar at the bottom keeps the main action one tap
 * away. It hides again over the final call to action, which offers the same thing.
 */
function StickyCta() {
  const { token } = useAuth();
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
        <Link href={token ? '/dashboard' : '/register'}>{token ? 'Open workspace' : 'Get clips free'} <ArrowRight className="h-4 w-4" aria-hidden /></Link>
      </Button>
      {!token && <p className="mt-1.5 text-center text-[11px] text-muted-foreground">10 clips a month free · No card needed</p>}
    </div>
  );
}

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
          <div className="relative mx-auto max-w-[1280px] px-4 py-20 sm:px-6 lg:py-32">
            <div>
              <div className="mx-auto flex max-w-6xl flex-col items-center space-y-7 text-center">
                <RotatingHeadline />

                <p className="max-w-xl text-base font-medium leading-relaxed text-foreground/85 [text-shadow:0_0_14px_hsl(var(--background)),0_0_4px_hsl(var(--background))] sm:text-lg dark:font-normal dark:[text-shadow:none]">
                  Follow a channel or upload any long video. Clip Network cuts the best moments into captioned shorts
                  and posts them to TikTok, YouTube Shorts, Instagram Reels, Facebook Reels and X, but only the ones
                  you approve.
                </p>

                <div id="hero-cta" className="flex w-full justify-center"><HomePasteBox glass className="mx-auto text-left" /></div>

                <p className="font-mono text-xs text-foreground/75 [text-shadow:0_0_14px_hsl(var(--background)),0_0_4px_hsl(var(--background))] dark:text-muted-foreground dark:[text-shadow:none]">
                  10 clips a month free <span aria-hidden className="px-1.5 text-border">/</span> no card
                  <span aria-hidden className="px-1.5 text-border">/</span> nothing posts without your OK
                </p>
              </div>
            </div>
          </div>
        </section>

        {/* TICKER: what goes in, what comes out, in a lime band like a broadcast lower third */}
        <Ticker />

        {/* WHO IT IS FOR: streamers, clippers and agencies, using only facts true of the product today */}
        <section aria-labelledby="audience-title" className="border-b border-border">
          <div className="mx-auto max-w-[1280px] space-y-10 px-4 py-20 sm:px-6">
            <div className="max-w-3xl space-y-3">
              <Timecode code="00:01" label="Who it is for" />
              <h2 id="audience-title" className="font-poster text-4xl text-balance sm:text-5xl lg:text-6xl">
                Made for everyone who lives on stream.
              </h2>
            </div>
            <AudienceResults />
          </div>
        </section>

        {/* HOW IT WORKS: three steps, stream to every feed */}
        <section id="how-it-works" className="bg-[hsl(40_16%_91%)] text-[hsl(240_10%_7%)] dark:bg-[hsl(40_23%_97%)]">
          <div className="mx-auto max-w-[1280px] px-4 py-20 sm:px-6 space-y-12">
            <div className="flex flex-col sm:flex-row sm:items-end justify-between gap-4">
              <div className="max-w-3xl space-y-3">
                <Timecode code="00:02" label="How it works" onLime />
                <h2 className="font-poster text-4xl text-balance sm:text-5xl lg:text-6xl">
                  Three steps from stream to every feed.
                </h2>
              </div>
              <Link href="/product" className="inline-flex items-center gap-1.5 text-sm font-semibold underline decoration-2 underline-offset-4 hover:decoration-[hsl(75_95%_42%)]">
                See the full tour <ArrowRight className="h-4 w-4" aria-hidden />
              </Link>
            </div>

            <ol className="grid gap-10 md:grid-cols-3 md:gap-8">
              {WORKFLOW_STEPS.map((s, index) => (
                <li key={s.num} className="relative space-y-3 border-t-2 border-black/80 pt-5">
                  {/* A tick on the ruler, like a marker on a stream's timeline. */}
                  <span aria-hidden className={`absolute -top-[2px] left-0 h-1 w-16 ${index === 0 ? 'bg-[hsl(75_95%_45%)]' : 'bg-black'}`} />
                  <div className="font-poster text-6xl text-black/90">{s.num}</div>
                  <h3 className="font-display text-xl font-bold">{s.title}</h3>
                  <p className="max-w-sm text-sm leading-relaxed text-black/65">{s.desc}</p>
                </li>
              ))}
            </ol>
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

        {/* INTERACTIVE PRODUCT PREVIEW: the dashboard bar, the score review card and the calendar */}
        <section id="product" aria-labelledby="product-title" className="border-b border-border bg-card/30">
          <div className="mx-auto max-w-[1280px] space-y-8 px-4 py-16 sm:px-6">
            <div className="max-w-3xl space-y-3">
              <Timecode code="00:04" label="Inside the app" />
              <h2 id="product-title" className="font-poster text-4xl text-balance sm:text-5xl lg:text-6xl">Paste a link. Review the score. Watch it post.</h2>
              <p className="text-base leading-relaxed text-muted-foreground">
                The three screens you use most, drawn from the app. Every clip is captioned, sound-designed and
                brand-checked before it reaches you.
              </p>
            </div>
            <ProductPreview />
          </div>
        </section>

        {/* SECTION 7: APPROVAL & COMPLIANCE DIFFERENTIATOR */}
        <section className="border-b border-border">
          <div className="mx-auto max-w-[1280px] px-4 py-20 sm:px-6">
            <div className="grid gap-10 lg:grid-cols-12 lg:items-center">
              <div className="lg:col-span-6 space-y-4">
                <Timecode code="00:05" label="Brand safety" />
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
                  <div className="flex flex-col items-start gap-2 rounded border border-primary/60 bg-primary/5 p-3 sm:flex-row sm:items-center sm:justify-between">
                    <span>3. You approve (or Autopilot does)</span>
                    <Badge>Approved → Ready to post</Badge>
                  </div>
                </div>
              </div>
            </div>
          </div>
        </section>

        {/* SECTION 9: LIVE PRICING PREVIEW (FROM BACKEND SAAS_PLANS) */}
        <section className="border-b border-border bg-card/30">
          <div className="mx-auto max-w-[1280px] px-4 py-20 sm:px-6 space-y-10">
            <div className="flex flex-col sm:flex-row sm:items-end justify-between gap-4">
              <div className="space-y-2">
                <Timecode code="00:06" label="Pricing" />
                <h2 className="font-poster text-4xl text-balance sm:text-5xl lg:text-6xl">
                  Start free. Pay monthly when you need more clips.
                </h2>
              </div>
              <Button variant="outline" asChild>
                <Link href="/pricing">Compare plans</Link>
              </Button>
            </div>

            <div className="grid gap-5 md:grid-cols-2 lg:grid-cols-4">
              {shownPlans.map((p) => (
                <div
                  key={p.id}
                  className={`rounded-lg border p-6 flex flex-col justify-between space-y-6 ${
                    p.highlighted
                      ? 'border-primary bg-background'
                      : 'border-border bg-card'
                  }`}
                >
                  <div className="space-y-3">
                    <div className="flex items-center justify-between">
                      <span className="font-display text-base font-semibold">{p.name}</span>
                      {p.highlighted && <Badge>Recommended</Badge>}
                    </div>
                    <div className="tabular-nums">
                      <span className="font-display text-3xl font-bold">${p.priceMonthlyUsd}</span>
                      <span className="text-xs text-muted-foreground"> / month</span>
                    </div>
                    <p className="text-xs text-muted-foreground">{p.tagline}</p>
                    <div className="border-t border-border pt-3 space-y-1.5 text-xs tabular-nums">
                      <div>{p.monthlyClipLimit.toLocaleString()} clips / month</div>
                      <div>{p.maxCreators} creators • {p.maxSocialAccounts} social accounts</div>
                      <div>{p.apiKeysAllowed} API key{p.apiKeysAllowed === 1 ? '' : 's'}</div>
                    </div>
                    <ul className="space-y-1.5 pt-2 text-xs text-muted-foreground">
                      {p.features.map((f) => (
                        <li key={f} className="flex items-start gap-2">
                          <Check className="mt-0.5 h-3.5 w-3.5 shrink-0 text-muted-foreground" />
                          <span>{f}</span>
                        </li>
                      ))}
                    </ul>
                  </div>
                  <Button
                    variant={p.highlighted ? 'default' : 'outline'}
                    className="w-full"
                    asChild
                  >
                    <Link href={p.id === 'FREE' ? '/register' : `/register?plan=${p.id.toLowerCase()}`}>{p.id === 'FREE' ? 'Start Free' : `Choose ${p.name}`}</Link>
                  </Button>
                </div>
              ))}
            </div>
          </div>
        </section>

        {/* SECTION 10: FAQ */}
        <section className="border-b border-border">
          <div className="mx-auto max-w-[960px] px-4 py-20 sm:px-6 space-y-8">
            <div className="space-y-2">
              <Timecode code="00:07" label="Questions" />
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
              Your next stream is <span className="italic">already clips.</span>
            </h2>
            <p className="mx-auto max-w-lg text-base text-black/75">
              Paste a channel to get your first clips. Free for 10 clips a month, no card needed.
            </p>
            <HomePasteBox id="final-channel" className="mx-auto border-black/20 text-left text-foreground" />
          </div>
        </section>
      </main>

      <PublicFooter />
      <StickyCta />
    </div>
  );
}
