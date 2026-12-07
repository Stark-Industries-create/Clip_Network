'use client';

import React, { useEffect, useState } from 'react';
import Link from 'next/link';
import { ChevronRight, UserPlus } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Select } from '@/components/ui/select';
import { AppShell } from '@/components/layout/AppShell';
import { SettingsTabs } from '@/components/layout/SettingsTabs';
import { AutopilotButton } from '@/components/AutopilotButton';
import { useAuth } from '@/components/providers/AuthProvider';
import { apiRequest } from '@/lib/saas-types';
import { humanize } from '@/lib/humanize';
import { WorkspaceDeletion } from '@/components/settings/DangerZone';

export default function WorkspaceSettingsPage() {
  const { token, workspace, workspaceRole, refreshSession, notify } = useAuth();
  const [wsName, setWsName] = useState(workspace?.name ?? '');
  // The workspace arrives after sign-in finishes loading, so fill the name in once it does.
  const workspaceName = workspace?.name;
  useEffect(() => {
    if (workspaceName) setWsName(workspaceName);
  }, [workspaceName]);
  const [busy, setBusy] = useState(false);
  const [automation, setAutomation] = useState<{
    autoPublishEnabled: boolean; autoPublishGloballyDisabled: boolean; autoApproveAfterHours: number | null;
    analysisHoursUsed: number; monthlyAnalysisHours: number; maxRecordingHours: number; workerConcurrency: number;
    maxPostsPerDay: number | null;
  } | null>(null);
  const [paceBusy, setPaceBusy] = useState(false);
  const canManage = workspaceRole === 'OWNER' || workspaceRole === 'ADMIN';

  useEffect(() => {
    if (!token) return;
    void apiRequest<NonNullable<typeof automation>>('/api/v1/workspace/automation', { token })
      .then((res) => { if (res.ok && res.json.data) setAutomation(res.json.data); });
  }, [token]);

  async function save(e: React.FormEvent) {
    e.preventDefault();
    if (!token) return;
    setBusy(true);
    const res = await apiRequest('/api/v1/account/profile', {
      method: 'PATCH',
      token,
      body: { workspaceName: wsName },
    });
    setBusy(false);
    if (res.ok) {
      await refreshSession();
      notify('Workspace name updated.', 'success');
    } else {
      notify(typeof res.json.error === 'string' ? res.json.error : 'Could not save the workspace name. Try again.', 'error');
    }
  }

  async function savePace(maxPostsPerDay: number | null) {
    if (!token) return;
    setPaceBusy(true);
    const res = await apiRequest<{ maxPostsPerDay: number | null }>('/api/v1/workspace/automation', {
      method: 'PATCH', token, body: { maxPostsPerDay },
    });
    setPaceBusy(false);
    if (res.ok && res.json.data) {
      const next = res.json.data.maxPostsPerDay ?? null;
      setAutomation((prev) => (prev ? { ...prev, maxPostsPerDay: next } : prev));
      notify(next === null ? 'No daily posting limit.' : `Posting up to ${next} ${next === 1 ? 'clip' : 'clips'} a day to each platform.`, 'success');
    } else {
      notify(typeof res.json.error === 'string' ? res.json.error : 'Could not save the posting pace. Try again.', 'error');
    }
  }

  // The usual choices, plus the saved value when it was set to something else.
  const paceOptions = [...new Set([1, 2, 3, 5, 10, 20, ...(automation?.maxPostsPerDay ? [automation.maxPostsPerDay] : [])])].sort((a, b) => a - b);

  return (
    <AppShell
      title="Settings"
      subtitle="Your workspace name, Autopilot and posting pace."
      breadcrumb="SETTINGS / WORKSPACE"
      actions={(workspaceRole === 'OWNER' || workspaceRole === 'ADMIN') && (
        <Button size="sm" variant="outline" asChild>
          <Link href="/settings/team"><UserPlus className="mr-1.5 h-3.5 w-3.5" aria-hidden /> Invite a teammate</Link>
        </Button>
      )}
    >
      <SettingsTabs />
      <div className="max-w-2xl space-y-5">
        <form onSubmit={save} className="space-y-4 rounded-xl border border-border bg-card/60 p-5">
          <h2 className="text-[11px] font-mono text-muted-foreground">Workspace</h2>
          <div className="space-y-1">
            <Label htmlFor="workspace-name">Workspace name</Label>
            <Input id="workspace-name" value={wsName} onChange={(e) => setWsName(e.target.value)} />
          </div>
          <div className="flex flex-wrap items-center justify-between gap-3">
            <div className="flex flex-wrap gap-x-5 gap-y-1 text-xs text-muted-foreground">
              <span>Short name: <span className="font-mono text-foreground">{workspace?.slug}</span></span>
              <span>Your role: <span className="text-foreground">{humanize(workspaceRole)}</span></span>
            </div>
            <Button type="submit" size="sm" disabled={busy}>
              {busy ? 'Saving…' : 'Save changes'}
            </Button>
          </div>
        </form>

        {automation && (
          <section className="space-y-3 rounded-xl border border-border bg-card/60 p-5" aria-labelledby="autopilot-heading">
            <h2 id="autopilot-heading" className="text-[11px] font-mono text-muted-foreground">Autopilot</h2>
            <div className="flex flex-wrap items-center justify-between gap-3">
              <p className="text-sm" role="status">
                {automation.autoPublishEnabled && automation.autoApproveAfterHours !== null
                  ? (automation.autoApproveAfterHours === 0
                    ? 'Autopilot is on: clips that pass your checks are approved at once and posted.'
                    : `Autopilot is on: clips that pass your checks are approved after ${automation.autoApproveAfterHours} ${automation.autoApproveAfterHours === 1 ? 'hour' : 'hours'} and posted.`)
                  : 'Autopilot is off: every clip waits for approval.'}
              </p>
              <AutopilotButton onChange={(next) => setAutomation((prev) => (prev ? { ...prev, ...next } : prev))} />
            </div>
            <p className="text-xs text-muted-foreground">
              To leave an account out of Autopilot, turn it off on{' '}
              <Link href="/social-accounts" className="rounded-sm text-primary underline focus-visible:outline-hidden focus-visible:ring-2 focus-visible:ring-ring">Social accounts</Link>.
              {automation.autoPublishGloballyDisabled && ' Automatic posting is paused for everyone right now.'}
            </p>
            <p className="text-xs text-muted-foreground">
              Your plan analyzes up to {automation.monthlyAnalysisHours} hours of recordings a month
              ({automation.analysisHoursUsed} used), {automation.maxRecordingHours} hours per recording,
              clipping {automation.workerConcurrency} {automation.workerConcurrency === 1 ? 'recording' : 'recordings'} at a time.{' '}
              <Link href="/settings/usage" className="rounded-sm text-primary underline focus-visible:outline-hidden focus-visible:ring-2 focus-visible:ring-ring">See usage</Link>
            </p>
          </section>
        )}

        {automation && (
          <section className="space-y-2 rounded-xl border border-border bg-card/60 p-5" aria-labelledby="pace-heading">
            <h2 id="pace-heading" className="text-[11px] font-mono text-muted-foreground">Posting pace</h2>
            <div className="flex flex-wrap items-center gap-2 text-sm">
              <Label htmlFor="max-posts-per-day" className="font-normal">Post up to</Label>
              <Select
                id="max-posts-per-day"
                size="sm"
                className="w-auto"
                value={automation.maxPostsPerDay ?? ''}
                disabled={paceBusy || !canManage}
                onChange={(event) => void savePace(event.target.value === '' ? null : Number(event.target.value))}
              >
                <option value="">No limit</option>
                {paceOptions.map((n) => <option key={n} value={n}>{n}</option>)}
              </Select>
              <span>clips a day to each platform</span>
            </div>
            <p className="text-xs text-muted-foreground">
              Extra approved clips wait for the next day. Days start at midnight UTC.
              {!canManage && ' Only workspace owners and admins can change this.'}
            </p>
          </section>
        )}

        {/* Rare and destructive: kept at the bottom, closed until someone opens it. */}
        <details className="group">
          <summary className="inline-flex cursor-pointer list-none items-center gap-1.5 rounded-md py-1 text-xs text-muted-foreground transition-colors duration-150 ease-out motion-reduce:transition-none hover:text-foreground focus-visible:outline-hidden focus-visible:ring-2 focus-visible:ring-ring">
            <ChevronRight aria-hidden className="h-3.5 w-3.5 transition-transform duration-150 ease-out motion-reduce:transition-none group-open:rotate-90" />
            Delete workspace
          </summary>
          <div className="mt-3">
            <WorkspaceDeletion />
          </div>
        </details>
      </div>
    </AppShell>
  );
}
