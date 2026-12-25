'use client';

import React, { useEffect, useState } from 'react';
import Link from 'next/link';
import { ArrowRight } from 'lucide-react';
import { ApprovalFigure } from '@/components/home/ApprovalFigure';
import { AudienceCards } from '@/components/home/AudienceCards';
import { ClipReel } from '@/components/home/ClipReel';
import { CutStrip } from '@/components/home/CutStrip';
import { LookBrowser } from '@/components/home/LookBrowser';
import { LOOK_COUNT } from '@/components/home/looks';
import { FALLBACK_PLANS } from '@/components/home/fallback-plans';
import { PasteBox } from '@/components/home/PasteBox';
import { PlanCards } from '@/components/home/PlanCards';
import { SignalFlow } from '@/components/home/SignalFlow';
import { PublicFooter, PublicNavbar } from '@/components/layout/PublicChrome';
import { ClosingBand, FaqList } from '@/components/layout/PublicSections';
import { useAuth } from '@/components/providers/AuthProvider';
import { useWaitlistMode } from '@/components/auth/WaitlistForm';
import { Button } from '@/components/ui/button';
import { appHref, hrefFor } from '@/lib/hosts';
import { HOME_FAQS } from '@/lib/site-content';

/**
 * On phones, once the hero paste box has scrolled away, a slim bar at the bottom keeps the main action one tap
 * away. It hides again over the closing band, which offers the same thing.
 */
function StickyCta() {
  const { token } = useAuth();
  // While the waitlist is on, the bar takes people back up to its email form instead of to sign-up.
  const beta = useWaitlistMode() === true && !token;
  const [show, setShow] = useState(false);
  useEffect(() => {
    const hero = document.getElementById('hero-cta');
    const last = document.getElementById('closing-cta');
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
      className={`fixed inset-x-0 bottom-0 z-40 border-t border-border bg-background/95 p-3 backdrop-blur-md transition-transform duration-200 ease-out motion-reduce:transition-none sm:hidden ${show ? 'translate-y-0' : 'pointer-events-none translate-y-full'}`}>
      <Button className="h-12 w-full text-base font-semibold" asChild tabIndex={show ? 0 : -1}>
        {beta
          ? <a href="#hero-cta">Join the beta</a>
          : <Link href={appHref(token ? '/dashboard' : '/register')}>{token ? 'Open workspace' : 'Get clips free'}</Link>}
      </Button>
    </div>
  );
}

/** The platform and hub pages, linked with the words people search for. */
const PLATFORM_LINKS: [string, string][] = [
  ['/twitch-clip-maker', 'Twitch clipper'],
  ['/kick-vod-clipper', 'Kick VOD clipper'],
  ['/youtube-clip-maker', 'YouTube clipper'],
  ['/auto-clipper', 'Auto clipper'],
];

const HEADING = 'font-poster text-4xl text-balance sm:text-5xl lg:text-6xl';
const BAND = 'mx-auto max-w-[1200px] px-4 py-16 sm:px-6 lg:py-24';

/**
 * The home page answers four questions in order: what is it (hero, with footage cut into finished clips), how
 * does it work and look, is it for me and am I in control, what does it cost. One action throughout: paste a link.
 */
export default function LandingPage() {
  const { plans } = useAuth();
  const shownPlans = plans.length ? plans : FALLBACK_PLANS;

  return (
    <div className="min-h-screen bg-background text-foreground">
      <PublicNavbar />

      <main>
        <section className="border-b border-border pb-10 lg:pb-14">
          <div className="mx-auto max-w-[1040px] px-4 pt-10 sm:px-6 lg:pt-14">
            <div className="flex flex-col items-center text-center">
              <h1 className="font-poster max-w-[22ch] text-[42px] leading-[0.95] text-balance sm:text-6xl lg:text-7xl">
                AI clip maker for streams, podcasts and long videos
              </h1>
              <p className="mt-5 max-w-[34rem] text-lg leading-relaxed text-muted-foreground">
                Paste a link. We find the best moments, add captions, and post the clips you approve.
              </p>
              <div id="hero-cta" className="mt-7 flex w-full scroll-mt-24 justify-center">
                <PasteBox source="/" />
              </div>
            </div>
          </div>
          <div className="mt-9 lg:mt-10"><CutStrip /></div>
        </section>

        <section id="how-it-works" className="bg-[hsl(40_16%_91%)] text-[hsl(240_10%_7%)] dark:bg-[hsl(40_23%_97%)]">
          <div className={`${BAND} space-y-10`}>
            <h2 className={HEADING}>Streams in. Clips out.<br className="hidden sm:block" /> Posted everywhere.</h2>
            <SignalFlow />
            <nav aria-label="Clip by platform" className="flex flex-wrap items-center gap-x-6 gap-y-1 text-sm">
              {PLATFORM_LINKS.map(([path, label]) => (
                <Link key={path} href={hrefFor(path)} className="inline-flex min-h-11 items-center underline decoration-black/30 underline-offset-4 hover:decoration-black">{label}</Link>
              ))}
            </nav>
          </div>
        </section>

        <section className="border-b border-border">
          <div className={`${BAND} space-y-8`}>
            <h2 className={HEADING}>One video. {LOOK_COUNT} looks.</h2>
            <LookBrowser />
          </div>
        </section>

        <section className="border-b border-border">
          <div className={`${BAND} grid items-center gap-12 lg:grid-cols-2 lg:gap-16`}>
            <div className="space-y-5">
              <h2 className={HEADING}>Nothing posts without your OK.</h2>
              <p className="max-w-md text-lg leading-relaxed text-muted-foreground">
                Every clip is checked against your rules, then waits for you. Autopilot, on Starter and up, runs only for the accounts you trust it with.
              </p>
            </div>
            <ApprovalFigure />
          </div>
        </section>

        <section className="border-b border-border">
          <div className={`${BAND} space-y-10`}>
            <h2 className={HEADING}>Already out there.</h2>
            <ClipReel />
          </div>
        </section>

        <section className="border-b border-border">
          <div className={`${BAND} space-y-10`}>
            <h2 className={HEADING}>Made for clippers, creators and agencies.</h2>
            <AudienceCards />
          </div>
        </section>

        <section className="border-b border-border">
          <div className={`${BAND} space-y-10`}>
            <h2 className={HEADING}>Start free. Upgrade when you need more.</h2>
            <PlanCards
              plans={shownPlans}
              action={(p) => (
                <Button variant="outline" className="h-11 w-full" asChild>
                  <Link href={appHref(p.id === 'FREE' ? '/register' : `/register?plan=${p.id.toLowerCase()}`)}>
                    {p.id === 'FREE' ? 'Start free' : `Choose ${p.name}`}
                  </Link>
                </Button>
              )}
            />
            <p className="text-sm text-muted-foreground">
              Every plan has brand checks and posting to 5 apps. Paid plans add no watermark.{' '}
              <Link href={hrefFor('/pricing')} className="inline-flex items-center gap-1 font-medium text-foreground underline underline-offset-4">Compare plans <ArrowRight className="h-3.5 w-3.5" aria-hidden /></Link>
            </p>
          </div>
        </section>

        <section>
          <div className={`${BAND} space-y-10`}>
            <h2 className={`${HEADING} text-center`}>Questions.</h2>
            <FaqList items={HOME_FAQS} />
          </div>
        </section>
      </main>

      <div id="closing-cta">
        <ClosingBand source="/#end" title={<>Paste one video. <span className="italic">Get the clips.</span></>} />
      </div>
      <PublicFooter />
      <StickyCta />
    </div>
  );
}
