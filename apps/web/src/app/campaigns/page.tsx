'use client';

import React, { useCallback, useEffect, useState } from 'react';
import Link from 'next/link';
import { ChevronRight, Megaphone, Plus, UserPlus } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Badge } from '@/components/ui/badge';
import { CountBadge } from '@/components/ui/status-badge';
import { AppShell } from '@/components/layout/AppShell';
import { PublishTabs } from '@/components/layout/PublishTabs';
import { EmptyState } from '@/components/ui/empty-state';
import { Skeleton, SkeletonRegion } from '@/components/ui/skeleton';
import { PageStack, Section } from '@/components/ui/section';
import { useAuth } from '@/components/providers/AuthProvider';
import { apiRequest } from '@/lib/saas-types';
import { LoadError } from '@/components/ui/alert';
import {
  CAMPAIGN_STATUS_LABELS,
  campaignStatusVariant,
  describeDates,
  errorText,
  type CampaignSummary,
} from '@/lib/campaigns';

export default function CampaignsPage() {
  const { token, workspaceRole } = useAuth();
  const [campaigns, setCampaigns] = useState<CampaignSummary[]>([]);
  const [loadState, setLoadState] = useState<'loading' | 'ready' | 'error'>('loading');
  const [loadError, setLoadError] = useState('');
  // Role is unknown until the session loads; only hide the button once we know the person can't use it.
  const canManage = workspaceRole === null || workspaceRole === 'OWNER' || workspaceRole === 'ADMIN';

  const load = useCallback(async () => {
    if (!token) return;
    setLoadState((state) => (state === 'error' ? 'loading' : state));
    const res = await apiRequest<CampaignSummary[]>('/api/v1/campaigns', { token });
    if (res.ok && res.json.data) {
      setCampaigns(res.json.data);
      setLoadState('ready');
    } else {
      setLoadError(errorText(res.json.error, 'Could not load your campaigns.'));
      setLoadState('error');
    }
  }, [token]);

  useEffect(() => {
    void load();
  }, [load]);

  const custom = campaigns.filter((c) => !c.isCreatorDefault);
  const creatorRules = campaigns.filter((c) => c.isCreatorDefault);

  return (
    <AppShell
      title="Campaigns"
      subtitle="Rules for each brand deal, and which clips pass them."
      // With no campaigns the empty state holds the only button to make one, so the header does not repeat it.
      actions={canManage && !(loadState === 'ready' && custom.length === 0) && (
        <Button size="sm" asChild>
          <Link href="/campaigns/new"><Plus className="mr-1 h-3.5 w-3.5" aria-hidden /> New campaign</Link>
        </Button>
      )}
    >
      <PublishTabs />
      <PageStack>
        {loadState === 'error' && (
          <LoadError message={loadError} onRetry={() => void load()} />
        )}
        {loadState === 'loading' ? (
          <Section id="campaigns" title="Brand deals">
            <SkeletonRegion label="Loading campaigns" className="divide-y divide-border overflow-hidden rounded-xl border border-border surface">
              {Array.from({ length: 3 }, (_, i) => (
                <div key={i} className="flex items-center justify-between gap-4 p-4">
                  <div className="flex-1 space-y-2"><Skeleton className="h-4 w-48" /><Skeleton className="h-3 w-72 max-w-full" /></div>
                  <Skeleton className="hidden h-6 w-40 sm:block" />
                </div>
              ))}
            </SkeletonRegion>
          </Section>
        ) : loadState === 'ready' && (
          <>
            <Section id="campaigns" title="Brand deals" count={custom.length}>
              {custom.length === 0 ? (
                <EmptyState
                  compact
                  icon={Megaphone}
                  title="No campaigns yet"
                  description="Add a campaign for each brand deal: the creators it covers and the rules every clip must follow."
                  action={canManage ? { label: 'Create a campaign', href: '/campaigns/new', icon: Plus } : undefined}
                />
              ) : (
                <CampaignList campaigns={custom} />
              )}
            </Section>
            <Section id="creator-rules" title="Creator rules" count={creatorRules.length}
              description="Set on each creator page. They check every clip of that creator.">
              {creatorRules.length === 0 ? (
                <EmptyState
                  compact
                  icon={UserPlus}
                  title="No creator rules yet"
                  description="Each creator you add gets their own rules here."
                  action={{ label: 'Add a creator', href: '/creators', icon: UserPlus }}
                />
              ) : (
                <CampaignList campaigns={creatorRules} />
              )}
            </Section>
          </>
        )}
      </PageStack>
    </AppShell>
  );
}

function CampaignList({ campaigns }: { campaigns: CampaignSummary[] }) {
  return (
    <div className="divide-y divide-border overflow-hidden rounded-xl border border-border surface">
      {campaigns.map((c) => (
        <Link
          key={c.id}
          href={c.results.needsReview > 0 ? `/campaigns/${c.id}#report` : `/campaigns/${c.id}`}
          className="group flex flex-wrap items-center justify-between gap-4 p-4 transition-colors duration-150 ease-out motion-reduce:transition-none hover:bg-secondary/40 focus-visible:bg-secondary/40 focus-visible:outline-hidden focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring"
        >
          <div className="min-w-0 space-y-1">
            <div className="flex flex-wrap items-center gap-2">
              <span className="text-sm font-medium">{c.name}</span>
              <Badge variant={campaignStatusVariant(c.status)}>{CAMPAIGN_STATUS_LABELS[c.status] ?? c.status}</Badge>
            </div>
            <div className="flex flex-wrap gap-x-3 gap-y-1 text-xs text-muted-foreground">
              {c.brand && <span>{c.brand}</span>}
              <span>{describeDates(c.startsAt, c.endsAt)}</span>
              <span>{c.ruleCount === 1 ? '1 rule' : `${c.ruleCount} rules`}</span>
              <span className="truncate">
                {c.creators.length ? c.creators.map((cr) => cr.displayName).join(', ') : 'No creators yet'}
              </span>
            </div>
          </div>
          <div className="flex flex-wrap items-center gap-2 text-xs">
            {/* A row of zeros says nothing: only counts with clips behind them show. */}
            {c.results.passed > 0 && <CountBadge tone="success" label="Passed" count={c.results.passed} />}
            {c.results.needsReview > 0 && <CountBadge tone="warning" label="Needs review" count={c.results.needsReview} />}
            {c.results.failed > 0 && <CountBadge tone="danger" label="Failed" count={c.results.failed} />}
            {c.results.passed + c.results.needsReview + c.results.failed === 0 && <span className="text-muted-foreground">No clips checked yet</span>}
            <span className="ml-1 inline-flex items-center gap-0.5 font-medium text-muted-foreground group-hover:text-foreground">
              {c.results.needsReview > 0 ? 'Review clips' : 'Open'}
              <ChevronRight aria-hidden className="h-3.5 w-3.5 transition-transform duration-150 ease-out motion-reduce:transition-none group-hover:translate-x-0.5" />
            </span>
          </div>
        </Link>
      ))}
    </div>
  );
}
