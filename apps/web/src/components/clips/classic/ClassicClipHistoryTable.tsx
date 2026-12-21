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
import { Table, TableHeader, TableBody, TableRow, TableHead, TableCell } from '@/components/ui/table';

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
          <Button size="sm" variant="outline" onClick={onRetry}>Try again</Button>
        </div>
      )}
      {loadState === 'ready' && filtered.length === 0 ? (
        clips.length === 0 ? (
          <EmptyState compact icon={Clapperboard} title="No clips yet" description="Your clips appear here."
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
          <Table>
            <TableHeader>
              <TableRow>
                <TableHead>Clip</TableHead>
                <TableHead>Creator</TableHead>
                <TableHead>Length</TableHead>
                <TableHead>Status</TableHead>
                <TableHead>Brand check</TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {filtered.map((c) => (
                <TableRow key={c.id} className="hover:bg-secondary/30">
                  <TableCell className="font-medium">
                    <Link href={`/clips/${c.id}`} className="text-primary hover:underline">{c.title}</Link>
                  </TableCell>
                  <TableCell className="text-muted-foreground">{c.creator?.displayName ?? 'Unknown'}</TableCell>
                  <TableCell className="font-mono">{Math.round(c.durationSec)}s</TableCell>
                  <TableCell><Badge variant="outline">{humanize(c.executionStatus)}</Badge></TableCell>
                  <TableCell className="font-mono">{c.complianceScore}/100</TableCell>
                </TableRow>
              ))}
            </TableBody>
          </Table>
        )}
      </div>
      )}
    </div>
  );
}
