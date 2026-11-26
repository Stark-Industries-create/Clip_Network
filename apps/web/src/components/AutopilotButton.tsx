'use client';

import React, { useCallback, useEffect, useState } from 'react';
import { Plane } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { useAuth } from '@/components/providers/AuthProvider';
import { apiRequest } from '@/lib/saas-types';

type Automation = {
  autoPublishEnabled: boolean;
  autoApproveAfterHours: number | null;
  connectedAccounts: number;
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
 * Autopilot on/off for the header of the Approval and Publishing queues. On: compliant clips are
 * approved (at once, or only when nobody reviewed them in time) and posted to connected accounts.
 * Clips flagged for a quality issue always wait for a person.
 */
export function AutopilotButton() {
  const { token, notify, workspaceRole } = useAuth();
  const [automation, setAutomation] = useState<Automation | null>(null);
  const [busy, setBusy] = useState(false);
  const canManage = workspaceRole === 'OWNER' || workspaceRole === 'ADMIN';

  const load = useCallback(async () => {
    if (!token) return;
    const res = await apiRequest<Automation>('/api/v1/workspace/automation', { token });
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
    ? (canManage ? 'Automatic posting is paused for now. Clips wait for your approval.' : 'Only workspace owners and admins can change Autopilot.')
    : on ? 'Clips that pass your rules are approved and posted for you. Flagged clips still wait for you.'
      : 'Turn on to approve and post clips automatically while you are away.';

  return (
    <div className="flex items-center gap-2">
      {on && (
        <select
          aria-label="When Autopilot approves clips"
          value={hours}
          disabled={busy || blocked}
          onChange={(event) => void save({ autoApproveAfterHours: Number(event.target.value) }, 'Autopilot timing updated.')}
          className="h-8 rounded-md border border-input bg-background px-2 text-xs text-foreground"
        >
          {WHEN.map((option) => <option key={option.hours} value={option.hours}>{option.label}</option>)}
        </select>
      )}
      <Button
        size="sm"
        variant={on ? 'default' : 'outline'}
        disabled={busy || blocked}
        title={title}
        aria-pressed={on}
        onClick={() => void (on
          ? save({ autoPublishEnabled: false, autoApproveAfterHours: null }, 'Autopilot off. Clips wait for your approval.')
          : save({ autoPublishEnabled: true, autoApproveAfterHours: hours, postToAllAccounts: true },
            automation.connectedAccounts
              ? 'Autopilot on. Clips are approved and posted for you; flagged clips still wait.'
              : 'Autopilot on, but no account is connected yet. Connect one in Social Accounts.'))}
      >
        <Plane className="mr-1.5 h-3.5 w-3.5" aria-hidden="true" />
        Autopilot {on ? 'on' : 'off'}
      </Button>
    </div>
  );
}
