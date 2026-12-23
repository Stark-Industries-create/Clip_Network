import React from 'react';
import { AudienceMedia } from './AudienceMedia';

/** Who it is for, one true sentence each. No customer names, quotes or usage numbers. */
const AUDIENCES: { who: string; line: string; media: { src: string; poster: string; position?: string } }[] = [
  {
    who: 'Clippers',
    line: 'Follow every channel you clip. New videos come in on their own, into one queue.',
    media: { src: '/media/audience/clippers.mp4', poster: '/media/audience/clippers.jpg', position: 'center 20%' },
  },
  {
    who: 'Creators',
    line: 'Turn one episode into a week of shorts, captioned in your style.',
    media: { src: '/media/audience/creators.mp4', poster: '/media/audience/creators.jpg' },
  },
  {
    who: 'Agencies',
    line: 'Run up to 500 creators from one workspace, each with their own rules and approvals.',
    media: { src: '/media/audience/agencies.mp4', poster: '/media/audience/agencies.jpg' },
  },
];

export function AudienceCards() {
  return (
    <ul className="grid gap-8 md:grid-cols-3 md:gap-6">
      {AUDIENCES.map((a) => (
        <li key={a.who}>
          <article className="group space-y-4">
            <AudienceMedia {...a.media} />
            <div className="space-y-1.5">
              <h3 className="font-display text-xl font-semibold">{a.who}</h3>
              <p className="text-base leading-relaxed text-muted-foreground">{a.line}</p>
            </div>
          </article>
        </li>
      ))}
    </ul>
  );
}
