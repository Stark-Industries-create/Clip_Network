'use client';

import React from 'react';
import Link from 'next/link';
import { ArrowRight } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { PublicFooter, PublicNavbar } from '@/components/layout/PublicChrome';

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
      'Captions pop up in time with each spoken word, in one of four creator-ready styles. Sound effects such as whooshes, pops, risers and booms are added on cuts to keep viewers watching.',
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
      'Clips wait in your Approval Queue until someone on your team checks the captions and the brand-check result, then approves or rejects them.',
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
      <main className="mx-auto max-w-[1100px] px-4 py-16 sm:px-6 space-y-14">
        <div className="max-w-2xl space-y-3">
          <div className="text-xs font-mono uppercase tracking-wider text-muted-foreground">
            How it works
          </div>
          <h1 className="font-display text-4xl sm:text-5xl font-semibold tracking-tight">
            How Clip Network turns your streams into ready-to-post clips.
          </h1>
          <p className="text-sm leading-relaxed text-muted-foreground">
            From picking the moment to posting it, every step happens in your own private workspace,
            and your team can see what happened to each clip.
          </p>
        </div>

        <div className="divide-y divide-border border-y border-border">
          {PIPELINE_STAGES.map((stage) => (
            <div key={stage.step} className="grid gap-4 py-7 md:grid-cols-12">
              <div className="md:col-span-4 space-y-1">
                <div className="font-mono text-xs text-primary">STEP {stage.step}</div>
                <h2 className="font-display text-xl font-semibold">{stage.name}</h2>
              </div>
              <div className="md:col-span-8 space-y-2">
                <div className="font-mono text-xs text-muted-foreground">{stage.tech}</div>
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
