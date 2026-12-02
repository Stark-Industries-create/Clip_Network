import React from 'react';
import { Building2, Check, Facebook, Instagram, Twitch, Twitter, UserRound, Youtube } from 'lucide-react';

/**
 * Right under the hero: what the product does in numbers (each one true of the product today), and the
 * platforms it clips from and posts to, with their marks.
 */

const FACTS = [
  { key: 'speed', value: '~1 min', label: 'to the first clips from a long stream' },
  { key: 'styles', value: '10', label: 'editing styles, or describe your own' },
  { key: 'destinations', value: '5', label: 'places to post, each account once' },
  { key: 'checked', value: '100%', label: 'of clips brand-checked before they post' },
] as const;

type FactKey = (typeof FACTS)[number]['key'];

function Mark({ name }: { name: string }) {
  const icon = {
    Twitch: <Twitch className="h-4 w-4" />,
    YouTube: <Youtube className="h-4 w-4" />,
    'YouTube Shorts': <Youtube className="h-4 w-4" />,
    'Instagram Reels': <Instagram className="h-4 w-4" />,
    'Facebook Reels': <Facebook className="h-4 w-4" />,
    X: <Twitter className="h-4 w-4" />,
  }[name] ?? <span className="font-display text-[10px] font-bold">{name === 'TikTok' ? 'TT' : name.slice(0, 1)}</span>;
  return (
    <span className="inline-flex h-8 items-center gap-2 rounded-full border border-border bg-background px-3 text-xs font-medium">
      <span className="text-muted-foreground" aria-hidden>{icon}</span>
      {name}
    </span>
  );
}

export function ProofStrip() {
  return (
    <section aria-label="Clip Network at a glance" className="border-b border-border bg-card/40">
      <div className="mx-auto max-w-[1280px] space-y-8 px-4 py-10 sm:px-6">
        <dl className="grid grid-cols-2 gap-6 lg:grid-cols-4">
          {FACTS.map((fact) => (
            <div key={fact.label} className="space-y-1">
              <dt className="sr-only">{fact.label}</dt>
              <dd className="font-display text-3xl font-semibold tracking-tight text-primary sm:text-4xl">{fact.value}</dd>
              <dd className="text-sm text-muted-foreground">{fact.label}</dd>
            </div>
          ))}
        </dl>
        <div className="grid gap-6 border-t border-border pt-8 md:grid-cols-2 md:divide-x md:divide-border">
          <div className="space-y-2.5">
            <div className="text-xs uppercase tracking-wider text-muted-foreground">Clip streams from</div>
            <div className="flex flex-wrap gap-2">{['Twitch', 'YouTube', 'Kick'].map((p) => <Mark key={p} name={p} />)}</div>
          </div>
          <div className="space-y-2.5 md:pl-8">
            <div className="text-xs uppercase tracking-wider text-muted-foreground">Post clips to</div>
            <div className="flex flex-wrap gap-2">
              {['TikTok', 'YouTube Shorts', 'Instagram Reels', 'Facebook Reels', 'X'].map((p) => <Mark key={p} name={p} />)}
            </div>
          </div>
        </div>
      </div>
    </section>
  );
}

/**
 * Results by audience: what the product does for a creator and for an agency. Every line describes the
 * product as it is today (no customer names, quotes or usage numbers), and each column leads with one of
 * the true facts above.
 */
const AUDIENCES: { id: string; icon: typeof UserRound; who: string; title: string; facts: FactKey[]; points: string[] }[] = [
  {
    id: 'creators',
    icon: UserRound,
    who: 'For creators',
    title: 'Every stream becomes a week of shorts, without the editing.',
    facts: ['speed', 'styles'],
    points: [
      'Paste your channel once; we clip its newest broadcast and every new one after it',
      'Captions follow every word in your style, with sound effects on the cuts',
      'Approve once and each clip posts to TikTok, Shorts, Reels, Facebook Reels and X',
    ],
  },
  {
    id: 'agencies',
    icon: Building2,
    who: 'For agencies',
    title: 'Many creators, one workspace, your brand rules on every clip.',
    facts: ['checked', 'destinations'],
    points: [
      'Up to 50 creators and 50 social accounts on Pro, 500 of each on Enterprise',
      'Owners, admins, members and viewers, with an approval queue and a history of who approved what',
      'Required topics, banned words and a no-logo rule per creator, checked before anything posts',
    ],
  },
];

export function AudienceResults() {
  return (
    <div className="grid gap-4 md:grid-cols-2 lg:gap-5">
      {AUDIENCES.map((a) => {
        const Icon = a.icon;
        return (
          <article key={a.id} aria-labelledby={`audience-${a.id}`} className="flex min-w-0 flex-col gap-5 rounded-2xl border border-border bg-card/60 p-5 sm:p-6">
            <div className="space-y-2">
              <div className="flex items-center gap-2 text-xs font-medium uppercase tracking-wider text-primary">
                <Icon className="h-4 w-4" aria-hidden /> {a.who}
              </div>
              <h3 id={`audience-${a.id}`} className="font-display text-xl font-semibold leading-snug">{a.title}</h3>
            </div>
            <dl className="grid grid-cols-2 gap-4 border-y border-border py-4">
              {a.facts.map((key) => {
                const fact = FACTS.find((f) => f.key === key)!;
                return (
                  <div key={key} className="min-w-0 space-y-1">
                    <dt className="sr-only">{fact.label}</dt>
                    <dd className="font-display text-2xl font-semibold tracking-tight text-foreground sm:text-3xl">{fact.value}</dd>
                    <dd className="text-xs leading-snug text-muted-foreground">{fact.label}</dd>
                  </div>
                );
              })}
            </dl>
            <ul className="space-y-2.5 text-sm">
              {a.points.map((point) => (
                <li key={point} className="flex items-start gap-2.5">
                  <Check className="mt-0.5 h-4 w-4 shrink-0 text-primary" aria-hidden />
                  <span className="text-muted-foreground">{point}</span>
                </li>
              ))}
            </ul>
          </article>
        );
      })}
    </div>
  );
}
