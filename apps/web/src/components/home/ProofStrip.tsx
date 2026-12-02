import React from 'react';
import { Facebook, Instagram, Twitch, Twitter, Youtube } from 'lucide-react';

/**
 * Right under the hero: what the product does in numbers (each one true of the product today), and the
 * platforms it clips from and posts to, with their marks.
 */

const FACTS = [
  { value: '~1 min', label: 'to the first clips from a long stream' },
  { value: '10', label: 'editing styles, or describe your own' },
  { value: '5', label: 'places to post, each account once' },
  { value: '100%', label: 'of clips brand-checked before they post' },
];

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
