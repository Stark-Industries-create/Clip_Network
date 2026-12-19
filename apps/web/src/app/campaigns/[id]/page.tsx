'use client';

import React, { useCallback, useEffect, useState } from 'react';
import Link from 'next/link';
import { useParams, useRouter } from 'next/navigation';
import { ChevronDown, FileBarChart, Plus, Trash2 } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Badge } from '@/components/ui/badge';
import { Tabs, TabsContent, TabsList, TabsTrigger } from '@/components/ui/tabs';
import { AppShell } from '@/components/layout/AppShell';
import { useAuth } from '@/components/providers/AuthProvider';
import { apiRequest, type Creator } from '@/lib/saas-types';
import {
  CAMPAIGN_STATUS_LABELS,
  campaignStatusVariant,
  describeDates,
  errorText,
  type CampaignDetail,
} from '@/lib/campaigns';
import {
  CampaignFields,
  CreatorPicker,
  campaignBodyFrom,
  campaignValuesFrom,
  type CampaignFormValues,
} from '@/components/campaigns/CampaignFields';
import { RulesTab } from '@/components/campaigns/RulesTab';
import { ReportTab } from '@/components/campaigns/ReportTab';
import { ExceptionsTab } from '@/components/campaigns/ExceptionsTab';
import { Panel } from '@/components/ui/section';
import { Skeleton, SkeletonRegion } from '@/components/ui/skeleton';

const TABS = ['overview', 'creators', 'rules', 'report', 'exceptions'] as const;
type Tab = (typeof TABS)[number];
const MISSING = 'This campaign no longer exists. It may have been deleted.';

export default function CampaignDetailPage() {
  const { id } = useParams<{ id: string }>();
  const router = useRouter();
  const { token, notify, workspaceRole } = useAuth();
  const canManage = workspaceRole === null || workspaceRole === 'OWNER' || workspaceRole === 'ADMIN';
  const [campaign, setCampaign] = useState<CampaignDetail | null>(null);
  const [loadState, setLoadState] = useState<'loading' | 'ready' | 'error'>('loading');
  const [loadError, setLoadError] = useState('');
  const [tab, setTab] = useState<Tab>('overview');

  const load = useCallback(async () => {
    if (!token || !id) return;
    const res = await apiRequest<CampaignDetail>(`/api/v1/campaigns/${id}`, { token });
    if (res.ok && res.json.data) {
      setCampaign(res.json.data);
      setLoadState('ready');
    } else {
      setLoadError(res.status === 404 ? MISSING : errorText(res.json.error, 'Could not load this campaign.'));
      setLoadState('error');
    }
  }, [token, id]);

  useEffect(() => {
    void load();
  }, [load]);

  useEffect(() => {
    const fromHash = window.location.hash.replace('#', '') as Tab;
    if (TABS.includes(fromHash)) setTab(fromHash);
  }, []);

  function changeTab(next: string) {
    setTab(next as Tab);
    window.history.replaceState(null, '', `#${next}`);
  }

  return (
    <AppShell
      title={campaign?.name ?? 'Campaign'}
      subtitle={campaign ? [campaign.brand, describeDates(campaign.startsAt, campaign.endsAt)].filter(Boolean).join(' • ') : undefined}
      breadcrumb={[{ label: 'Distribute' }, { label: 'Campaigns', href: '/campaigns' }]}
      actions={campaign && (
        <div className="flex items-center gap-2">
          <Badge variant={campaignStatusVariant(campaign.status)}>{CAMPAIGN_STATUS_LABELS[campaign.status] ?? campaign.status}</Badge>
          {/* The next useful step: rules first (a campaign checks nothing without them), then the results. */}
          {canManage && campaign.rules.length === 0 ? (
            <Button size="sm" onClick={() => changeTab('rules')}>
              <Plus className="mr-1 h-3.5 w-3.5" aria-hidden /> Add a rule
            </Button>
          ) : tab !== 'report' && (
            <Button size="sm" onClick={() => changeTab('report')}>
              <FileBarChart className="mr-1 h-3.5 w-3.5" aria-hidden /> See report
            </Button>
          )}
        </div>
      )}
    >
      {loadState === 'error' && !campaign && (
        <div role="alert" className="flex items-center gap-3 text-sm">
          <span>{loadError}</span>
          {loadError === MISSING ? (
            <Link href="/campaigns" className="text-primary underline">Back to campaigns</Link>
          ) : (
            <Button size="sm" variant="outline" onClick={() => void load()}>Try again</Button>
          )}
        </div>
      )}
      {loadState === 'loading' && !campaign && (
        <SkeletonRegion label="Loading campaign" className="space-y-4">
          <Skeleton className="h-9 w-full max-w-md" />
          <Skeleton className="h-72 w-full max-w-3xl rounded-lg" />
        </SkeletonRegion>
      )}
      {campaign && (
        <>
          {loadState === 'error' && (
            <div role="alert" className="mb-4 flex items-center gap-3 text-sm">
              <span>{loadError}</span>
              <Button size="sm" variant="outline" onClick={() => void load()}>Try again</Button>
            </div>
          )}
          {(campaign.isCreatorDefault || !canManage) && (
            <p className="mb-3 text-xs text-muted-foreground">
              {campaign.isCreatorDefault && (
                <>
                  A creator&apos;s own rules: they check every clip of that creator. Topics, banned words, logos and clickbait are set on the{' '}
                  <Link className="rounded-sm text-primary underline focus-visible:outline-hidden focus-visible:ring-2 focus-visible:ring-ring" href={`/creators/${campaign.defaultForCreatorId}`}>creator page</Link>.{' '}
                </>
              )}
              {!canManage && 'Only workspace admins can change campaigns.'}
            </p>
          )}
          <Tabs value={tab} onValueChange={changeTab}>
            <TabsList className="max-w-full flex-nowrap overflow-x-auto">
              <TabsTrigger value="overview">Overview</TabsTrigger>
              <TabsTrigger value="creators">Creators</TabsTrigger>
              <TabsTrigger value="rules">Rules ({campaign.rules.length})</TabsTrigger>
              <TabsTrigger value="report">Report</TabsTrigger>
              <TabsTrigger value="exceptions">Exceptions ({campaign.exceptions.length})</TabsTrigger>
            </TabsList>
            <TabsContent value="overview">
              <OverviewTab campaign={campaign} canManage={canManage} onSaved={load}
                onDeleted={() => router.push('/campaigns')} token={token} notify={notify} />
            </TabsContent>
            <TabsContent value="creators">
              <CreatorsTab campaign={campaign} canManage={canManage} onSaved={load} token={token} notify={notify} />
            </TabsContent>
            <TabsContent value="rules">
              <RulesTab campaign={campaign} canManage={canManage} onChanged={load} />
            </TabsContent>
            <TabsContent value="report">
              <ReportTab campaign={campaign} />
            </TabsContent>
            <TabsContent value="exceptions">
              <ExceptionsTab campaign={campaign} canManage={canManage} onChanged={load} />
            </TabsContent>
          </Tabs>
        </>
      )}
    </AppShell>
  );
}

