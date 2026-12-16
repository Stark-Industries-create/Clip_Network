'use client';

import { useEffect } from 'react';
import { useAuth } from '@/components/providers/AuthProvider';
import { checkMilestones, milestoneCounts, milestoneMessage, type MilestoneCounts, type MomentumClip } from '@/lib/momentum';

/**
 * Shows a milestone toast when the workspace's approved clips or live posts pass a round number (1, 5, 10, 25…).
 * Pages pass the clip list, or the counts from GET /api/v1/clips/summary (`{ approved, posted }`, which count the
 * same things); `null` while it is still loading.
 */
export function useMilestones(source: MomentumClip[] | MilestoneCounts | null) {
  const { workspace, notify } = useAuth();
  const workspaceId = workspace?.id;
  const counts = source ? milestoneCounts(source) : null;
  const approved = counts ? counts.approved : null;
  const posted = counts ? counts.posted : null;

  useEffect(() => {
    if (!workspaceId || approved === null || posted === null) return;
    for (const hit of checkMilestones(workspaceId, { approved, posted })) {
      notify(milestoneMessage(hit.kind, hit.count), 'milestone');
    }
  }, [workspaceId, approved, posted, notify]);
}
