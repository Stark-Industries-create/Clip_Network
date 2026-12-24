'use client';

import { SAAS_PLANS } from '@clip-network/shared/client';
import { useAutomationHref, useAutomationPlan } from '@/components/PlanOffer';
import React from 'react';
import Link from 'next/link';
import { Button } from '@/components/ui/button';
import { friendlyError } from '@/lib/humanize';
import type { Offer, ReplayStatus } from '@/lib/replay-page';
import { upgradeHref } from '@/lib/upgrade';
import { once } from './NowPlaying';

/**
 * What a recording still offers once its clips are there, in one ruled list under them. Only the first row may be the
 * page's main action, and only when the bar under the player has none (`lead`).
 */
export function ReplayOffers({ status, offers, lead, busy, clipsLeft, planTier, onMore, onWatch }: {
  status: ReplayStatus; offers: Offer[]; lead: boolean; busy: Offer | null; clipsLeft: number | null; planTier: string | null | undefined;
  onMore: () => void; onWatch: () => void;
}) {
  const automation = useAutomationPlan();
  const starterHref = useAutomationHref();
  if (!offers.length) return null;
  const name = status.creator.displayName;
  const moments = status.momentsCount ?? 0;
  return (
    <ul aria-label="More from this recording" className="divide-y divide-border rounded-lg border border-border surface">
      {offers.map((offer, index) => {
        const look = { size: 'lg', variant: lead && index === 0 ? 'default' : 'outline', className: 'w-full' } as const;
        const [title, words, button] = {
          more: [
            status.video.automationError ?? 'More moments found in this recording.',
            `Each extra clip counts toward your monthly clips${clipsLeft === null ? '' : ` (${clipsLeft} left)`}.`,
            <Button key="b" {...look} disabled={busy !== null} onClick={once(onMore)}>{busy === 'more' ? 'Starting…' : 'Make more clips'}</Button>,
          ],
          pick: [
            `${moments} ${moments === 1 ? 'moment' : 'moments'} left to pick`, null,
            <Button key="b" {...look} asChild><Link href={`/clips/new/video/${status.video.id}`}>Pick moments</Link></Button>,
          ],
          upgrade: [
            friendlyError(status.video.automationError, 'More moments from this recording wait for room in your plan.'), null,
            <Button key="b" {...look} asChild><Link href={upgradeHref(planTier)}>Upgrade</Link></Button>,
          ],
          watch: !automation ? [
            'Clip the next one too?', `Starter clips every new video from ${name} by itself, ${SAAS_PLANS.STARTER.monthlyClipLimit} clips a month for $${SAAS_PLANS.STARTER.priceMonthlyUsd}.`,
            <Button key="b" {...look} asChild><Link href={starterHref}>Get Starter</Link></Button>,
          ] : [
            'Clip the next stream too?', `When ${name} finishes a broadcast, it is clipped the same way and you get one alert.`,
            <Button key="b" {...look} disabled={busy !== null} onClick={once(onWatch)}>{busy === 'watch' ? 'Turning on…' : 'Auto-clip my next stream'}</Button>,
          ],
          another: [
            'Have another video?', null,
            <Button key="b" {...look} asChild><Link href="/clips/new">Clip another video</Link></Button>,
          ],
        }[offer];
        return (
          <li key={offer} className="space-y-3 p-4">
            <div className="space-y-0.5">
              <p className="text-sm font-medium [overflow-wrap:anywhere]">{title}</p>
              {words && <p className="text-xs text-muted-foreground">{words}</p>}
            </div>
            {button}
          </li>
        );
      })}
    </ul>
  );
}