type Notify = (message: string, tone?: 'info' | 'success' | 'error') => void;

function OverviewTab({ campaign, canManage, onSaved, onDeleted, token, notify }: {
  campaign: CampaignDetail;
  canManage: boolean;
  onSaved: () => Promise<void>;
  onDeleted: () => void;
  token: string | null;
  notify: Notify;
}) {
  const [values, setValues] = useState<CampaignFormValues>(() => campaignValuesFrom(campaign));
  const [busy, setBusy] = useState(false);
  const [formError, setFormError] = useState('');
  const [confirmDelete, setConfirmDelete] = useState(false);

  async function save(e: React.FormEvent) {
    e.preventDefault();
    if (!token || busy) return;
    const built = campaignBodyFrom(values);
    if (!built.ok) {
      setFormError(built.error);
      return;
    }
    setFormError('');
    setBusy(true);
    const res = await apiRequest(`/api/v1/campaigns/${campaign.id}`, { method: 'PATCH', token, body: built.body });
    if (res.ok) {
      await onSaved();
      notify('Campaign saved.', 'success');
    } else {
      setFormError(errorText(res.json.error, 'Could not save the campaign. Try again.'));
    }
    setBusy(false);
  }

  async function remove() {
    if (!token || busy) return;
    setBusy(true);
    const res = await apiRequest(`/api/v1/campaigns/${campaign.id}`, { method: 'DELETE', token });
    if (res.ok) {
      notify('Campaign deleted. Its clips are checked again without it.', 'info');
      onDeleted();
      return;
    }
    setBusy(false);
    setConfirmDelete(false);
    setFormError(errorText(res.json.error, 'Could not delete the campaign. Try again.'));
  }

  return (
    <div className="max-w-3xl space-y-4">
      <Panel title="Campaign details">
        <form onSubmit={save} className="space-y-4">
          <CampaignFields values={values} onChange={setValues} disabled={busy || !canManage} />
          {formError && <p role="alert" className="text-sm text-destructive">{formError}</p>}
          {canManage && (
            <div className="flex justify-end border-t border-border pt-4">
              <Button type="submit" disabled={busy}>{busy ? 'Saving…' : 'Save changes'}</Button>
            </div>
          )}
        </form>
      </Panel>
      {/* Rare and destructive, so it sits below the form behind a disclosure. */}
      {canManage && !campaign.isCreatorDefault && (
        <details className="group rounded-xl border border-border surface">
          <summary className="flex cursor-pointer list-none items-center justify-between rounded-xl px-5 py-3 text-xs text-muted-foreground transition-colors duration-150 ease-out motion-reduce:transition-none hover:text-foreground focus-visible:outline-hidden focus-visible:ring-2 focus-visible:ring-ring">
            <span className="font-medium">Delete campaign</span>
            <ChevronDown aria-hidden className="h-3.5 w-3.5 transition-transform duration-150 ease-out motion-reduce:transition-none group-open:rotate-180" />
          </summary>
          <div className="flex flex-wrap items-center gap-2 border-t border-border px-5 py-3 text-xs">
            {confirmDelete ? (
              <>
                <span>Delete this campaign and its results?</span>
                <Button type="button" size="sm" variant="destructive" disabled={busy} onClick={() => void remove()}>Delete</Button>
                <Button type="button" size="sm" variant="ghost" disabled={busy} onClick={() => setConfirmDelete(false)}>Keep it</Button>
              </>
            ) : (
              <>
                <span className="text-muted-foreground">Its clips are checked again without it.</span>
                <Button type="button" size="sm" variant="ghost" disabled={busy} onClick={() => setConfirmDelete(true)}>
                  <Trash2 className="mr-1 h-3.5 w-3.5 text-destructive" aria-hidden /> Delete campaign
                </Button>
              </>
            )}
          </div>
        </details>
      )}
    </div>
  );
}

