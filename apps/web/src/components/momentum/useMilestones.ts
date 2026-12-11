'use client';

import { useEffect } from 'react';
import { useAuth } from '@/components/providers/AuthProvider';
import { approvedCount, checkMilestones, milestoneMessage, postedCount, type MomentumClip } from '@/lib/momentum';

/**
 * Shows a milestone toast when the workspace's approved clips or live posts pass a round number (1, 5, 10, 25…).
 * Pages that already load the clip list call it with that list; `null` while it is still loading.
 */
export function useMilestones(clips: MomentumClip[] | null) {
  const { workspace, notify } = useAuth();
  const workspaceId = workspace?.id;
  const approved = clips ? approvedCount(clips) : null;
  const posted = clips ? postedCount(clips) : null;

  useEffect(() => {
    if (!workspaceId || approved === null || posted === null) return;
    for (const hit of checkMilestones(workspaceId, { approved, posted })) {
      notify(milestoneMessage(hit.kind, hit.count), 'milestone');
    }
  }, [workspaceId, approved, posted, notify]);
}
