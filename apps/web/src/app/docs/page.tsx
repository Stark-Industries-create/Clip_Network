'use client';

import React from 'react';
import Link from 'next/link';
import { PublicFooter, PublicNavbar } from '@/components/layout/PublicChrome';
import { API_BASE } from '@/lib/saas-types';
import { ClosingBand, PageHero } from '@/components/layout/PublicSections';
import { hrefFor } from '@/lib/hosts';

export default function DocsPage() {
  return (
    <div className="min-h-screen bg-background text-foreground">
      <PublicNavbar />
      <PageHero code="00:01" label="Help" title="Help guide.">
        How to add creators, set brand rules, approve clips and post them, step by step.
      </PageHero>
      <main className="mx-auto max-w-[1100px] px-4 py-16 sm:px-6 grid gap-12 lg:grid-cols-12">
        <aside className="lg:col-span-3 space-y-1 text-sm lg:sticky lg:top-24 lg:self-start">
          <div className="mb-3 font-mono text-xs text-muted-foreground">On this page</div>
          {[
            ['#getting-started', 'Getting started'],
            ['#brand-rules', 'Brand rules'],
            ['#approval', 'Approval and Autopilot'],
            ['#posting-rules', 'Posting rules and clip history'],
            ['#billing', 'Plans and limits'],
            ['#privacy', 'Security and privacy'],
            ['#api-reference', 'Connect other apps'],
          ].map(([href, label]) => (
            <a key={href} href={href} className="block py-1 text-muted-foreground hover:text-foreground">
              {label}
            </a>
          ))}
        </aside>

        <article className="lg:col-span-9 space-y-12 text-sm leading-relaxed">
          <section id="getting-started" className="space-y-3">
            <h2 className="font-poster text-3xl">Getting started</h2>
            <p className="text-muted-foreground">
              Clip Network turns Twitch, YouTube and Kick streams into short vertical clips with
              captions and sound effects, then posts the ones you approve to YouTube Shorts, TikTok,
              Instagram Reels, Facebook Reels and X. Everything you add stays private to your
              workspace and your team.
            </p>
            <ol className="list-decimal pl-5 space-y-1.5 text-muted-foreground">
              <li>
                Create an account on the{' '}
                <Link href={hrefFor('/register')} className="text-primary hover:underline">sign-up page</Link> and
                follow the setup steps.
              </li>
              <li>
                Add a Twitch, YouTube or Kick creator on the <span className="text-foreground">Creators</span>{' '}
                page and set their brand rules.
              </li>
              <li>
                Connect your social accounts on the <span className="text-foreground">Social accounts</span>{' '}
                page. With one creator and one account, clips go there automatically; otherwise choose
                which creators each account posts clips from on the same page.
              </li>
              <li>
                Clips are made from each new recording. Check them in the{' '}
                <span className="text-foreground">Approval queue</span> and approve the ones to post.
              </li>
            </ol>
          </section>

          <section id="brand-rules" className="space-y-3 border-t border-border pt-8">
            <h2 className="font-poster text-3xl">Brand rules</h2>
            <p className="text-muted-foreground">
              Every clip is checked against the rules you set for its creator or campaign and given a
              score out of 100. A clip fails if it doesn&apos;t mention any of your required topics, uses
              a banned word, has a clickbait-style caption, or adds a logo when logos are not allowed.
              Clips that fail are blocked from posting, and the clip&apos;s page tells you exactly which
              rule it broke so you can fix it.
            </p>
          </section>

          <section id="approval" className="space-y-3 border-t border-border pt-8">
            <h2 className="font-poster text-3xl">Approval and Autopilot</h2>
            <p className="text-muted-foreground">
              With Autopilot off, clips that pass your brand rules wait in the{' '}
              <span className="text-foreground">Approval queue</span> until an Owner, Admin or Member of
              your team approves or rejects them. With Autopilot on, clips that pass are approved (at once,
              or when nobody reviewed them in the time you chose) and posted; flagged clips still wait for a
              person. Each social account can be left out of Autopilot on the Social accounts page.
            </p>
          </section>

          <section id="posting-rules" className="space-y-3 border-t border-border pt-8">
            <h2 className="font-poster text-3xl">Posting rules and clip history</h2>
            <p className="text-muted-foreground">
              Posting rules decide which connected accounts each creator&apos;s clips are sent to; set them
              on the Social accounts page or a creator&apos;s page. The history view on the{' '}
              <span className="text-foreground">Clips</span> page shows every clip with its status and
              brand-check score, and each post shows where and when it went live. A clip is never
              uploaded twice to the same account, even if a post has to be retried.
            </p>
          </section>

          <section id="billing" className="space-y-3 border-t border-border pt-8">
            <h2 className="font-poster text-3xl">Plans and limits</h2>
            <p className="text-muted-foreground">
              Each plan includes a number of recording hours checked for clips each month and a longest
              recording it accepts. When you reach the limit, new recordings are not checked until your next billing
              period starts or you upgrade on the{' '}
              <Link href={hrefFor('/pricing')} className="text-primary hover:underline">pricing page</Link>.
              Payments are handled by Paddle, our reseller and merchant of record, and your plan changes only after the payment is
              confirmed.
            </p>
          </section>

          <section id="privacy" className="space-y-3 border-t border-border pt-8">
            <h2 id="terms" className="font-display text-xl font-semibold">Security, privacy and terms</h2>
            <p className="text-muted-foreground">
              Your password is never stored in readable form. When you connect a social account you sign
              in on that platform, so we never see that password, and the connection is stored encrypted
              and never shown in your browser. Team roles (Owner, Admin, Member and Viewer) control who
              can change settings and who can approve clips. See our{' '}
              <Link href={hrefFor('/privacy')} className="text-primary hover:underline">Privacy Policy</Link> and{' '}
              <Link href={hrefFor('/terms')} className="text-primary hover:underline">Terms of Service</Link> for
              details.
            </p>
          </section>

          <section id="api-reference" className="space-y-3 border-t border-border pt-8">
            <div className="text-xs font-mono text-muted-foreground">
              Optional
            </div>
            <h2 className="font-poster text-3xl">Connect other apps</h2>
            <p className="text-muted-foreground">
              You don&apos;t need this section to use Clip Network. It is for teams who want another app
              or tool to add clips to their workspace. Create a key on{' '}
              <Link href={hrefFor('/settings/api-keys')} className="text-primary hover:underline">Settings &gt; API keys</Link>{' '}
              and paste it into that app. If you are setting it up yourself, the example below shows how a
              clip is sent.
            </p>
            <pre className="overflow-x-auto rounded-md border border-border bg-card p-4 font-mono text-xs">
{`curl -X POST ${API_BASE}/api/v1/clips/ingest \\
  -H "Content-Type: application/json" \\
  -H "X-Api-Key: cn_live_YOUR_WORKSPACE_KEY" \\
  -d '{
    "creatorId": "CREATOR_UUID",
    "sourceUrl": "https://www.twitch.tv/videos/123456789",
    "title": "Stream highlight",
    "startSec": 120,
    "endSec": 145,
    "transcriptText": "We are live on the GTA 6 marathon tonight!",
    "captionStyle": "HIGH_ENERGY",
    "layout": "SPLIT_FACECAM_BOTTOM",
    "enableSfx": true
  }'`}
            </pre>
            <p className="text-muted-foreground">
              When the workspace has used its monthly clips, new clips are refused until the next month or
              an upgrade (the app receives{' '}
              <code className="font-mono text-foreground">402 QUOTA_EXCEEDED</code>).
            </p>
          </section>
          <section id="credits" className="space-y-2 border-t border-border pt-6">
            <h2 className="font-display text-lg font-semibold">Credits</h2>
            <p className="text-muted-foreground">
              Emoji graphics in clips: <a className="underline underline-offset-4" href="https://github.com/jdecked/twemoji">Twemoji</a>,
              Copyright 2020 Twitter, Inc and other contributors, licensed under{' '}
              <a className="underline underline-offset-4" href="https://creativecommons.org/licenses/by/4.0/">CC-BY 4.0</a>.
            </p>
            <p className="text-muted-foreground">
              Sound effects: <a className="underline underline-offset-4" href="https://kenney.nl">Kenney</a> (CC0, public domain).
            </p>
          </section>
        </article>
      </main>
      <ClosingBand title={<>Ready to <span className="italic">clip?</span></>} secondary={{ href: hrefFor('/pricing'), label: 'See plans' }}>
        Free for 10 clips a month, no card needed.
      </ClosingBand>
      <PublicFooter />
    </div>
  );
}
