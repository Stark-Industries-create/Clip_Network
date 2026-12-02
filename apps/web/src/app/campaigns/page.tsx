'use client';

import React, { useCallback, useEffect, useState } from 'react';
import Link from 'next/link';
import { Plus } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Badge } from '@/components/ui/badge';
import { CountBadge } from '@/components/ui/status-badge';
import { AppShell } from '@/components/layout/AppShell';
import { useAuth } from '@/components/providers/AuthProvider';
import { apiRequest } from '@/lib/saas-types';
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
      subtitle="Set the rules each brand deal needs, and see which clips pass the brand check."
      breadcrumb="DISTRIBUTION / CAMPAIGNS"
      actions={canManage && (
        <Button size="sm" asChild>
          <Link href="/campaigns/new"><Plus className="mr-1 h-3.5 w-3.5" /> New campaign</Link>
        </Button>
      )}
    >
      {loadState === 'error' && (
        <div role="alert" className="mb-4 flex items-center gap-3 text-sm">
          <span>{loadError}</span>
          <Button size="sm" variant="outline" onClick={() => void load()}>Retry</Button>
        </div>
      )}
      {loadState === 'loading' ? (
        <p role="status" className="text-sm text-muted-foreground">Loading campaigns…</p>
      ) : loadState === 'ready' && (
        <div className="space-y-8">
          <section className="space-y-3">
            <h2 className="font-display text-sm font-semibold">Campaigns ({custom.length})</h2>
            {custom.length === 0 ? (
              <div className="rounded-lg border border-dashed border-border p-10 text-center space-y-2">
                <p className="text-sm font-medium">No campaigns yet</p>
                <p className="text-xs text-muted-foreground">
                  Create a campaign for a brand deal: pick the creators it covers and the rules every clip must follow.
                </p>
              </div>
            ) : (
              <CampaignList campaigns={custom} />
            )}
          </section>
          <section className="space-y-3">
            <div>
              <h2 className="font-display text-sm font-semibold">Creator rules ({creatorRules.length})</h2>
              <p className="text-xs text-muted-foreground">Each creator&apos;s own rules from the creator page. They check every clip of that creator.</p>
            </div>
            {creatorRules.length === 0 ? (
              <p className="text-xs text-muted-foreground">
                Creator rules appear here once you <Link className="text-primary underline" href="/creators">add a creator</Link>.
              </p>
            ) : (
              <CampaignList campaigns={creatorRules} />
            )}
          </section>
        </div>
      )}
    </AppShell>
  );
}

function CampaignList({ campaigns }: { campaigns: CampaignSummary[] }) {
  return (
    <div className="divide-y divide-border rounded-lg border border-border bg-card">
      {campaigns.map((c) => (
        <Link key={c.id} href={`/campaigns/${c.id}`} className="flex flex-wrap items-center justify-between gap-4 p-4 hover:bg-secondary/40">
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
            <CountBadge tone="success" label="Passed" count={c.results.passed} />
            <CountBadge tone="warning" label="Needs review" count={c.results.needsReview} />
            <CountBadge tone="danger" label="Failed" count={c.results.failed} />
          </div>
        </Link>
      ))}
    </div>
  );
}
