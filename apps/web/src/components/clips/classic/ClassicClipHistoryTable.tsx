'use client';

// A frozen copy of components/clips/ClipHistoryTable.tsx as it was before the Clips library redesign, used only by the classic
// page (?layout=classic) so that page does not change while the shared component is restyled. Delete it with
// ClassicClipLibrary after one release.

import React, { useState } from 'react';
import Link from 'next/link';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Clapperboard, Plus, SearchX } from 'lucide-react';
import { EmptyState } from '@/components/ui/empty-state';
import { type ClipListItem } from '@/lib/saas-types';
import { humanize } from '@/lib/humanize';

/** Every clip we've made, with its status and brand-check score. Searches by clip ID or title. */
export function ClipHistoryTable({
  clips,
  loadState,
  onRetry,
}: {
  clips: ClipListItem[];
  loadState: 'loading' | 'ready' | 'error';
  onRetry: () => void;
}) {
  const [q, setQ] = useState('');

  const filtered = clips.filter(
    (c) =>
      !q.trim() ||
      c.id.toLowerCase().includes(q.toLowerCase()) ||
      c.title.toLowerCase().includes(q.toLowerCase()),
  );

  return (
    <div className="space-y-4">
      <Input
        placeholder="Search clips…"
        aria-label="Search clips"
        value={q}
        onChange={(e) => setQ(e.target.value)}
        className="max-w-sm h-9 text-xs"
      />

      {loadState === 'error' && (
        <div role="alert" className="flex items-center gap-3 text-sm">
          <span>Could not load your clips.</span>
          <Button size="sm" variant="outline" onClick={onRetry}>Retry</Button>
        </div>
      )}
      {loadState === 'ready' && filtered.length === 0 ? (
        clips.length === 0 ? (
          <EmptyState compact icon={Clapperboard} title="No clips yet" description="Clips you make show up here with their status and brand-check score."
            action={{ label: 'New clip', href: '/clips/new', icon: Plus }} />
        ) : (
          <EmptyState compact icon={SearchX} title="No clips match your search" description="Try a different clip title."
            action={{ label: 'Clear search', onClick: () => setQ('') }} />
        )
      ) : (
      <div className="overflow-x-auto rounded-xl border border-border surface">
        {loadState === 'loading' && clips.length === 0 ? (
          <p role="status" className="p-8 text-center text-xs text-muted-foreground">Loading clips…</p>
        ) : filtered.length === 0 ? (
          <div className="p-8 text-center text-xs text-muted-foreground">Clips could not be shown.</div>
        ) : (
          <table className="w-full text-left text-xs">
            <thead className="border-b border-border text-muted-foreground">
              <tr>
                <th className="p-3.5">Clip</th>
                <th className="p-3.5">Creator</th>
                <th className="p-3.5">Length</th>
                <th className="p-3.5">Status</th>
                <th className="p-3.5">Brand check</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-border">
              {filtered.map((c) => (
                <tr key={c.id} className="hover:bg-secondary/30">
                  <td className="p-3.5 font-medium">
                    <Link href={`/clips/${c.id}`} className="text-primary hover:underline">{c.title}</Link>
                  </td>
                  <td className="p-3.5 text-muted-foreground">{c.creator?.displayName ?? 'Unknown'}</td>
                  <td className="p-3.5 font-mono">{Math.round(c.durationSec)}s</td>
                  <td className="p-3.5"><Badge variant="outline">{humanize(c.executionStatus)}</Badge></td>
                  <td className="p-3.5 font-mono">{c.complianceScore}/100</td>
                </tr>
              ))}
            </tbody>
          </table>
        )}
      </div>
      )}
    </div>
  );
}
