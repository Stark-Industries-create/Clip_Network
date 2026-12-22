'use client';

import React, { useEffect, useState } from 'react';
import { Dialog } from '@/components/ui/dialog';
import { Button } from '@/components/ui/button';
import { useAuth } from '@/components/providers/AuthProvider';
import { apiRequest } from '@/lib/saas-types';
import { cn } from '@/lib/utils';

const clipWord = (n: number) => `${n} ${n === 1 ? 'clip' : 'clips'}`;

/** Whether the signed-in person may remove creators here (the API asks for an admin or owner). */
export function useCanRemoveCreators() {
  const { workspaceRole } = useAuth();
  return workspaceRole === 'OWNER' || workspaceRole === 'ADMIN';
}

/**
 * Removing a creator asks one question: what happens to its clips. Keeping them is picked at first, so a quick
 * click never loses clips. With no clips there is no question.
 */
export function RemoveCreatorDialog({ creator, onClose, onRemoved }: {
  creator: { id: string; displayName: string; clips: number } | null;
  onClose: () => void;
  onRemoved: () => void;
}) {
  const { token, notify } = useAuth();
  const [deleteClips, setDeleteClips] = useState(false);
  const [busy, setBusy] = useState(false);
  const id = creator?.id;
  useEffect(() => { setDeleteClips(false); }, [id]);

  async function remove() {
    if (!token || !creator || busy) return;
    setBusy(true);
    const res = await apiRequest<{ clipsDeleted: number; clipsKept: number }>(
      `/api/v1/creators/${encodeURIComponent(creator.id)}?clips=${deleteClips ? 'delete' : 'keep'}`, { method: 'DELETE', token },
    ).catch(() => null);
    setBusy(false);
    if (!res?.ok) {
      notify(typeof res?.json.error === 'string' ? res.json.error : 'Could not remove the creator. Try again.', 'error');
      return;
    }
    const kept = res.json.data?.clipsKept ?? 0;
    notify(`${creator.displayName} removed.${kept ? ` ${clipWord(kept)} kept.` : ''}`, 'success');
    onRemoved();
  }

  const choice = (value: boolean, title: string, detail: string) => (
    <label className={cn('flex cursor-pointer items-start gap-3 rounded-md border p-3 has-[:focus-visible]:ring-2 has-[:focus-visible]:ring-ring',
      deleteClips === value ? 'border-foreground bg-foreground/[0.04]' : 'border-border hover:border-foreground/30')}>
      <input type="radio" name="creator-clips" className="mt-0.5" checked={deleteClips === value} disabled={busy} onChange={() => setDeleteClips(value)} />
      <span className="text-sm"><span className="block font-medium">{title}</span><span className="block text-muted-foreground">{detail}</span></span>
    </label>
  );

  return (
    <Dialog open={creator !== null} onClose={() => { if (!busy) onClose(); }}
      title={`Remove ${creator?.displayName ?? 'creator'}?`}
      description="New recordings from this channel will not be clipped any more."
      footer={(
        <>
          <Button variant="ghost" size="sm" disabled={busy} onClick={onClose}>Cancel</Button>
          <Button variant="destructive" size="sm" pending={busy} onClick={() => void remove()}>{deleteClips ? 'Remove and delete clips' : 'Remove creator'}</Button>
        </>
      )}>
      {creator && creator.clips > 0 && (
        <div role="radiogroup" aria-label={`What happens to their ${clipWord(creator.clips)}`} className="space-y-2">
          {choice(false, `Keep their ${clipWord(creator.clips)}`, 'Finished clips stay in Clips.')}
          {choice(true, `Delete their ${clipWord(creator.clips)} too`, 'This cannot be undone. Posts already published stay on your accounts.')}
        </div>
      )}
    </Dialog>
  );
}
