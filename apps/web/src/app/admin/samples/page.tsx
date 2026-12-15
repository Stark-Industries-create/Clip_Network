'use client';

import React, { useState } from 'react';
import Link from 'next/link';
import { Film, Loader2, Plus, X } from 'lucide-react';
import { Button } from '@/components/ui/button';
import {
  AdminPage, DataBoundary, EmptyState, Frame, LoadingPanel, RefreshControl, Section, useAdminData,
} from '@/components/admin/console/kit';
import { useAuth } from '@/components/providers/AuthProvider';
import { apiRequest } from '@/lib/saas-types';

interface SamplesData {
  samples: { id: string; title: string; creator: string; clipCount: number }[];
  recordings: { id: string; title: string; creator: string; clipCount: number; thumbnailUrl: string | null; isSample: boolean }[];
}

/**
 * Sample projects: finished clips every new workspace can watch on Home before its own are made. Staff pick
 * them from the recordings in their own workspace; removing one leaves the source clips untouched.
 */
export default function AdminSamplesPage() {
  const { token, notify } = useAuth();
  const state = useAdminData<SamplesData>('/api/v1/admin/samples');
  const [busy, setBusy] = useState<string | null>(null);

  async function run(key: string, path: string, method: 'POST' | 'DELETE', body: unknown, done: string) {
    if (!token || busy) return;
    setBusy(key);
    const res = await apiRequest(path, { method, token, body });
    setBusy(null);
    if (res.ok) {
      notify(done, 'success');
      await state.reload();
    } else {
      notify(typeof res.json.error === 'string' && res.json.error ? res.json.error : 'That did not work. Try again.', 'error');
    }
  }

  return (
    <AdminPage
      title="Samples"
      description="Finished clips that every new workspace sees on Home before its own are ready. Use recordings you have the rights to show."
      actions={<RefreshControl updatedAt={state.updatedAt} refreshing={state.refreshing} onRefresh={() => void state.reload()} />}
    >
      <DataBoundary
        state={state}
        loading={(
          <>
            <Section title="Showing on Home"><LoadingPanel rows={3} label="Loading samples" /></Section>
            <Section title="Your recordings"><LoadingPanel label="Loading recordings" /></Section>
          </>
        )}
      >
        {(data) => (
          <>
            <Section title="Showing on Home" count={data.samples.length}>
              {data.samples.length === 0 ? (
                <EmptyState icon={Film} title="No samples yet"
                  description="New workspaces see an empty Home until you add one. Pick a recording below." />
              ) : (
                <Frame>
                  <ul className="divide-y divide-border">
                    {data.samples.map((s) => (
                      <li key={s.id} className="flex flex-wrap items-center gap-3 px-4 py-3 text-sm">
                        <div className="min-w-0 flex-1">
                          <Link href={`/demo/${s.id}`} className="line-clamp-1 font-medium hover:underline">{s.title}</Link>
                          <p className="text-xs text-muted-foreground">{s.creator} · {s.clipCount} {s.clipCount === 1 ? 'clip' : 'clips'}</p>
                        </div>
                        <Button size="sm" variant="outline" disabled={!!busy}
                          onClick={() => void run(`rm-${s.id}`, `/api/v1/admin/samples/${s.id}`, 'DELETE', undefined, 'Removed from samples.')}>
                          {busy === `rm-${s.id}` ? <Loader2 className="mr-1.5 h-3.5 w-3.5 animate-spin" /> : <X className="mr-1.5 h-3.5 w-3.5" />} Remove
                        </Button>
                      </li>
                    ))}
                  </ul>
                </Frame>
              )}
            </Section>
            <Section title="Your recordings" count={data.recordings.length}>
              {data.recordings.length === 0 ? (
                <EmptyState icon={Film} title="No recordings with finished clips"
                  description="Clip a recording in your own workspace first, then add it here." />
              ) : (
                <Frame>
                  <ul className="divide-y divide-border">
                    {data.recordings.map((r) => (
                      <li key={r.id} className="flex flex-wrap items-center gap-3 px-4 py-3 text-sm">
                        <div className="min-w-0 flex-1">
                          <p className="line-clamp-1 font-medium">{r.title}</p>
                          <p className="text-xs text-muted-foreground">{r.creator} · {r.clipCount} finished {r.clipCount === 1 ? 'clip' : 'clips'}</p>
                        </div>
                        {r.isSample ? (
                          <span className="text-xs text-muted-foreground">On Home</span>
                        ) : (
                          <Button size="sm" variant="outline" disabled={!!busy}
                            onClick={() => void run(`add-${r.id}`, '/api/v1/admin/samples', 'POST', { videoId: r.id }, 'Added. New workspaces see it on Home.')}>
                            {busy === `add-${r.id}` ? <Loader2 className="mr-1.5 h-3.5 w-3.5 animate-spin" /> : <Plus className="mr-1.5 h-3.5 w-3.5" />} Use as sample
                          </Button>
                        )}
                      </li>
                    ))}
                  </ul>
                </Frame>
              )}
            </Section>
          </>
        )}
      </DataBoundary>
    </AdminPage>
  );
}
