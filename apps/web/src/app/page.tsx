'use client';

import React, { useState } from 'react';
import Link from 'next/link';
import {
  ArrowRight,
  Check,
  CheckCircle2,
  ChevronDown,
  Film,
  GitBranch,
  Send,
  ShieldCheck,
  Sliders,
  Volume2,
} from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Badge } from '@/components/ui/badge';
import { PublicFooter, PublicNavbar } from '@/components/layout/PublicChrome';
import { useAuth } from '@/components/providers/AuthProvider';

const WORKFLOW_STEPS = [
  {
    num: '01',
    title: 'Connect creators',
    desc: 'Add the Twitch, YouTube, and Kick channels you clip, and pick a default layout, caption style, and sound effects.',
  },
  {
    num: '02',
    title: 'Set campaign rules',
    desc: 'List the topics clips must cover, words they must avoid, and whether logos are allowed.',
  },
  {
    num: '03',
    title: 'Generate clips',
    desc: 'We cut the best moments into vertical 9:16 clips with captions that follow the speech and sound effects on every cut.',
  },
  {
    num: '04',
    title: 'Review and approve',
    desc: 'Watch each clip, check its brand-safety score, and fix captions in the Review Studio before anything goes out.',
  },
  {
    num: '05',
    title: 'Distribute everywhere',
    desc: 'Approved clips post to your Instagram, TikTok, YouTube Shorts, and X accounts, once each, with no duplicates.',
  },
];

const FAQS = [
  {
    q: 'How does Clip Network work?',
    a: 'Add the creator channels you clip, set your campaign rules, and choose where clips should post. We find the best stream moments, add captions and sound effects, check each clip against your rules, and line up approved clips for your social accounts.',
  },
  {
    q: 'Which creator platforms are supported?',
    a: 'We clip streams and videos from Twitch, YouTube, and Kick. Clips can post to Instagram Reels, TikTok, YouTube Shorts, and X.',
  },
  {
    q: 'How are clips generated?',
    a: 'We transcribe the stream, find the moments worth sharing, and turn them into vertical clips. Captions follow every word in one of four styles, and sound effects land on the cuts. You can follow each clip’s progress from your dashboard.',
  },
  {
    q: 'Can I review clips before publishing?',
    a: 'Yes. Every social account requires approval by default. Clips wait in your approval queue until someone on your team approves them.',
  },
  {
    q: 'Does automatic publishing require connected social accounts?',
    a: 'Yes. Auto-posting is off until you turn it on for a specific account, and it only posts clips that pass your brand-safety checks. You connect each account by signing in on the platform itself, and you can disconnect it at any time.',
  },
  {
    q: 'How do brand-safety checks work?',
    a: 'Every clip is checked against your required campaign topics, banned words, clickbait patterns, and no-logo rule. Clips that fail are held back and never posted.',
  },
  {
    q: 'What happens when I hit my monthly clip limit?',
    a: 'When you hit your monthly limit, new clips pause until you upgrade or the month resets. You can upgrade anytime in Billing without losing your clips or rules.',
  },
  {
    q: 'Can I cancel my subscription?',
    a: 'Yes. Workspace owners and admins can cancel anytime from Settings → Billing. Your workspace moves to the Free plan and keeps its clips.',
  },
  {
    q: 'Does the platform support agencies?',
    a: 'Yes. Each client gets its own private workspace. Invite your team as owners, admins, members, or viewers, set posting rules for each creator, and see a history of who did what.',
  },
];

