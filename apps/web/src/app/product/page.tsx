'use client';

import React, { useEffect, useRef } from 'react';
import { Check, X } from 'lucide-react';
import { PublicFooter, PublicNavbar } from '@/components/layout/PublicChrome';
import { ClosingBand, PageHero, SectionHead } from '@/components/layout/PublicSections';
import { PosterTitle, Timecode } from '@/components/brand/Poster';
import { usePrefersReducedMotion } from '@/components/home/HeroClip';
import { BrandLogo, type Brand } from '@/components/home/BrandLogo';

const PIPELINE_STAGES = [
  {
    step: '01',
    name: 'Add your creators',
    tech: 'Twitch, YouTube and Kick channels',
    detail:
      'Add the channels you clip from and set defaults for each one: how the vertical video is framed (facecam on top of gameplay, or a centred crop), the caption style, whether to add sound effects, and the brand rules clips must follow.',
  },
  {
    step: '02',
    name: 'Pick the moments',
    tech: 'Choose highlights yourself or let us find them',
    detail:
      'We list the recordings found on each channel. Pick a start and end time, add a hook title, or let Clip Network suggest the best moments for you. Your plan shows how many clips you have left this month.',
  },
  {
    step: '03',
    name: 'We make the clip',
    tech: 'Track every clip from start to finish',
    detail:
      'Each clip shows a clear status while it is being made, so you always know whether it is waiting, in progress, ready, or needs attention.',
  },
  {
    step: '04',
    name: 'Captions timed to every word',
    tech: 'Sound effects on every cut',
    detail:
      'Captions pop up in time with each spoken word, in one of 10 editing styles. Sound effects such as whooshes, pops, risers and booms are added on cuts to keep viewers watching.',
  },
  {
    step: '05',
    name: 'Brand rules',
    tech: 'Required topics, banned words, no logos',
    detail:
      'Every clip gets a score out of 100 based on your campaign rules: topics it must mention, words it must avoid, no clickbait captions, and no added logos. Clips that break a rule are blocked from posting.',
  },
  {
    step: '06',
    name: 'Approval before posting',
    tech: 'A person signs off on every clip',
    detail:
      'Clips wait in your Approval queue until someone on your team checks the captions and the brand-check result, then approves or rejects them.',
  },
  {
    step: '07',
    name: 'Posting rules',
    tech: 'YouTube Shorts, TikTok, Instagram Reels, Facebook Reels and X',
    detail:
      "Choose which accounts each creator's approved clips go to. Account connections are encrypted, and automatic posting stays off until you turn it on for each account.",
  },
  {
    step: '08',
    name: 'Clip history',
    tech: 'See where every clip went live',
    detail:
      'Every post is tracked so the same clip is never uploaded twice, and each one shows exactly where and when it went live.',
  },
];

/** A posted clip in a phone frame, muted and looping; with reduced motion it shows the still. */
function FeatureClip({ src, children }: { src: string; children?: React.ReactNode }) {
  const video = useRef<HTMLVideoElement>(null);
  const reduced = usePrefersReducedMotion();
  useEffect(() => {
    const element = video.current;
    if (!element) return;
    if (reduced) element.pause();
    else void element.play().catch(() => undefined);
  }, [reduced]);
  return (
    <div className="mx-auto w-full max-w-[280px] space-y-3">
      <div className="aspect-[9/16] overflow-hidden rounded-2xl border border-border bg-black shadow-2xl shadow-black/30">
        <video ref={video} className="h-full w-full object-cover" src={`${src}.mp4`} poster={`${src}.jpg`} muted loop playsInline preload="metadata" aria-hidden="true" tabIndex={-1} />
      </div>
      {children}
    </div>
  );
}

const ROUTES: { brand: Brand; name: string; color: string }[] = [
  { brand: 'tiktok', name: 'TikTok', color: 'text-foreground' },
  { brand: 'youtube', name: 'YouTube Shorts', color: 'text-[#FF0000]' },
  { brand: 'instagram', name: 'Instagram Reels', color: '' },
  { brand: 'facebook', name: 'Facebook Reels', color: 'text-[#0866FF]' },
  { brand: 'x', name: 'X', color: 'text-foreground' },
];

const chip = 'inline-flex items-center gap-1.5 rounded-md border border-border bg-card px-2.5 py-1.5 text-xs font-medium';

