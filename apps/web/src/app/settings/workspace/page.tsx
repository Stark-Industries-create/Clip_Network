'use client';

import React, { useEffect, useState } from 'react';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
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
  } | null>(null);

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

  return (
    <AppShell
      title="Settings"
      subtitle="Workspace name, automatic posting and deleting the workspace."
      breadcrumb="SETTINGS / WORKSPACE"
    >
      <SettingsTabs />
      <div className="space-y-6">
        <form onSubmit={save} className="max-w-lg rounded-lg border border-border bg-card p-6 space-y-4">
          <div className="space-y-1">
            <Label htmlFor="workspace-name">Workspace name</Label>
            <Input id="workspace-name" value={wsName} onChange={(e) => setWsName(e.target.value)} />
          </div>
          <div className="grid grid-cols-2 gap-4 text-xs text-muted-foreground">
            <div>Short name: <span className="font-mono text-foreground">{workspace?.slug}</span></div>
            <div>Your role: <span className="text-foreground">{humanize(workspaceRole)}</span></div>
          </div>
          <Button type="submit" size="sm" disabled={busy}>
            {busy ? 'Saving...' : 'Save changes'}
          </Button>
        </form>

        {automation && (
          <section className="max-w-lg rounded-lg border border-border bg-card p-6 space-y-3">
            <h2 className="text-sm font-semibold">Autopilot</h2>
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
              To leave an account out of Autopilot, turn it off on Social accounts.
              {automation.autoPublishGloballyDisabled && ' Automatic posting is paused for everyone right now.'}
            </p>
            <p className="text-xs text-muted-foreground">
              Your plan analyzes up to {automation.monthlyAnalysisHours} hours of recordings a month
              ({automation.analysisHoursUsed} used), {automation.maxRecordingHours} hours per recording,
              with {automation.workerConcurrency} {automation.workerConcurrency === 1 ? 'job' : 'jobs'} at a time.
            </p>
          </section>
        )}

        <WorkspaceDeletion />
      </div>
    </AppShell>
  );
}
