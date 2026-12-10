'use client';

import React, { useCallback, useEffect, useState } from 'react';
import Link from 'next/link';
import { ShieldAlert, ShieldCheck } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Textarea } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Panel } from '@/components/ui/section';
import { useAuth } from '@/components/providers/AuthProvider';
import { apiRequest } from '@/lib/saas-types';
import { usePolling } from '@/lib/use-polling';
import { errorText, type ClipCompliance, type ComplianceCheck } from '@/lib/campaigns';
import { CheckRow, ComplianceBadge } from './ComplianceBits';

interface AllowTarget {
  campaignId: string;
  campaignName: string;
  check: ComplianceCheck;
}

/** The clip's brand check: one block per campaign that covers it, with each rule's outcome. */
export function BrandCheckPanel({ clipId, clipReady, onChanged }: {
  clipId: string;
  clipReady: boolean;
  /** Called after an exception changes the verdict, so the page can refresh the clip's approval state. */
  onChanged?: () => Promise<void> | void;
}) {
  const { token, notify, workspaceRole } = useAuth();
  const canManage = workspaceRole === null || workspaceRole === 'OWNER' || workspaceRole === 'ADMIN';
  const [data, setData] = useState<ClipCompliance | null>(null);
  const [loadState, setLoadState] = useState<'loading' | 'ready' | 'error'>('loading');
  const [loadError, setLoadError] = useState('');
  const [allow, setAllow] = useState<AllowTarget | null>(null);

  const load = useCallback(async () => {
    if (!token) return;
    const res = await apiRequest<ClipCompliance>(`/api/v1/clips/${clipId}/compliance`, { token });
    if (res.ok && res.json.data) {
      setData(res.json.data);
      setLoadState('ready');
    } else {
      setLoadError(errorText(res.json.error, 'Could not load the brand check.'));
      setLoadState('error');
    }
  }, [token, clipId]);

  useEffect(() => {
    void load();
  }, [load, clipReady]);

  const checking = loadState === 'ready' && data?.status == null && clipReady;
  usePolling(load, 4000, checking);

  const status = data?.status ?? null;

  return (
    <Panel
      title={
        <span className="inline-flex items-center gap-2">
          {status === 'PASSED' ? <ShieldCheck className="h-4 w-4 text-success" /> : <ShieldAlert className={`h-4 w-4 ${status === 'FAILED' ? 'text-destructive' : 'text-warning'}`} />}
          Brand check
        </span>
      }
      action={status ? (
        <div className="flex items-center gap-2">
          <ComplianceBadge status={status} />
          <span className="font-mono text-xs text-muted-foreground">{data?.score}/100</span>
        </div>
      ) : undefined}
      bodyClassName="space-y-4"
    >

      {loadState === 'loading' && <p role="status" className="text-xs text-muted-foreground">Loading the brand check…</p>}
      {loadState === 'error' && (
        <div role="alert" className="flex items-center gap-3 text-sm">
          <span>{loadError}</span>
          <Button size="sm" variant="outline" onClick={() => void load()}>Retry</Button>
        </div>
      )}
      {loadState === 'ready' && data && (
        status === null ? (
          <p role="status" className="text-xs text-muted-foreground">
            {clipReady ? 'Checking against campaigns…' : 'The brand check runs once the clip is made.'}
          </p>
        ) : data.campaigns.length === 0 ? (
          <p className="text-xs text-muted-foreground">
            No active campaign covers this clip, so there are no rules to break.{' '}
            <Link className="text-primary underline" href="/campaigns">See campaigns</Link>
          </p>
        ) : (
          // One ruled row per campaign inside the panel, not a box inside a box.
          <div className="divide-y divide-border">
            {data.campaigns.map((campaign) => (
              <section key={campaign.campaignId} className="space-y-2 py-3 first:pt-0 last:pb-0">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <h3 className="text-sm font-medium">
                    <Link href={`/campaigns/${campaign.campaignId}`} className="hover:text-primary">
                      {campaign.isCreatorDefault ? `${campaign.name} (creator rules)` : campaign.name}
                    </Link>
                  </h3>
                  <div className="flex items-center gap-2">
                    <ComplianceBadge status={campaign.status} />
                    <span className="font-mono text-[11px] text-muted-foreground">{campaign.score}/100</span>
                  </div>
                </div>
                {campaign.checks.length === 0 ? (
                  <p className="text-xs text-muted-foreground">This campaign has no rules turned on.</p>
                ) : (
                  <ul className="space-y-2">
                    {campaign.checks.map((check) => (
                      <CheckRow
                        key={check.ruleId}
                        check={check}
                        action={canManage && (check.outcome === 'FAIL' || check.outcome === 'REVIEW') ? (
                          <Button size="sm" variant="outline" className="h-7 shrink-0 px-2 text-[11px]"
                            onClick={() => setAllow({ campaignId: campaign.campaignId, campaignName: campaign.name, check })}>
                            Allow anyway
                          </Button>
                        ) : undefined}
                      />
                    ))}
                  </ul>
                )}
              </section>
            ))}
          </div>
        )
      )}

      {allow && (
        <AllowAnywayDialog
          target={allow}
          clipId={clipId}
          onClose={() => setAllow(null)}
          onDone={async () => {
            setAllow(null);
            await Promise.all([load(), onChanged?.()]);
            notify('Allowed. The brand check has been updated.', 'success');
          }}
        />
      )}
    </Panel>
  );
}

