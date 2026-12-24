'use client';

import { useAutomationHref, useAutomationPlan } from '@/components/PlanOffer';
import React, { useCallback, useEffect, useState } from 'react';
import { Plane } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { useAuth } from '@/components/providers/AuthProvider';
import { apiRequest } from '@/lib/saas-types';
import { Select } from '@/components/ui/select';

export type Automation = {
  autoPublishEnabled: boolean;
  autoApproveAfterHours: number | null;
  connectedAccounts: number;
  /** Signed-in accounts included in Autopilot. */
  autoPostingAccounts: number;
  autoPublishGloballyDisabled: boolean;
};

const WHEN = [
  { hours: 0, label: 'Approve at once' },
  { hours: 1, label: 'If not reviewed in 1 h' },
  { hours: 2, label: 'If not reviewed in 2 h' },
  { hours: 6, label: 'If not reviewed in 6 h' },
  { hours: 24, label: 'If not reviewed in 24 h' },
];

/**
 * Autopilot on/off: the one control for automatic posting. On: clips that pass the workspace's
 * checks are approved (at once, or only when nobody reviewed them in time) and posted to every
 * connected account that is included in Autopilot. Clips flagged for a quality issue always wait
 * for a person. Accounts can be left out on the Social accounts page.
 */
export function AutopilotButton({ onChange }: { onChange?: (automation: Automation) => void } = {}) {
  const { token, notify, workspaceRole } = useAuth();
  const [automation, setAutomation] = useState<Automation | null>(null);
  const [busy, setBusy] = useState(false);
  const included = useAutomationPlan();
  const starterHref = useAutomationHref();
  const canManage = workspaceRole === 'OWNER' || workspaceRole === 'ADMIN';

  const load = useCallback(async () => {
    if (!token) return;
    // Shared with the header's quota, which asks for the same settings on the same page.
    const res = await apiRequest<Automation>('/api/v1/workspace/automation', { token, cache: true });
    if (res.ok && res.json.data) setAutomation(res.json.data);
  }, [token]);

  useEffect(() => { void load(); }, [load]);

  async function save(body: Record<string, unknown>, message: string) {
    if (!token) return;
    setBusy(true);
    const res = await apiRequest<Automation>('/api/v1/workspace/automation', { method: 'PATCH', token, body });
    setBusy(false);
    if (res.ok && res.json.data) {
      setAutomation(res.json.data);
      onChange?.(res.json.data);
      notify(message, 'success');
    } else {
      notify(typeof res.json.error === 'string' ? res.json.error : 'Could not change Autopilot.', 'error');
    }
  }

  if (!automation) return null;
  const on = automation.autoPublishEnabled && automation.autoApproveAfterHours !== null;
  const hours = automation.autoApproveAfterHours ?? 2;
  const blocked = !canManage || automation.autoPublishGloballyDisabled;
  const title = blocked
    ? (canManage ? 'Automatic posting is paused for now. Every clip waits for your approval.' : 'Only workspace owners and admins can change Autopilot.')
    : on ? 'Autopilot is on: clips that pass your checks are approved and posted to your connected accounts. Flagged clips still wait for you. To leave an account out, turn it off on Social accounts.'
      : "Autopilot is off: each video's best moments are found, and you pick which become clips. Turn it on to clip every moment, approve the clips that pass your checks and post them to your connected accounts.";

  return (
    <div className="flex items-center gap-2">
      {on && (
        <Select
          aria-label="When Autopilot approves clips"
          value={hours}
          disabled={busy || blocked}
          onChange={(event) => void save({ autoApproveAfterHours: Number(event.target.value) }, 'Autopilot timing updated.')}
          className="h-8 rounded-md border border-input bg-background px-2 text-xs text-foreground"
        >
          {WHEN.map((option) => <option key={option.hours} value={option.hours}>{option.label}</option>)}
        </Select>
      )}
      <Button
        size="sm"
        // On is shown by the lime plane, not a filled button: lime fill is reserved for the page's one primary action.
        variant={on ? 'secondary' : 'outline'}
        disabled={busy || blocked}
        title={title}
        aria-pressed={on}
        onClick={() => void (!on && !included
          ? notify('Autopilot approves and posts clips for you. It is part of Starter.', 'info', { label: 'Get Starter', href: starterHref })
          : on
          ? save({ autoPublishEnabled: false, autoApproveAfterHours: null }, 'Autopilot off. Clips wait for your approval.')
          // Include every account only when none is included, so accounts someone left out stay out.
          : save({ autoPublishEnabled: true, autoApproveAfterHours: hours, postToAllAccounts: automation.autoPostingAccounts === 0 },
            automation.connectedAccounts
              ? 'Autopilot on. Clips are approved and posted for you; flagged clips still wait.'
              : 'Autopilot on, but no account is connected yet. Connect one in Social accounts.'))}
      >
        <Plane className={`mr-1.5 h-3.5 w-3.5${on ? ' text-primary' : ''}`} aria-hidden="true" />
        Autopilot {on ? 'on' : 'off'}
      </Button>
    </div>
  );
}