export default function LandingPage() {
  const { plans } = useAuth();
  const [openFaq, setOpenFaq] = useState<number | null>(0);

  return (
    <div className="min-h-screen bg-background text-foreground">
      <PublicNavbar />

      <main>
        {/* SECTION 2: HERO + REAL PRODUCT PIPELINE VISUALIZATION */}
        <section className="border-b border-border">
          <div className="mx-auto max-w-[1280px] px-4 py-16 sm:px-6 lg:py-24">
            <div className="grid gap-12 lg:grid-cols-12 lg:items-center">
              <div className="lg:col-span-6 space-y-6">
                <div className="inline-flex items-center gap-2 rounded-full border border-border bg-card px-3 py-1 text-xs text-muted-foreground">
                  <span className="h-1.5 w-1.5 rounded-full bg-primary" />
                  <span>Stream clipping and posting for creators and agencies</span>
                </div>

                <h1 className="font-display text-4xl font-semibold tracking-tight sm:text-5xl lg:text-[54px] leading-[1.05]">
                  One stream. Infinite shorts. Zero distribution chaos.
                </h1>

                <p className="max-w-xl text-base leading-relaxed text-muted-foreground">
                  Turn streams into captioned short clips that follow your campaign rules, then post
                  the ones you approve to every major social platform from one place.
                </p>

                <div className="flex flex-wrap items-center gap-3 pt-1">
                  <Button size="lg" className="h-11 px-6 font-medium" asChild>
                    <Link href="/register">
                      Start Clipping Free <ArrowRight className="ml-2 h-4 w-4" />
                    </Link>
                  </Button>
                  <Button size="lg" variant="outline" className="h-11 px-6" asChild>
                    <Link href="/product">Explore the Platform</Link>
                  </Button>
                </div>

                <div className="grid grid-cols-3 gap-4 border-t border-border pt-6 text-xs">
                  <div>
                    <div className="font-mono font-semibold text-foreground">4 Presets</div>
                    <div className="text-muted-foreground mt-0.5">Captions timed to every word</div>
                  </div>
                  <div>
                    <div className="font-mono font-semibold text-foreground">6 Sound effects</div>
                    <div className="text-muted-foreground mt-0.5">Added on every cut</div>
                  </div>
                  <div>
                    <div className="font-mono font-semibold text-foreground">You approve</div>
                    <div className="text-muted-foreground mt-0.5">Nothing posts without a yes</div>
                  </div>
                </div>
              </div>

              {/* Authentic Product Pipeline Representation */}
              <div className="lg:col-span-6">
                <div className="rounded-lg border border-border bg-card overflow-hidden">
                  <div className="flex items-center justify-between border-b border-border px-4 py-2.5 text-[11px] font-mono text-muted-foreground">
                    <span>Clip preview</span>
                    <span className="text-foreground">Ready to review</span>
                  </div>

                  <div className="grid sm:grid-cols-12 divide-y sm:divide-y-0 sm:divide-x divide-border">
                    {/* Left: Vertical 9:16 Clip Surface */}
                    <div className="sm:col-span-5 p-4 flex flex-col justify-between bg-background/60">
                      <div className="flex items-center justify-between text-[10px] font-mono text-muted-foreground">
                        <span>Vertical 9:16</span>
                        <span>00:22s</span>
                      </div>
                      <div className="my-6 space-y-3">
                        <div className="rounded border border-border bg-card p-3 text-center space-y-1">
                          <div className="text-[10px] font-mono uppercase text-muted-foreground">
                            Gameplay
                          </div>
                          <div className="h-12 rounded bg-secondary/70 flex items-center justify-center text-[11px] font-mono text-muted-foreground">
                            Main view
                          </div>
                        </div>
                        <div className="rounded border border-primary/50 bg-background px-2.5 py-2 text-center">
                          <span className="font-display text-xs font-bold tracking-wide uppercase">
                            &ldquo;GTA 6 <span className="text-primary">MARATHON</span> TONIGHT&rdquo;
                          </span>
                          <div className="text-[10px] font-mono text-muted-foreground mt-0.5">
                            High energy captions
                          </div>
                        </div>
                        <div className="rounded border border-border bg-card p-2 text-center">
                          <div className="text-[10px] font-mono uppercase text-muted-foreground">
                            Facecam
                          </div>
                        </div>
                      </div>
                      <div className="flex items-center justify-between text-[10px] font-mono text-muted-foreground">
                        <span>Sound: whoosh + pop</span>
                        <span>No logos</span>
                      </div>
                    </div>

                    {/* Right: Compliance, Approval & Destinations */}
                    <div className="sm:col-span-7 p-4 space-y-4">
                      <div className="space-y-1.5">
                        <div className="flex items-center justify-between text-xs">
                          <span className="font-medium">Brand-safety check</span>
                          <Badge className="font-mono text-[10px]">100 / 100 Passed</Badge>
                        </div>
                        <div className="space-y-1 text-[11px] text-muted-foreground">
                          <div className="flex items-center justify-between">
                            <span>Required topic match</span>
                            <span className="font-mono text-foreground">GTA, marathon</span>
                          </div>
                          <div className="flex items-center justify-between">
                            <span>Banned words</span>
                            <span className="font-mono text-foreground">None found</span>
                          </div>
                          <div className="flex items-center justify-between">
                            <span>No-logo rule</span>
                            <span className="font-mono text-foreground">Passed</span>
                          </div>
                        </div>
                      </div>

                      <div className="border-t border-border pt-3 space-y-2">
                        <div className="text-xs font-medium">Approval &amp; posting</div>
                        <div className="space-y-1.5 text-[11px]">
                          {[
                            { acct: '@agency.reels', plat: 'Instagram Reels', mode: 'Needs approval' },
                            { acct: '@agency.tiktok', plat: 'TikTok', mode: 'Auto-post on' },
                            { acct: '@agency.shorts', plat: 'YouTube Shorts', mode: 'Needs approval' },
                          ].map((d) => (
                            <div
                              key={d.acct}
                              className="flex items-center justify-between rounded border border-border px-2.5 py-1.5 bg-background/50"
                            >
                              <div>
                                <div className="font-medium text-foreground">{d.acct}</div>
                                <div className="text-[10px] text-muted-foreground">{d.plat}</div>
                              </div>
                              <span className="font-mono text-[10px] text-muted-foreground">{d.mode}</span>
                            </div>
                          ))}
                        </div>
                      </div>
                    </div>
                  </div>
                </div>
              </div>
            </div>
          </div>
        </section>

        {/* SECTION 3: PLATFORM SUPPORT (SOURCE VS DESTINATION) */}
        <section className="border-b border-border bg-card/40">
          <div className="mx-auto max-w-[1280px] px-4 py-10 sm:px-6">
            <div className="grid gap-6 md:grid-cols-2 md:divide-x divide-border">
              <div className="space-y-2.5">
                <div className="text-[11px] font-mono uppercase tracking-wider text-muted-foreground">
                  Clip streams from
                </div>
                <div className="flex flex-wrap gap-2">
                  {['Twitch', 'YouTube', 'Kick'].map((p) => (
                    <span
                      key={p}
                      className="rounded border border-border bg-background px-3 py-1.5 text-xs font-medium"
                    >
                      {p}
                    </span>
                  ))}
                </div>
              </div>
              <div className="md:pl-8 space-y-2.5">
                <div className="text-[11px] font-mono uppercase tracking-wider text-muted-foreground">
                  Post clips to
                </div>
                <div className="flex flex-wrap gap-2">
                  {['Instagram Reels', 'TikTok', 'YouTube Shorts', 'X'].map((p) => (
                    <span
                      key={p}
                      className="rounded border border-border bg-background px-3 py-1.5 text-xs font-medium"
                    >
                      {p}
                    </span>
                  ))}
                </div>
              </div>
            </div>
          </div>
        </section>

        {/* SECTION 4: PROBLEM AND SOLUTION */}
        <section className="border-b border-border">
          <div className="mx-auto max-w-[1280px] px-4 py-20 sm:px-6 space-y-12">
            <div className="max-w-2xl space-y-3">
              <div className="text-xs font-mono uppercase tracking-wider text-muted-foreground">
                Why Clip Network Exists
              </div>
              <h2 className="font-display text-3xl sm:text-4xl font-semibold tracking-tight">
                Clipping is easy. Posting everywhere is not.
              </h2>
            </div>

            <div className="divide-y divide-border border-y border-border">
              {[
                {
                  problem: 'Manual clipping workflows',
                  issue:
                    'Downloading VODs, re-timing captions by hand, adding sound effects, and exporting separate files for every account wastes hours per stream.',
                  solution:
                    'Add the stream once. We find the moments, time the captions to the speech, add sound effects, and show you the progress of every clip.',
                },
                {
                  problem: 'Campaign compliance mistakes',
                  issue:
                    'A single off-topic clip, banned keyword, or accidental watermark can disqualify an entire sponsored creator campaign.',
                  solution:
                    'Every clip is checked against your required topics, banned words, clickbait filters, and no-logo rule before it can be queued.',
                },
                {
                  problem: 'Fragmented publishing operations',
                  issue:
                    'Agencies juggle spreadsheets, shared logins, and duplicate uploads across dozens of fan and clipping pages.',
                  solution:
                    'Set posting rules per creator, connect accounts securely without sharing passwords, and post each approved clip exactly once.',
                },
              ].map((row) => (
                <div key={row.problem} className="grid gap-6 py-8 md:grid-cols-12">
                  <div className="md:col-span-4">
                    <h3 className="font-display text-lg font-semibold">{row.problem}</h3>
                  </div>
                  <div className="md:col-span-4 text-sm text-muted-foreground leading-relaxed">
                    <div className="text-[11px] font-mono uppercase text-destructive mb-1">The problem</div>
                    {row.issue}
                  </div>
                  <div className="md:col-span-4 text-sm leading-relaxed">
                    <div className="text-[11px] font-mono uppercase text-primary mb-1">Clip Network</div>
                    {row.solution}
                  </div>
                </div>
              ))}
            </div>
          </div>
        </section>

        {/* SECTION 5: 5-STEP PRODUCT WORKFLOW */}
        <section id="how-it-works" className="border-b border-border bg-card/30">
          <div className="mx-auto max-w-[1280px] px-4 py-20 sm:px-6 space-y-12">
            <div className="flex flex-col sm:flex-row sm:items-end justify-between gap-4">
              <div className="space-y-2 max-w-xl">
                <div className="text-xs font-mono uppercase tracking-wider text-muted-foreground">
                  How it works
                </div>
                <h2 className="font-display text-3xl sm:text-4xl font-semibold tracking-tight">
                  Five steps from stream to feed.
                </h2>
              </div>
              <Button variant="outline" size="sm" asChild>
                <Link href="/product">See the full tour →</Link>
              </Button>
            </div>

            <div className="grid gap-px bg-border border border-border md:grid-cols-5">
              {WORKFLOW_STEPS.map((s) => (
                <div key={s.num} className="bg-background p-6 space-y-3">
                  <div className="font-mono text-xs text-primary">{s.num}</div>
                  <h3 className="font-display text-base font-semibold">{s.title}</h3>
                  <p className="text-xs leading-relaxed text-muted-foreground">{s.desc}</p>
                </div>
              ))}
            </div>
          </div>
        </section>

        {/* SECTION 6: DIFFERENTIATED CORE FEATURES */}
        <section id="features" className="border-b border-border">
          <div className="mx-auto max-w-[1280px] px-4 py-20 sm:px-6 space-y-12">
            <div className="max-w-2xl space-y-2">
              <div className="text-xs font-mono uppercase tracking-wider text-muted-foreground">
                Features
              </div>
              <h2 className="font-display text-3xl sm:text-4xl font-semibold tracking-tight">
                Built for people who clip every day.
              </h2>
            </div>

            <div className="grid gap-6 lg:grid-cols-12">
              <div className="lg:col-span-7 rounded-lg border border-border bg-card p-6 sm:p-8 flex flex-col justify-between space-y-6">
                <div className="space-y-2">
                  <div className="flex items-center gap-2 text-xs font-mono text-muted-foreground">
                    <Film className="h-3.5 w-3.5 text-primary" />
                    <span>CAPTIONS &amp; VERTICAL FRAMING</span>
                  </div>
                  <h3 className="font-display text-2xl font-semibold">
                    Captions that keep up with the speaker.
                  </h3>
                  <p className="text-sm text-muted-foreground max-w-xl">
                    Choose from <span className="font-medium text-foreground">High energy</span>,{' '}
                    <span className="font-medium text-foreground">Bold creator</span>,{' '}
                    <span className="font-medium text-foreground">Clean minimal</span>, and{' '}
                    <span className="font-medium text-foreground">Podcast</span> caption styles, with
                    a facecam split or a centered vertical layout.
                  </p>
                </div>
                <div className="rounded border border-border bg-background p-4 font-mono text-[11px] text-muted-foreground space-y-1">
                  <div>We are live on the GTA 6 marathon</div>
                  <div>tonight and chat is going wild!</div>
                </div>
              </div>

              <div className="lg:col-span-5 rounded-lg border border-border bg-card p-6 sm:p-8 space-y-5">
                <div className="flex items-center gap-2 text-xs font-mono text-muted-foreground">
                  <Volume2 className="h-3.5 w-3.5 text-primary" />
                  <span>SOUND EFFECTS</span>
                </div>
                <h3 className="font-display text-2xl font-semibold">
                  Sound effects on every cut, no stock packs needed.
                </h3>
                <p className="text-sm text-muted-foreground">
                  Automatically adds whoosh, pop, riser, boom, chime, and glitch sounds where the
                  scene changes.
                </p>
                <div className="flex flex-wrap gap-1.5 pt-2">
                  {['Whoosh', 'Pop', 'Riser', 'Boom', 'Chime', 'Glitch'].map((sfx) => (
                    <span
                      key={sfx}
                      className="rounded border border-border bg-background px-2.5 py-1 font-mono text-[11px]"
                    >
                      {sfx}
                    </span>
                  ))}
                </div>
              </div>

              <div className="lg:col-span-4 rounded-lg border border-border bg-card p-6 space-y-3">
                <Sliders className="h-4 w-4 text-primary" />
                <h3 className="font-display text-lg font-semibold">Creator Management</h3>
                <p className="text-xs leading-relaxed text-muted-foreground">
                  Keep each creator’s channels, default layout, caption style, and campaign rules
                  in one place, separate for every client.
                </p>
              </div>

              <div className="lg:col-span-4 rounded-lg border border-border bg-card p-6 space-y-3">
                <GitBranch className="h-4 w-4 text-primary" />
                <h3 className="font-display text-lg font-semibold">Post to many accounts</h3>
                <p className="text-xs leading-relaxed text-muted-foreground">
                  Send any creator’s clips to one account or dozens, with a minimum brand-safety
                  score, custom hashtags, and caption templates for each.
                </p>
              </div>

              <div className="lg:col-span-4 rounded-lg border border-border bg-card p-6 space-y-3">
                <Send className="h-4 w-4 text-primary" />
                <h3 className="font-display text-lg font-semibold">Track every clip</h3>
                <p className="text-xs leading-relaxed text-muted-foreground">
                  See where each clip is, how long it took, and cancel or retry it without ever
                  posting the same clip twice.
                </p>
              </div>
            </div>
          </div>
        </section>

        {/* SECTION 7: APPROVAL & COMPLIANCE DIFFERENTIATOR */}
        <section className="border-b border-border bg-card/30">
          <div className="mx-auto max-w-[1280px] px-4 py-20 sm:px-6">
            <div className="grid gap-10 lg:grid-cols-12 lg:items-center">
              <div className="lg:col-span-6 space-y-4">
                <div className="flex items-center gap-2 text-xs font-mono uppercase tracking-wider text-primary">
                  <ShieldCheck className="h-4 w-4" />
                  <span>Brand Safety</span>
                </div>
                <h2 className="font-display text-3xl sm:text-4xl font-semibold tracking-tight">
                  Automation without losing control.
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
                      <CheckCircle2 className="mt-0.5 h-4 w-4 shrink-0 text-primary" />
                      <span>{item}</span>
                    </li>
                  ))}
                </ul>
              </div>

              <div className="lg:col-span-6 rounded-lg border border-border bg-background p-6 space-y-4">
                <div className="text-xs font-mono uppercase text-muted-foreground">
                  What happens to each clip
                </div>
                <div className="space-y-3 text-xs">
                  <div className="flex items-center justify-between rounded border border-border p-3">
                    <span className="font-mono">1. Brand-safety check</span>
                    <Badge variant="outline">Score 70+ and no rule broken</Badge>
                  </div>
                  <div className="flex items-center justify-between rounded border border-border p-3">
                    <span className="font-mono">2. Approval queue</span>
                    <Badge variant="secondary">Waiting for approval (default)</Badge>
                  </div>
                  <div className="flex items-center justify-between rounded border border-primary/60 bg-primary/5 p-3">
                    <span className="font-mono">3. You approve (or auto-post is on)</span>
                    <Badge>Approved → Ready to post</Badge>
                  </div>
                </div>
              </div>
            </div>
          </div>
        </section>

        {/* SECTION 8: USE CASES */}
        <section className="border-b border-border">
          <div className="mx-auto max-w-[1280px] px-4 py-20 sm:px-6 space-y-10">
            <h2 className="font-display text-3xl font-semibold tracking-tight">
              Built for every layer of the clipping economy.
            </h2>
            <div className="grid gap-6 sm:grid-cols-2 lg:grid-cols-4">
              {[
                {
                  role: 'Solo Clippers',
                  value: 'Turn long streams into captioned shorts with sound effects for your fan pages, without hours of editing.',
                },
                {
                  role: 'Creator Agencies',
                  value: 'Give each client its own workspace, control who can do what, set posting rules per creator, and review clips in batches.',
                },
                {
                  role: 'Campaign Managers',
                  value: 'Make sure sponsor talking points are covered and banned words and logos are kept out before clips post.',
                },
                {
                  role: 'Social Media Teams',
                  value: 'Keep final sign-off in one approval queue, with no double posts and a full history of who approved what.',
                },
              ].map((u) => (
                <div key={u.role} className="border-t-2 border-border pt-4 space-y-2">
                  <h3 className="font-display text-base font-semibold">{u.role}</h3>
                  <p className="text-xs leading-relaxed text-muted-foreground">{u.value}</p>
                </div>
              ))}
            </div>
          </div>
        </section>

        {/* SECTION 9: LIVE PRICING PREVIEW (FROM BACKEND SAAS_PLANS) */}
        <section className="border-b border-border bg-card/30">
          <div className="mx-auto max-w-[1280px] px-4 py-20 sm:px-6 space-y-10">
            <div className="flex flex-col sm:flex-row sm:items-end justify-between gap-4">
              <div className="space-y-2">
                <div className="text-xs font-mono uppercase tracking-wider text-muted-foreground">
                  Pricing
                </div>
                <h2 className="font-display text-3xl sm:text-4xl font-semibold tracking-tight">
                  Simple monthly plans. No surprises.
                </h2>
              </div>
              <Button variant="outline" asChild>
                <Link href="/pricing">Compare Plans</Link>
              </Button>
            </div>

            <div className="grid gap-5 md:grid-cols-2 lg:grid-cols-4">
              {plans.map((p) => (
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
                    <div className="border-t border-border pt-3 space-y-1.5 text-xs font-mono">
                      <div>{p.monthlyClipLimit.toLocaleString()} clips / month</div>
                      <div>{p.maxCreators} creators • {p.maxSocialAccounts} social accounts</div>
                      <div>{p.apiKeysAllowed} API key{p.apiKeysAllowed === 1 ? '' : 's'}</div>
                    </div>
                    <ul className="space-y-1.5 pt-2 text-xs text-muted-foreground">
                      {p.features.map((f) => (
                        <li key={f} className="flex items-start gap-2">
                          <Check className="mt-0.5 h-3.5 w-3.5 shrink-0 text-primary" />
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
                    <Link href="/register">Start with {p.name}</Link>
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
              <div className="text-xs font-mono uppercase tracking-wider text-muted-foreground">FAQ</div>
              <h2 className="font-display text-3xl font-semibold tracking-tight">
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

        {/* SECTION 11: FINAL CTA */}
        <section>
          <div className="mx-auto max-w-[1280px] px-4 py-20 sm:px-6 text-center space-y-6">
            <h2 className="mx-auto max-w-2xl font-display text-3xl sm:text-4xl font-semibold tracking-tight">
              Your creators are already streaming. Start turning those streams into clips.
            </h2>
            <p className="mx-auto max-w-lg text-sm text-muted-foreground">
              Start on the Free plan with 10 clips a month, no credit card required. Upgrade anytime
              as you grow.

            </p>
            <Button size="lg" className="h-11 px-7 font-medium" asChild>
              <Link href="/register">
                Create Your Free Workspace <ArrowRight className="ml-2 h-4 w-4" />
              </Link>
            </Button>
          </div>
        </section>
      </main>

      <PublicFooter />
    </div>
  );
}
