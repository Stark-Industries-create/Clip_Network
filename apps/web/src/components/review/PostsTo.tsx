'use client';

import * as React from 'react';
import Link from 'next/link';
import { BrandLogo } from '@/components/home/BrandLogo';
import { Skeleton } from '@/components/ui/skeleton';
import { Tooltip } from '@/components/ui/tooltip';
import type { ClipDestinations } from '@/components/clips/ReviewCard';
import { cn } from '@/lib/utils';
import { atHandle, brandOf, splitDestinations } from './review-ui';

export { atHandle, brandOf, splitDestinations } from './review-ui';

type Destination = ClipDestinations['destinations'][number];

export interface PostsToProps {
  dest: ClipDestinations | undefined;
  destState: 'loading' | 'ready' | 'error';
  /** The clip's creator, named in the no-rule line. */
  creatorName: string | null | undefined;
  /** No social account is connected in the workspace at all, so a missing rule is not the reason. */
  noAccounts?: boolean;
  className?: string;
}

function Mark({ d, suffix }: { d: Destination; suffix?: string }) {
  const brand = brandOf(d.platform);
  const label = `${d.platformName} ${atHandle(d.handle)}${suffix ?? ''}`.trim();
  return (
    <Tooltip content={label}>
      {/* Focusable, so the handle behind each mark can be read from the keyboard as well as on hover. */}
      <span tabIndex={0} aria-label={label} className="inline-flex h-6 items-center rounded-md px-0.5 text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring">
        {brand
          ? <BrandLogo brand={brand} className="h-4 w-4 opacity-70" />
          : <span className="font-mono text-xs text-muted-foreground">{d.platformName}</span>}
      </span>
    </Tooltip>
  );
}

/**
 * Where the current clip goes once approved: one mark per account, the count, and a plain line for every account
 * that cannot take it. Shown even when all is well, so a reviewer always knows what Approve will do.
 */
export function PostsTo({ dest, destState, creatorName, noAccounts, className }: PostsToProps) {
  const label = <p className="text-[13px] text-muted-foreground">Posts to</p>;
  if (destState === 'error' && !dest) {
    return <div className={cn('space-y-1', className)}>{label}<p className="text-[13px] text-muted-foreground">Could not check where this posts.</p></div>;
  }
  if (!dest) {
    return (
      <div className={cn('space-y-1', className)}>
        {label}
        <div className="flex items-center gap-1.5">
          <span className="font-mono text-xs text-muted-foreground">Checking where this posts</span>
          <Skeleton className="h-4 w-4 rounded-md" />
          <Skeleton className="h-4 w-4 rounded-md" />
        </div>
      </div>
    );
  }
  if (dest.total === 0) {
    return (
      <div className={cn('space-y-1', className)}>
        {label}
        {noAccounts
          ? <p className="text-[13px] text-warning">No account to post to.</p>
          : (
            <p className="text-[13px] text-warning">
              No posting rule for {creatorName ?? 'this creator'}.{' '}
              <Link href="/social-accounts" className="text-foreground underline underline-offset-2">Set posting rules</Link>
            </p>
          )}
      </div>
    );
  }
  const { canPost, scheduled, blocked, warnings } = splitDestinations(dest);
  return (
    <div className={cn('space-y-1', className)}>
      {label}
      {(canPost.length > 0 || scheduled.length > 0) && (
        <div className="flex flex-wrap items-center gap-1.5">
          {canPost.map((d) => <Mark key={d.socialAccountId} d={d} />)}
          {scheduled.map((d) => <Mark key={d.socialAccountId} d={d} suffix=": already scheduled" />)}
          <span className="font-mono text-xs tabular-nums text-muted-foreground">
            {canPost.length} {canPost.length === 1 ? 'account' : 'accounts'}
          </span>
        </div>
      )}
      {canPost.length + scheduled.length + blocked.length + warnings.length === 0 && (
        <p className="text-[13px] text-foreground">
          {dest.destinations.some((d) => d.state === 'POSTED') ? 'Already posted.' : 'No account will get this clip.'}
        </p>
      )}
      {blocked.map((d) => (
        <p key={d.socialAccountId} className="text-[13px] text-warning">
          {d.platformName} {atHandle(d.handle)}: {d.reason ?? 'cannot post this clip'}
        </p>
      ))}
      {warnings.map((d) => (
        <p key={`w-${d.socialAccountId}`} className="text-[13px] text-muted-foreground">{d.platformName} {atHandle(d.handle)}: {d.warning}</p>
      ))}
    </div>
  );
}
