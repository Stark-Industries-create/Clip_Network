'use client';

import React, { useState } from 'react';
import Link from 'next/link';
import { Button } from '@/components/ui/button';
import { useConfirm } from '@/components/ui/dialog';
import { Input } from '@/components/ui/input';
import { useAuth } from '@/components/providers/AuthProvider';
import { apiRequest } from '@/lib/saas-types';
import { friendlyError, humanize } from '@/lib/humanize';
import { formatDate } from './format';
import { Frame, Section } from './kit';

// Shape from GET /api/v1/admin/clips/lookup (apps/api/src/admin-control-routes.ts).
interface FoundClip {
  id: string;
  title: string;
  workspaceId: string;
  workspaceName: string;
  executionStatus: string;
  createdAt: string;
  shareUrl: string | null;
  livePosts: string[];
}

/** Takes one clip down, for example after a copyright complaint: find it by any link to it, look, then remove it. */
export function ClipRemovalPanel() {
  const { token, notify } = useAuth();
  const [q, setQ] = useState('');
  const [found, setFound] = useState<FoundClip[] | null>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const { confirm, dialog } = useConfirm();

  async function find(event: React.FormEvent) {
    event.preventDefault();
    if (!token || !q.trim()) return;
    setBusy('find');
    const res = await apiRequest<{ clips: FoundClip[] }>(`/api/v1/admin/clips/lookup?q=${encodeURIComponent(q.trim())}`, { token });
    setBusy(null);
    if (res.ok) setFound(res.json.data?.clips ?? []);
    else notify(friendlyError(res.json.error, 'Could not look for the clip. Try again.'), 'error');
  }

  async function remove(clip: FoundClip) {
    if (!token) return;
    const live = clip.livePosts.length
      ? ` It is live on ${[...new Set(clip.livePosts)].map((platform) => humanize(platform)).join(', ')}; that copy stays until its owner removes it there.`
      : '';
    if (!await confirm({
      title: 'Remove this clip for good?',
      description: `"${clip.title}" and its files are deleted from ${clip.workspaceName}. This cannot be undone, and the owner is not told.${live}`,
      confirmLabel: 'Remove clip',
      destructive: true,
    })) return;
    setBusy(clip.id);
    const res = await apiRequest(`/api/v1/admin/clips/${clip.id}/remove`, { method: 'POST', token, body: { reason: 'Removed by support' } });
    setBusy(null);
    if (!res.ok) {
      notify(friendlyError(res.json.error, 'Could not remove the clip. Try again.'), 'error');
      return;
    }
    notify('Clip removed.', 'success');
    // Nothing left to show: back to the empty search, not "No clip has that link".
    setFound((list) => { const rest = list?.filter((row) => row.id !== clip.id); return rest?.length ? rest : null; });
    setQ('');
  }

  return (
    <Section title="Take a clip down" description="For a copyright complaint, or a customer who cannot do it themselves.">
      <Frame className="space-y-3 p-4">
        <form onSubmit={(event) => void find(event)} className="flex flex-wrap items-center gap-2">
          <Input
            aria-label="Link to the clip"
            placeholder="Share link, clip page, post link or clip ID"
            value={q}
            onChange={(event) => setQ(event.target.value)}
            className="h-9 min-w-0 flex-1 basis-64"
          />
          <Button type="submit" variant="outline" pending={busy === 'find'} disabled={!q.trim()}>Find clip</Button>
        </form>
        {found && !found.length && (
          <p className="text-sm text-muted-foreground">No clip has that link. A post link works only for posts made from here.</p>
        )}
        {found && found.length > 0 && (
          <ul className="divide-y divide-border rounded-md border border-border">
            {found.map((clip) => (
              <li key={clip.id} className="flex flex-wrap items-center justify-between gap-3 px-3 py-2.5 text-sm">
                <div className="min-w-0">
                  <div className="truncate font-medium">{clip.title}</div>
                  <div className="text-xs text-muted-foreground">
                    <Link href={`/admin/workspaces?open=${clip.workspaceId}`} className="hover:text-foreground hover:underline">{clip.workspaceName}</Link>
                    {` · made ${formatDate(clip.createdAt)}`}
                    {clip.shareUrl && <> · <a href={clip.shareUrl} target="_blank" rel="noreferrer" className="underline underline-offset-2 hover:text-foreground">Watch it</a></>}
                  </div>
                </div>
                <Button size="sm" variant="destructive" pending={busy === clip.id} onClick={() => void remove(clip)}>Remove clip</Button>
              </li>
            ))}
          </ul>
        )}
      </Frame>
      {dialog}
    </Section>
  );
}
