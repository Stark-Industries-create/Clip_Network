import React from 'react';
import { CalendarClock, Captions, ShieldCheck, Sparkles, Upload, UsersRound } from 'lucide-react';
import { PublicFooter, PublicNavbar } from '@/components/layout/PublicChrome';
import { ClosingBand, PageHero } from '@/components/layout/PublicSections';

/**
 * Every feature on one page, grouped by the job it does. Each line is true of the product today; the
 * walkthrough of how they fit together is on /product (How it works).
 */
const GROUPS: { code: string; icon: typeof Upload; title: string; points: string[] }[] = [
  {
    code: '01',
    icon: Upload,
    title: 'Bring in any long video',
    points: [
      'Follow YouTube, Twitch and Kick channels; new videos come in on their own',
      'Upload a file or import a link: podcasts, interviews, webinars, classes',
    ],
  },
  {
    code: '02',
    icon: Sparkles,
    title: 'Find the best moments',
    points: [
      'AI suggests the strongest moments, each with a score',
      'Or pick the start and end yourself, and add a hook title',
    ],
  },
  {
    code: '03',
    icon: Captions,
    title: 'Edit without editing',
    points: [
      'Captions timed to every word, in 10 styles or one you describe',
      'Sound effects on the cuts; vertical, square or landscape',
      'Export to Premiere Pro or DaVinci Resolve when you want to finish by hand',
    ],
  },
  {
    code: '04',
    icon: ShieldCheck,
    title: 'Stay on brand',
    points: [
      'Required topics, banned words, no clickbait and no added logos',
      'Every clip is scored out of 100; one that breaks a rule cannot post',
    ],
  },
  {
    code: '05',
    icon: CalendarClock,
    title: 'Approve and post',
    points: [
      'An approval queue by default; Autopilot only for accounts you choose',
      'Post to TikTok, YouTube Shorts, Instagram Reels, Facebook Reels and X on a calendar',
      'Each clip goes to each account once, with a history of where it went live',
    ],
  },
  {
    code: '06',
    icon: UsersRound,
    title: 'Work as a team',
    points: [
      'Owners, admins, members and viewers, with a record of who approved what',
      'A client role that sees and approves only its own campaigns',
      'Up to 500 creators and 500 social accounts on Enterprise',
    ],
  },
];

export default function FeaturesPage() {
  return (
    <div className="min-h-screen bg-background text-foreground">
      <PublicNavbar />
      <PageHero code="00:01" label="Features" title="Everything it does.">
        From one long video to clips posted on five apps, in six jobs.
      </PageHero>

      <main className="border-b border-border">
        <div className="mx-auto grid max-w-[1200px] gap-4 px-4 py-16 sm:px-6 md:grid-cols-2 lg:grid-cols-3 lg:py-20">
          {GROUPS.map((group) => {
            const Icon = group.icon;
            return (
              <section
                key={group.code}
                aria-labelledby={`feature-${group.code}`}
                className="group relative flex flex-col gap-4 overflow-hidden rounded-lg border border-border bg-card p-6 transition-[transform,border-color] duration-300 hover:-translate-y-1 hover:border-[hsl(75_95%_52%)]/60 motion-reduce:transition-none motion-reduce:hover:translate-y-0"
              >
                <div className="flex items-center justify-between">
                  <span className="flex h-10 w-10 items-center justify-center rounded-md bg-foreground/5 transition-colors group-hover:bg-[hsl(75_95%_52%)] group-hover:text-black">
                    <Icon className="h-5 w-5" aria-hidden />
                  </span>
                  <span className="font-mono text-xs text-primary">{group.code}</span>
                </div>
                <h2 id={`feature-${group.code}`} className="font-display text-xl font-semibold">{group.title}</h2>
                <ul className="space-y-2 text-sm leading-relaxed text-muted-foreground">
                  {group.points.map((point) => (
                    <li key={point} className="flex gap-2.5">
                      <span aria-hidden className="mt-2 h-1 w-1 shrink-0 rounded-full bg-foreground/40" />
                      {point}
                    </li>
                  ))}
                </ul>
                <span aria-hidden className="absolute inset-x-0 bottom-0 h-[3px] origin-left scale-x-0 bg-[hsl(75_95%_52%)] transition-transform duration-500 group-hover:scale-x-100 motion-reduce:transition-none" />
              </section>
            );
          })}
        </div>
      </main>

      <ClosingBand title={<>Try every feature <span className="italic">free.</span></>} secondary={{ href: '/product', label: 'See how it works' }}>
        10 clips a month on the Free plan, with every editing style, brand check and approval.
      </ClosingBand>
      <PublicFooter />
    </div>
  );
}