function CreatorsTab({ campaign, canManage, onSaved, token, notify }: {
  campaign: CampaignDetail;
  canManage: boolean;
  onSaved: () => Promise<void>;
  token: string | null;
  notify: Notify;
}) {
  const [creators, setCreators] = useState<Creator[]>([]);
  const [selected, setSelected] = useState<string[]>(() => campaign.creators.map((c) => c.id));
  const [loadState, setLoadState] = useState<'loading' | 'ready' | 'error'>('loading');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');

  const loadCreators = useCallback(async () => {
    if (!token) return;
    setLoadState('loading');
    const res = await apiRequest<Creator[]>('/api/v1/creators', { token });
    if (res.ok && res.json.data) {
      setCreators(res.json.data);
      setLoadState('ready');
    } else {
      setLoadState('error');
    }
  }, [token]);

  useEffect(() => {
    if (!campaign.isCreatorDefault) void loadCreators();
  }, [campaign.isCreatorDefault, loadCreators]);

  if (campaign.isCreatorDefault) {
    const creator = campaign.creators[0];
    return (
      <Panel title="Creators" className="max-w-3xl" bodyClassName="space-y-2 p-5 text-sm">
        <p>
          These rules always cover {creator ? <span className="font-medium">{creator.displayName}</span> : 'their creator'} and can&apos;t be moved to other creators.
        </p>
        <Link className="text-xs text-primary underline" href={`/creators/${campaign.defaultForCreatorId}`}>Open the creator page</Link>
      </Panel>
    );
  }

  async function save() {
    if (!token || busy) return;
    setBusy(true);
    setError('');
    const res = await apiRequest(`/api/v1/campaigns/${campaign.id}/creators`, { method: 'PUT', token, body: { creatorIds: selected } });
    if (res.ok) {
      await onSaved();
      notify('Creators saved. Their clips are checked again.', 'success');
    } else {
      setError(errorText(res.json.error, 'Could not save the creators. Try again.'));
    }
    setBusy(false);
  }

  return (
    <Panel title="Creators" description="Clips from the creators you tick are checked against this campaign's rules."
      className="max-w-3xl" bodyClassName="space-y-4 p-5">
      {loadState === 'loading' && <p role="status" className="text-xs text-muted-foreground">Loading creators…</p>}
      {loadState === 'error' && (
        <div role="alert" className="flex items-center gap-3 text-sm">
          <span>Could not load your creators.</span>
          <Button size="sm" variant="outline" onClick={() => void loadCreators()}>Try again</Button>
        </div>
      )}
      {loadState === 'ready' && <CreatorPicker creators={creators} selected={selected} onChange={setSelected} disabled={busy || !canManage} />}
      {error && <p role="alert" className="text-sm text-destructive">{error}</p>}
      {canManage && loadState === 'ready' && (
        <Button disabled={busy} onClick={() => void save()}>{busy ? 'Saving…' : 'Save creators'}</Button>
      )}
    </Panel>
  );
}
