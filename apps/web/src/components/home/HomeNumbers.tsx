'use client';

import React, { useMemo } from 'react';
import { SplitBar, Sparkline, StatTile } from '@/components/ui/viz';
import type { ClipSummary } from '@/lib/saas-types';
import { dailyCounts } from '@/lib/viz-math';

const DAYS = 30;

/**
 * Home's numbers as pictures: where the finished clips stand (one split bar), and clips approved and posts out over
 * the last 30 days (trend lines). Each tile opens the page with those items.
 */
export function HomeNumbers({ summary }: { summary: ClipSummary }) {
  const now = useMemo(() => new Date(), []);
  const approvedDays = useMemo(() => dailyCounts(summary.approvedAt, DAYS, now), [summary.approvedAt, now]);
  const postedDays = useMemo(() => dailyCounts(summary.publishedAt, DAYS, now), [summary.publishedAt, now]);
  const approved30 = approvedDays.reduce((a, b) => a + b, 0);
  const posted30 = postedDays.reduce((a, b) => a + b, 0);
  const other = Math.max(0, summary.completed - summary.approved - summary.awaitingReview);
  return (
    <section aria-label="Your numbers" className="grid gap-3 sm:grid-cols-3">
      <StatTile label="Finished clips" value={summary.completed} href="/clips">
        <SplitBar label="Where the finished clips stand" parts={[
          { key: 'approved', label: 'Approved', value: summary.approved, tone: 'success' },
          { key: 'waiting', label: 'Waiting', value: summary.awaitingReview, tone: 'warning' },
          { key: 'other', label: 'Other', value: other, tone: 'faint' },
        ]} />
      </StatTile>
      <StatTile label="Approved, last 30 days" value={approved30} hint={`${summary.approved} in all`} href="/clips?status=approved">
        <Sparkline points={approvedDays} label="Clips approved per day" tone="success" />
      </StatTile>
      <StatTile label="Posts out, last 30 days" value={posted30} hint={`${summary.posted} in all`} href="/analytics">
        <Sparkline points={postedDays} label="Posts per day" />
      </StatTile>
    </section>
  );
}