/** The four steps worth seeing, each beside a clip from the Double Coverage account. */
const FEATURES: { code: string; label: string; title: string; body: string; src: string; overlay: React.ReactNode }[] = [
  {
    code: '00:02', label: 'Captions', title: 'Captions on every word.',
    body: 'Captions pop up in time with each spoken word, in one of 10 editing styles. Sound effects land on the cuts so viewers keep watching.',
    src: '/media/posted/double-coverage-1',
    overlay: (
      <div className="flex flex-wrap justify-center gap-1.5">
        <span className={chip}>Word-pop captions</span>
        <span className={chip}>Sound on cuts</span>
      </div>
    ),
  },
  {
    code: '00:03', label: 'Brand rules', title: 'Checked against your rules.',
    body: 'Every clip is scored out of 100 against your campaign rules: topics it must mention, words it must avoid, no clickbait captions and no added logos. A clip that breaks a rule cannot post.',
    src: '/media/posted/double-coverage-3',
    overlay: (
      <div className="grid gap-1.5">
        {['Mentions the show', 'No banned words', 'No added logos'].map((t) => (
          <span key={t} className={`${chip} w-full`}><Check className="h-3.5 w-3.5 text-foreground" aria-hidden />{t}</span>
        ))}
      </div>
    ),
  },
  {
    code: '00:04', label: 'Approval', title: 'Manual approval by default.',
    body: 'Your team reviews clips in the approval queue by default. With Autopilot enabled, clips that pass your checks can post to eligible accounts. Flagged clips still wait for a person.',
    src: '/media/posted/double-coverage-2',
    overlay: (
      <div className="grid grid-cols-2 gap-2">
        <span className="inline-flex items-center justify-center gap-1 rounded-md border border-border bg-card py-2 text-xs font-semibold"><X className="h-3.5 w-3.5" /> Reject</span>
        <span className="inline-flex items-center justify-center gap-1 rounded-md bg-foreground py-2 text-xs font-semibold text-background"><Check className="h-3.5 w-3.5" aria-hidden /> Approve</span>
      </div>
    ),
  },
  {
    code: '00:05', label: 'Posting', title: 'Posted everywhere, once.',
    body: "Choose which accounts each creator's approved clips go to. Every post is tracked, so the same clip never goes up twice, and you can see where and when it went live.",
    src: '/media/posted/double-coverage-4',
    overlay: (
      <div className="grid gap-1.5">
        {ROUTES.map((r) => (
          <span key={r.brand} className={`${chip} w-full`}><BrandLogo brand={r.brand} className={`h-3.5 w-3.5 ${r.color}`} />{r.name}</span>
        ))}
      </div>
    ),
  },
];

/** The other steps, shown as a numbered list under the features. */
const OTHER_STEPS = ['01', '02', '03', '08'];

export default function ProductPage() {
  const steps = PIPELINE_STAGES.filter((s) => OTHER_STEPS.includes(s.step));
  return (
    <div className="min-h-screen bg-background text-foreground">
      <PublicNavbar />
      <PageHero code="00:01" label="How it works" title="From long video to posted clip.">
        Every step happens in your own private workspace, and your team can see what happened to each clip.
      </PageHero>

      <main>
        {FEATURES.map((f, i) => (
          <section key={f.code} className="border-b border-border">
            <div className="mx-auto grid max-w-[1100px] items-center gap-12 px-4 py-20 sm:px-6 md:grid-cols-2 lg:py-24">
              <div className={`space-y-4 ${i % 2 ? 'md:order-2' : ''}`}>
                <Timecode code={f.code} label={f.label} />
                <PosterTitle as="h2" text={f.title} className="text-4xl text-balance sm:text-5xl lg:text-6xl" />
                <p className="max-w-md text-base leading-relaxed text-muted-foreground">{f.body}</p>
              </div>
              <FeatureClip src={f.src}>{f.overlay}</FeatureClip>
            </div>
          </section>
        ))}

        <section className="border-b border-border bg-card/30">
          <div className="mx-auto max-w-[1100px] space-y-12 px-4 py-20 sm:px-6">
            <SectionHead code="00:06" label="Around it" title="The rest of the run." />
            <ol className="grid gap-px overflow-hidden rounded-2xl border border-border bg-border sm:grid-cols-2">
              {steps.map((stage) => (
                <li key={stage.step} className="space-y-2 bg-background p-6">
                  <div className="font-mono text-xs text-muted-foreground">Step {stage.step}</div>
                  <h3 className="font-display text-xl font-semibold">{stage.name}</h3>
                  <p className="text-sm leading-relaxed text-muted-foreground">{stage.detail}</p>
                </li>
              ))}
            </ol>
          </div>
        </section>
      </main>

      <ClosingBand title={<>Make your first clip <span className="italic">today.</span></>} secondary={{ href: '/pricing', label: 'See plans' }}>
        Create a free workspace and make your first clip in a few minutes.
      </ClosingBand>
      <PublicFooter />
    </div>
  );
}
