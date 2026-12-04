'use client';

import React from 'react';
import Link from 'next/link';
import { ArrowRight } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { PublicFooter, PublicNavbar } from '@/components/layout/PublicChrome';
import { PosterTitle, Timecode } from '@/components/brand/Poster';
import { HeroClipWall } from '@/components/home/HeroClip';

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

export default function ProductPage() {
  return (
    <div className="min-h-screen bg-background text-foreground">
      <PublicNavbar />
      <section className="relative overflow-hidden border-b border-border">
        <HeroClipWall variant="band" />
        <div className="relative mx-auto max-w-[1100px] space-y-5 px-4 py-16 sm:px-6 lg:py-24">
          <Timecode code="00:01" label="How it works" />
          <PosterTitle text="From long video to posted clip." className="max-w-3xl text-[48px] sm:text-[72px] lg:text-[84px]" />
          <p className="max-w-xl text-base leading-relaxed text-muted-foreground">
            From picking the moment to posting it, every step happens in your own private workspace,
            and your team can see what happened to each clip.
          </p>
        </div>
      </section>
      <main className="mx-auto max-w-[1100px] px-4 py-16 sm:px-6 space-y-14">

        <div className="divide-y divide-border border-y border-border">
          {PIPELINE_STAGES.map((stage) => (
            <div key={stage.step} className="grid gap-4 py-7 md:grid-cols-12">
              <div className="md:col-span-4 space-y-1">
                <div className="font-mono text-xs text-primary">STEP {stage.step}</div>
                <h2 className="font-poster text-3xl">{stage.name}</h2>
              </div>
              <div className="md:col-span-8 space-y-2">
                <div className="text-xs text-muted-foreground">{stage.tech}</div>
                <p className="text-sm leading-relaxed text-muted-foreground">{stage.detail}</p>
              </div>
            </div>
          ))}
        </div>

        <div className="flex flex-wrap items-center justify-between gap-4 rounded-lg border border-border bg-card p-6">
          <div>
            <h3 className="font-display text-lg font-semibold">Ready to make your first clip?</h3>
            <p className="text-xs text-muted-foreground mt-1">
              Create a free workspace and make your first clip in a few minutes.
            </p>
          </div>
          <Button asChild>
            <Link href="/register">
              Create Free Workspace <ArrowRight className="ml-2 h-4 w-4" />
            </Link>
          </Button>
        </div>
      </main>
      <PublicFooter />
    </div>
  );
}
