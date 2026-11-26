'use client';

import React, { useCallback, useEffect, useState } from 'react';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { Button } from '@/components/ui/button';
import { AppShell } from '@/components/layout/AppShell';
import { useAuth } from '@/components/providers/AuthProvider';
import { apiRequest, type Creator } from '@/lib/saas-types';
import { errorText } from '@/lib/campaigns';
import {
  CampaignFields,
  CreatorPicker,
  EMPTY_CAMPAIGN_VALUES,
  campaignBodyFrom,
  type CampaignFormValues,
} from '@/components/campaigns/CampaignFields';

export default function NewCampaignPage() {
  const router = useRouter();
  const { token, notify } = useAuth();
  const [values, setValues] = useState<CampaignFormValues>(EMPTY_CAMPAIGN_VALUES);
  const [creators, setCreators] = useState<Creator[]>([]);
  const [creatorIds, setCreatorIds] = useState<string[]>([]);
  const [creatorsState, setCreatorsState] = useState<'loading' | 'ready' | 'error'>('loading');
  const [busy, setBusy] = useState(false);
  const [formError, setFormError] = useState('');

  const loadCreators = useCallback(async () => {
    if (!token) return;
    setCreatorsState('loading');
    const res = await apiRequest<Creator[]>('/api/v1/creators', { token });
    if (res.ok && res.json.data) {
      setCreators(res.json.data);
      setCreatorsState('ready');
    } else {
      setCreatorsState('error');
    }
  }, [token]);

  useEffect(() => {
    void loadCreators();
  }, [loadCreators]);

  async function onSubmit(e: React.FormEvent) {
    e.preventDefault();
    if (!token || busy) return;
    const built = campaignBodyFrom(values);
    if (!built.ok) {
      setFormError(built.error);
      return;
    }
    setFormError('');
    setBusy(true);
    const res = await apiRequest<{ id: string }>('/api/v1/campaigns', {
      method: 'POST', token, body: { ...built.body, creatorIds },
    });
    if (res.ok && res.json.data) {
      notify('Campaign created. Add the rules clips must follow.', 'success');
      router.push(`/campaigns/${res.json.data.id}#rules`);
      return;
    }
    setBusy(false);
    setFormError(errorText(res.json.error, 'Could not create the campaign. Try again.'));
  }

  return (
    <AppShell title="New campaign" subtitle="Describe the brand deal and pick the creators it covers." breadcrumb="DISTRIBUTION / CAMPAIGNS / NEW">
      <form onSubmit={onSubmit} className="max-w-3xl space-y-6">
        <section className="rounded-lg border border-border bg-card p-5 space-y-4">
          <h2 className="font-display text-sm font-semibold">Campaign details</h2>
          <CampaignFields values={values} onChange={setValues} disabled={busy} />
        </section>
        <section className="rounded-lg border border-border bg-card p-5 space-y-3">
          <div>
            <h2 className="font-display text-sm font-semibold">Creators</h2>
            <p className="text-xs text-muted-foreground">Clips from these creators are checked against this campaign&apos;s rules.</p>
          </div>
          {creatorsState === 'loading' && <p role="status" className="text-xs text-muted-foreground">Loading creators…</p>}
          {creatorsState === 'error' && (
            <div role="alert" className="flex items-center gap-3 text-sm">
              <span>Could not load your creators.</span>
              <Button type="button" size="sm" variant="outline" onClick={() => void loadCreators()}>Retry</Button>
            </div>
          )}
          {creatorsState === 'ready' && <CreatorPicker creators={creators} selected={creatorIds} onChange={setCreatorIds} disabled={busy} />}
        </section>
        {formError && <p role="alert" className="text-sm text-destructive">{formError}</p>}
        <div className="flex items-center gap-3">
          <Button type="submit" disabled={busy}>{busy ? 'Creating…' : 'Create campaign'}</Button>
          <Button type="button" variant="ghost" asChild><Link href="/campaigns">Cancel</Link></Button>
        </div>
      </form>
    </AppShell>
  );
}
