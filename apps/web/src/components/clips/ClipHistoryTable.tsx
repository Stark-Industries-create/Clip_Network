'use client';

import React, { useState } from 'react';
import Link from 'next/link';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { type ClipJob } from '@/lib/saas-types';
import { humanize } from '@/lib/humanize';

/** Every clip we've made, with its status and brand-check score. Searches by clip ID or title. */
export function ClipHistoryTable({
  clips,
  loadState,
  onRetry,
}: {
  clips: ClipJob[];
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
      <div className="overflow-x-auto rounded-lg border border-border bg-card">
        {loadState === 'loading' && clips.length === 0 ? (
          <p role="status" className="p-8 text-center text-xs text-muted-foreground">Loading clips…</p>
        ) : filtered.length === 0 ? (
          <div className="p-8 text-center text-xs text-muted-foreground">
            {loadState === 'error' ? 'Clips could not be shown.' : clips.length === 0 ? 'No clips yet.' : 'No clips match your search.'}
          </div>
        ) : (
          <table className="w-full text-left text-xs">
            <thead className="border-b border-border font-mono text-muted-foreground">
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
                  <td className="p-3.5 text-muted-foreground">{c.creator?.displayName ?? '—'}</td>
                  <td className="p-3.5 font-mono">{Math.round(c.durationSec)}s</td>
                  <td className="p-3.5"><Badge variant="outline">{humanize(c.executionStatus)}</Badge></td>
                  <td className="p-3.5 font-mono">{c.complianceScore}/100</td>
                </tr>
              ))}
            </tbody>
          </table>
        )}
      </div>
    </div>
  );
}
