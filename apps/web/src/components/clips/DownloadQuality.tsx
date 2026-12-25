'use client';

import React, { useEffect, useState } from 'react';
import Link from 'next/link';
import { SAAS_PLANS } from '@clip-network/shared/client';
import { Button } from '@/components/ui/button';
import { Dialog } from '@/components/ui/dialog';
import { useAuth } from '@/components/providers/AuthProvider';
import { checkoutHref } from '@/lib/upgrade';

/** The month's HD clips on a plan that limits them (Free); null for a plan that does not. */
export interface HdStanding { limit: number | null; left: number | null }
export type DownloadChoice = 'HD' | 'STANDARD' | null;

let ask: ((standing: HdStanding) => Promise<DownloadChoice>) | null = null;

/** Asks which quality to save a clip in. Null when the person closed the question. */
export const askDownloadQuality = (standing: HdStanding): Promise<DownloadChoice> => ask?.(standing) ?? Promise.resolve('STANDARD');

/** The question itself, mounted once by the app shell so every download button shares it. */
export function DownloadQuality() {
  const { workspace } = useAuth();
  const [open, setOpen] = useState<(HdStanding & { resolve: (choice: DownloadChoice) => void }) | null>(null);
  useEffect(() => {
    ask = (standing) => new Promise((resolve) => setOpen({ ...standing, resolve }));
    return () => { ask = null; };
  }, []);
  const settle = (choice: DownloadChoice) => {
    open?.resolve(choice);
    setOpen(null);
  };
  const left = open?.left ?? 0;
  const overdue = workspace?.limitsRestricted;
  return (
    <Dialog
      open={Boolean(open)}
      onClose={() => settle(null)}
      title={left > 0 ? 'Save without a watermark?' : 'You have used your HD clips'}
      description={left > 0
        ? `In full HD, with no watermark. You have ${left} of ${open?.limit} left this month.`
        : overdue ? 'Every clip is in full HD with no watermark again when your payment goes through.'
          : `New ones come next month. On Starter every clip is in full HD with no watermark, for $${SAAS_PLANS.STARTER.priceMonthlyUsd} a month.`}
      footer={(
        <>
          <Button variant="ghost" size="sm" onClick={() => settle('STANDARD')}>Save with watermark</Button>
          {left > 0
            ? <Button size="sm" onClick={() => settle('HD')} autoFocus>Save in HD</Button>
            : (
              <Button size="sm" asChild>
                <Link href={overdue ? '/settings/billing' : checkoutHref('STARTER')} onClick={() => settle(null)}>{overdue ? 'Open billing' : 'Get Starter'}</Link>
              </Button>
            )}
        </>
      )}
    />
  );
}
