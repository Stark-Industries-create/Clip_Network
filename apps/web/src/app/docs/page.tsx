'use client';

import React from 'react';
import Link from 'next/link';
import { PublicFooter, PublicNavbar } from '@/components/layout/PublicChrome';
import { API_BASE } from '@/lib/saas-types';

export default function DocsPage() {
  return (
    <div className="min-h-screen bg-background text-foreground">
      <PublicNavbar />
      <main className="mx-auto max-w-[1100px] px-4 py-16 sm:px-6 grid gap-12 lg:grid-cols-12">
        <aside className="lg:col-span-3 space-y-2 text-xs">
          <div className="font-mono uppercase text-muted-foreground mb-3">Documentation</div>
          {[
            ['#getting-started', 'Getting Started'],
            ['#brand-rules', 'Brand Rules'],
            ['#approval', 'Approval Before Posting'],
            ['#posting-rules', 'Posting Rules & Clip History'],
            ['#billing', 'Plans & Clip Limits'],
            ['#privacy', 'Security & Privacy'],
            ['#api-reference', 'For Developers: API'],
          ].map(([href, label]) => (
            <a key={href} href={href} className="block py-1 text-muted-foreground hover:text-foreground">
              {label}
            </a>
          ))}
        </aside>

        <article className="lg:col-span-9 space-y-12 text-sm leading-relaxed">
          <section id="getting-started" className="space-y-3">
            <h1 className="font-display text-3xl font-semibold">Clip Network Help Guide</h1>
            <p className="text-muted-foreground">
              Clip Network turns Twitch, YouTube and Kick streams into short vertical clips with
              captions and sound effects, then posts the ones you approve to YouTube Shorts, TikTok,
              Instagram Reels, Facebook Reels and X. Everything you add stays private to your
              workspace and your team.
            </p>
            <ol className="list-decimal pl-5 space-y-1.5 text-muted-foreground">
              <li>
                Create an account on the{' '}
                <Link href="/register" className="text-primary hover:underline">sign-up page</Link> and
                follow the setup steps.
              </li>
              <li>
                Add a Twitch, YouTube or Kick creator on the <span className="text-foreground">Creators</span>{' '}
                page and set their brand rules.
              </li>
              <li>
                Connect your social accounts on the <span className="text-foreground">Social Accounts</span>{' '}
                page, then choose where each creator&apos;s clips go on the{' '}
                <span className="text-foreground">Posting Rules</span> page.
              </li>
              <li>
                Make a clip from <span className="text-foreground">New Clip</span>, check it, and approve it
                for posting.
              </li>
            </ol>
          </section>

          <section id="brand-rules" className="space-y-3 border-t border-border pt-8">
            <h2 className="font-display text-xl font-semibold">Brand Rules</h2>
            <p className="text-muted-foreground">
              Every clip is checked against the rules you set for its creator or campaign and given a
              score out of 100. A clip fails if it doesn&apos;t mention any of your required topics, uses
              a banned word, has a clickbait-style caption, or adds a logo when logos are not allowed.
              Clips that fail are blocked from posting, and the clip&apos;s page tells you exactly which
              rule it broke so you can fix it.
            </p>
          </section>

          <section id="approval" className="space-y-3 border-t border-border pt-8">
            <h2 className="font-display text-xl font-semibold">Approval Before Posting</h2>
            <p className="text-muted-foreground">
              Automatic posting is off for every social account you connect. Clips that pass your brand
              rules wait in the <span className="text-foreground">Approval Queue</span> until an Owner,
              Admin or Member of your team approves or rejects them. You can turn on automatic posting
              for an account later if you want approved clips to go out without a manual step.
            </p>
          </section>

          <section id="posting-rules" className="space-y-3 border-t border-border pt-8">
            <h2 className="font-display text-xl font-semibold">Posting Rules &amp; Clip History</h2>
            <p className="text-muted-foreground">
              Posting rules decide which connected accounts each creator&apos;s clips are sent to.{' '}
              <span className="text-foreground">Clip History</span> shows every clip with its status and
              brand-check score, and each post shows where and when it went live. A clip is never
              uploaded twice to the same account, even if a post has to be retried.
            </p>
          </section>

          <section id="billing" className="space-y-3 border-t border-border pt-8">
            <h2 className="font-display text-xl font-semibold">Plans &amp; Clip Limits</h2>
            <p className="text-muted-foreground">
              Each plan includes a set number of clips per month. When you reach your limit, you
              can&apos;t make new clips until your next billing period starts or you upgrade on the{' '}
              <Link href="/pricing" className="text-primary hover:underline">pricing page</Link>.
              Payments are handled securely by Stripe, and your plan changes only after the payment is
              confirmed.
            </p>
          </section>

          <section id="privacy" className="space-y-3 border-t border-border pt-8">
            <h2 id="terms" className="font-display text-xl font-semibold">Security, Privacy &amp; Terms</h2>
            <p className="text-muted-foreground">
              Your password is never stored in readable form. When you connect a social account you sign
              in on that platform, so we never see that password, and the connection is stored encrypted
              and never shown in your browser. Team roles (Owner, Admin, Member and Viewer) control who
              can change settings and who can approve clips. See our{' '}
              <Link href="/privacy" className="text-primary hover:underline">Privacy Policy</Link> and{' '}
              <Link href="/terms" className="text-primary hover:underline">Terms of Service</Link> for
              details.
            </p>
          </section>

          <section id="api-reference" className="space-y-3 border-t border-border pt-8">
            <div className="text-xs font-mono uppercase tracking-wider text-muted-foreground">
              For developers
            </div>
            <h2 className="font-display text-xl font-semibold">REST API Reference</h2>
            <p className="text-muted-foreground">
              You don&apos;t need this section to use Clip Network. It is for teams who want to send
              clips from their own tools. Authenticate requests with a workspace API key created at{' '}
              <code className="font-mono text-foreground">/settings/api-keys</code> using the{' '}
              <code className="font-mono text-foreground">X-Api-Key</code> header.
            </p>
            <pre className="overflow-x-auto rounded-md border border-border bg-card p-4 font-mono text-xs">
{`curl -X POST ${API_BASE}/api/v1/clips/ingest \\
  -H "Content-Type: application/json" \\
  -H "X-Api-Key: cn_live_YOUR_WORKSPACE_KEY" \\
  -d '{
    "creatorId": "CREATOR_UUID",
    "sourceUrl": "https://www.twitch.tv/videos/2933767012",
    "title": "Lacy GTA 6 Marathon Highlight",
    "startSec": 120,
    "endSec": 145,
    "transcriptText": "We are live on the GTA 6 marathon tonight!",
    "captionStyle": "HIGH_ENERGY",
    "layout": "SPLIT_FACECAM_BOTTOM",
    "enableSfx": true
  }'`}
            </pre>
            <p className="text-muted-foreground">
              When the workspace has used its monthly clip limit, this request returns HTTP{' '}
              <code className="font-mono text-foreground">402 QUOTA_EXCEEDED</code>.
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
      <PublicFooter />
    </div>
  );
}