function AllowAnywayDialog({ target, clipId, onClose, onDone }: {
  target: AllowTarget;
  clipId: string;
  onClose: () => void;
  onDone: () => Promise<void>;
}) {
  const { token } = useAuth();
  const [reason, setReason] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => { if (e.key === 'Escape' && !busy) onClose(); };
    document.addEventListener('keydown', onKey);
    return () => document.removeEventListener('keydown', onKey);
  }, [busy, onClose]);

  async function submit(e: React.FormEvent) {
    e.preventDefault();
    if (!token || busy) return;
    if (reason.trim().length < 3) {
      setError('Write a short reason (at least 3 characters).');
      return;
    }
    setBusy(true);
    setError('');
    const res = await apiRequest('/api/v1/compliance/exceptions', {
      method: 'POST', token,
      body: { campaignId: target.campaignId, ruleId: target.check.ruleId, clipId, reason: reason.trim() },
    });
    if (res.ok) {
      await onDone();
      return;
    }
    setError(errorText(res.json.error, 'Could not allow this. Try again.'));
    setBusy(false);
  }

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/50 p-4" onMouseDown={(e) => { if (e.target === e.currentTarget && !busy) onClose(); }}>
      <form role="dialog" aria-modal="true" aria-labelledby="allow-anyway-title" onSubmit={submit}
        className="w-full max-w-md space-y-4 rounded-lg border border-border bg-card p-5 shadow-lg">
        <div className="space-y-1">
          <h2 id="allow-anyway-title" className="font-display text-sm font-semibold">Allow anyway?</h2>
          <p className="text-xs text-muted-foreground">
            This clip will pass &ldquo;{target.check.label}&rdquo; in {target.campaignName}. The reason is kept with the campaign and can be removed later.
          </p>
          <p className="text-xs text-muted-foreground">{target.check.explanation}</p>
        </div>
        <div className="space-y-1">
          <Label htmlFor="allow-reason">Reason</Label>
          <Textarea id="allow-reason" autoFocus rows={3} maxLength={500} value={reason} disabled={busy}
            onChange={(e) => setReason(e.target.value)} placeholder="The brand approved this mention by email." />
        </div>
        {error && <p role="alert" className="text-xs text-destructive">{error}</p>}
        <div className="flex justify-end gap-2">
          <Button type="button" variant="ghost" size="sm" disabled={busy} onClick={onClose}>Cancel</Button>
          <Button type="submit" size="sm" disabled={busy}>{busy ? 'Saving…' : 'Allow anyway'}</Button>
        </div>
      </form>
    </div>
  );
}
