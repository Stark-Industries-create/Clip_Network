'use client';

import React, { useState } from 'react';
import Link from 'next/link';
import { Check } from 'lucide-react';
import { LoadError } from '@/components/ui/alert';
import { Button } from '@/components/ui/button';
import { Skeleton } from '@/components/ui/skeleton';
import { useAuth } from '@/components/providers/AuthProvider';
import { StyleOffer } from '@/components/PlanOffer';
import { StyleBrowser, useStyles } from '@/components/styles/StylePicker';
import { VIRAL_PACE_STYLE_ID, type EditingStyle } from '@/lib/editing-style';
import { apiRequest } from '@/lib/saas-types';
import { styleVersionRequest } from './edit-style-choice';

/**
 * Pick how the clip is edited (pacing, framing, captions, sound) from every style we have, each shown by its example
 * video, and make a new version in it with one button.
 */
export function EditStylePanel({ clip, busyElsewhere, onQueued }: {
  clip: { id: string; currentVersion?: number; editingStyleId?: string | null };
  /** True while another version is being made. */
  busyElsewhere: boolean;
  onQueued: () => Promise<void> | void;
}) {
  const { token, notify } = useAuth();
  const { list, failed, retry } = useStyles();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [queued, setQueued] = useState<string | null>(null);
  const current = clip.editingStyleId ?? null;

  async function make(style: EditingStyle) {
    if (!token) return;
    setBusy(true);
    setError('');
    const res = await apiRequest(`/api/v1/clips/${clip.id}/versions`, {
      method: 'POST', token, body: styleVersionRequest(clip.currentVersion ?? 1, style.id),
    });
    setBusy(false);
    if (!res.ok) {
      setError(typeof res.json.error === 'string' ? res.json.error : 'Could not make the new version. Try again.');
      return;
    }
    setQueued(style.name);
    notify(`Making a ${style.name} version.`, 'success');
    await onQueued();
  }

  if (failed) return <div className="p-4"><LoadError message="Could not load the styles." onRetry={retry} /></div>;
  if (!list) {
    return (
      <div className="grid grid-cols-2 gap-4 p-4 sm:grid-cols-4" role="status" aria-label="Loading styles">
        {Array.from({ length: 4 }, (_, i) => <Skeleton key={i} className="aspect-[9/16] w-full rounded-lg" />)}
      </div>
    );
  }
  return (
    <div className="p-4">
      <StyleBrowser compact list={list} value={current ?? VIRAL_PACE_STYLE_ID}
        labelFor={(style) => (style.id === current ? `Current: ${style.name}` : style.name)}>
        {(style) => (
          <div className="space-y-2">
            {queued ? (
              <p role="status" className="flex items-start gap-2 text-sm">
                <Check className="mt-0.5 h-4 w-4 shrink-0" aria-hidden />
                Making the {queued} version. It replaces the video above when it is ready.
              </p>
            ) : style.locked && style.id !== current ? <StyleOffer name={style.name} /> : (
              // Solid but not lime: on the clip page the lime stays on approving and posting.
              <Button variant="selected" className="h-11 w-full" pending={busy} disabled={style.id === current || busy || busyElsewhere} onClick={() => void make(style)}>
                {style.id === current ? 'This is the current style' : 'Make this version'}
              </Button>
            )}
            {busyElsewhere && !queued && <p className="text-xs text-muted-foreground">A new version is being made. You can pick again when it is ready.</p>}
            {error && <p role="alert" className="text-sm text-destructive">{error}</p>}
            <Link href={`/clips/${clip.id}/edit`} className="inline-block py-1 text-xs text-muted-foreground underline-offset-4 hover:underline">
              Fine-tune in the editor
            </Link>
          </div>
        )}
      </StyleBrowser>
    </div>
  );
}
