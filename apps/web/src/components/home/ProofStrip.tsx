import React from 'react';
import { Building2, Check, Scissors, UserRound } from 'lucide-react';
import { AudienceMedia } from './AudienceMedia';

/**
 * What the product does in numbers, each one true of the product today. The platforms are shown in the
 * signal path just above, so they are not listed again here.
 */

const FACTS = [
  { key: 'speed', value: '~1 min', label: 'to the first clips from a long stream' },
  { key: 'styles', value: '10', label: 'editing styles, or describe your own' },
  { key: 'destinations', value: '5', label: 'places to post, each account once' },
  { key: 'checked', value: '100%', label: 'of clips brand-checked before they post' },
] as const;


/**
 * A spec sheet rather than a wall of big numbers: each fact on one ruled row, label in mono, value plain.
 * Reads like equipment specs, which suits a tool people run every day.
 */
export function ProofStrip() {
  return (
    <section aria-label="Clip Network at a glance" className="border-b border-border">
      <div className="mx-auto max-w-[1280px] px-4 py-10 sm:px-6">
        <dl className="grid grid-cols-2 gap-px overflow-hidden rounded-lg border border-border bg-border lg:grid-cols-4">
          {FACTS.map((fact) => (
            <div key={fact.key} className="flex flex-col gap-1 bg-background p-4 sm:p-5">
              <dt className="font-poster text-3xl text-foreground sm:text-4xl">{fact.value}</dt>
              <dd className="text-sm text-muted-foreground">{fact.label}</dd>
            </div>
          ))}
        </dl>
      </div>
    </section>
  );
}

/**
 * Results by audience: what the product does for a solo clipper, a creator and an agency. Every line describes the
 * product as it is today (no customer names, quotes or usage numbers).
 */
const AUDIENCES: {
  id: string;
  icon: typeof UserRound;
  who: string;
  title: string;
  points: string[];
  /** Own clip and still for this card only (Pexels), never reused elsewhere on the site. */
  media: { src: string; poster: string; label: string; position?: string };
}[] = [
  {
    id: 'clippers',
    icon: Scissors,
    who: 'For clippers',
    media: { src: '/media/audience/clippers.mp4', poster: '/media/audience/clippers.jpg', label: '12 pages · 1 queue', position: 'center 20%' },
    title: 'Clip for more creators without more hours.',
    points: [
      'Follow every channel you clip; new videos come in on their own',
      'One queue and one calendar for every page you run',
    ],
  },
  {
    id: 'creators',
    icon: UserRound,
    who: 'For creators',
    media: { src: '/media/audience/creators.mp4', poster: '/media/audience/creators.jpg', label: 'Podcast · 1h episode' },
    title: 'Every stream, podcast or long video becomes a week of shorts.',
    points: [
      'Captions on every word, in your style',
      'Approve once; it posts to all 5 apps',
    ],
  },
  {
    id: 'agencies',
    icon: Building2,
    who: 'For agencies',
    media: { src: '/media/audience/agencies.mp4', poster: '/media/audience/agencies.jpg', label: '50 creators · 1 workspace' },
    title: 'Many creators, one workspace, your brand rules on every clip.',
    points: [
      'Up to 50 creators on Pro, 500 on Enterprise',
      'Team roles, approvals and brand rules per creator',
    ],
  },
];

export function AudienceResults() {
  return (
    <div className="grid gap-4 md:grid-cols-3 lg:gap-5">
      {AUDIENCES.map((a) => {
        const Icon = a.icon;
        return (
          <article
            key={a.id}
            aria-labelledby={`audience-${a.id}`}
            className="group relative flex min-w-0 flex-col gap-5 overflow-hidden rounded-lg border border-border bg-card p-5 transition-[transform,border-color,box-shadow] duration-300 ease-out hover:-translate-y-1 hover:border-[hsl(75_95%_52%)]/60 hover:shadow-[0_18px_40px_-20px_hsl(75_95%_52%/0.45)] sm:p-6 motion-reduce:transition-none motion-reduce:hover:translate-y-0"
          >
            <AudienceMedia {...a.media} />
            {/* A lime bar runs along the bottom edge on hover, like a progress bar on a clip. */}
            <span aria-hidden className="absolute inset-x-0 bottom-0 h-[3px] origin-left scale-x-0 bg-[hsl(75_95%_52%)] transition-transform duration-500 ease-out group-hover:scale-x-100 motion-reduce:transition-none" />
            <div className="space-y-2">
              <div className="flex items-center gap-2 font-mono text-xs text-muted-foreground">
                <Icon className="h-4 w-4 transition-colors group-hover:text-[hsl(75_95%_52%)]" aria-hidden /> {a.who}
              </div>
              <h3 id={`audience-${a.id}`} className="font-display text-xl font-semibold leading-snug">{a.title}</h3>
            </div>
            <ul className="space-y-2.5 text-sm">
              {a.points.map((point) => (
                <li key={point} className="flex items-start gap-2.5">
                  <Check className="mt-0.5 h-4 w-4 shrink-0 text-muted-foreground transition-colors duration-300 group-hover:text-[hsl(75_95%_52%)]" aria-hidden />
                  <span className="text-muted-foreground transition-colors duration-300 group-hover:text-foreground/85">{point}</span>
                </li>
              ))}
            </ul>
          </article>
        );
      })}
    </div>
  );
}
