'use client';

import React from 'react';
import Link from 'next/link';
import type { GlobeCountry, GlobePulse } from './Globe';
import { countryName, formatMoney, formatNumber, timeAgo } from './format';
import { planLabel } from '@/components/admin/admin-labels';
import { cn } from '@/lib/utils';

/** GET /api/v1/admin/console/globe (apps/api/src/admin-console-routes.ts). */
export type GlobeData = {
  hours: number;
  countries: GlobeCountry[];
  recent: Array<{
    id: string; kind: 'payment' | 'payment_failed' | 'refund' | 'signup' | 'signin'; country: string | null; at: string;
    amountCents?: number; currency?: string; plan?: string;
  }>;
  coverage: { events: number; located: number };
  /** Every event in the period, located or not, per UTC hour (24 hours) or day. Missing from older API builds. */
  timeline?: {
    stepHours: number;
    points: Array<{ start: string; signups: number; signIns: number; payments: number; failed: number; refunds: number; revenueCents: number }>;
  };
  sources: { proxyHeader: boolean; rangeFile: boolean; rangeFileLoaded: boolean; rangeCount: number };
  paymentsConfigured: boolean;
};

const KIND_LABEL: Record<GlobeData['recent'][number]['kind'], string> = {
  payment: 'Payment',
  payment_failed: 'Payment failed',
  refund: 'Refund',
  signup: 'New account',
  signin: 'Signed in',
};

export function toPulses(recent: GlobeData['recent']): GlobePulse[] {
  return recent.filter((e) => e.country).map((e) => ({
    id: e.id,
    country: e.country!,
    kind: e.kind === 'payment' ? 'payment' : e.kind === 'signup' ? 'signup' : e.kind === 'signin' ? 'signin' : 'other',
  }));
}

/** Where countries come from, and what to switch on when nothing is located. */
export function LocationNote({ data }: { data: GlobeData }) {
  const { sources, coverage } = data;
  if (!sources.proxyHeader && !sources.rangeFileLoaded) {
    return (
      <p className="text-xs leading-relaxed text-muted-foreground">
        No location source is switched on, so new sign-ins have no country yet. Countries come from the country header your
        CDN adds, or from a local IP range file on the server; nothing is sent to anyone else. See{' '}
        <Link href="/admin/health" className="underline underline-offset-2 hover:text-foreground">System health</Link>.
      </p>
    );
  }
  if (coverage.events && !coverage.located) {
    return (
      <p className="text-xs leading-relaxed text-muted-foreground">
        None of the {formatNumber(coverage.events)} events in this period has a country: no country header arrives with visits
        {sources.rangeFileLoaded ? ' and the IP range file did not match them' : ', and there is no IP range file on the server'}. The counts and the
        list are complete; only the map is empty. See{' '}
        <Link href="/admin/health" className="underline underline-offset-2 hover:text-foreground">System health</Link>.
      </p>
    );
  }
  if (coverage.events && coverage.located < coverage.events) {
    return (
      <p className="font-mono text-xs text-muted-foreground">
        {formatNumber(coverage.located)} of {formatNumber(coverage.events)} events have a country. The rest are in the counts and the list, not on the map.
      </p>
    );
  }
  return null;
}

export function EventFeed({ recent, limit }: { recent: GlobeData['recent']; limit?: number }) {
  const rows = limit ? recent.slice(0, limit) : recent;
  return (
    <ol className="divide-y divide-border" aria-label="Recent events">
      {rows.map((event) => (
        <li key={event.id} className="flex items-center gap-3 px-4 py-2.5 text-sm">
          <span
            aria-hidden
            className={cn(
              'h-2 w-2 shrink-0 rounded-full',
              event.kind === 'payment' ? 'bg-success' : event.kind === 'payment_failed' ? 'bg-destructive'
                : event.kind === 'signup' ? 'bg-foreground' : 'bg-muted-foreground',
            )}
          />
          <span className="min-w-0 flex-1">
            <span className="block truncate">
              {KIND_LABEL[event.kind]}
              {event.amountCents !== undefined && (
                <span className="font-mono text-muted-foreground"> · {formatMoney(event.amountCents, event.currency)}{event.plan ? ` · ${planLabel(event.plan)}` : ''}</span>
              )}
            </span>
            <span className="block truncate text-xs text-muted-foreground">{countryName(event.country)}</span>
          </span>
          <time dateTime={event.at} className="shrink-0 font-mono text-xs text-muted-foreground">{timeAgo(event.at)}</time>
        </li>
      ))}
    </ol>
  );
}
