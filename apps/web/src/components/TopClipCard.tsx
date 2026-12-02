'use client';

import React, { useEffect, useState } from 'react';
import Link from 'next/link';
import { Trophy } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { useAuth } from '@/components/providers/AuthProvider';
import { PlatformIcon } from '@/components/ui/profile-photo';
import { humanize } from '@/lib/humanize';
import { apiRequest } from '@/lib/saas-types';

/** `GET /api/v1/workspace/top-clip`: the clip whose posts have the most views, per platform. */
interface TopClip {
  id: string;
  title: string;
  durationSec: number;
  creatorId: string | null;
  creatorName: string | null;
  views: number;
  likes: number;
  byPlatform: Record<string, number>;
}

/**
 * What worked: the best-performing clip with the views each platform reported, and a button that gives
 * its creator's next clips the same look. Shows nothing until a posted clip has platform numbers.
 */
export function TopClipCard() {
  const { token, notify, permissions } = useAuth();
  const [clip, setClip] = useState<TopClip | null>(null);
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    if (!token) return;
    let cancelled = false;
    void apiRequest<TopClip | null>('/api/v1/workspace/top-clip', { token }).then((res) => {
      if (!cancelled && res.ok) setClip(res.json.data ?? null);
    });
    return () => { cancelled = true; };
  }, [token]);

  if (!clip) return null;

  async function reuseStyle() {
    if (!token || !clip || busy) return;
    setBusy(true);
    const res = await apiRequest<{ creatorName: string | null }>(`/api/v1/clips/${encodeURIComponent(clip.id)}/reuse-style`, { method: 'POST', token });
    setBusy(false);
    notify(res.ok
      ? `${res.json.data?.creatorName ?? 'This creator'}'s next clips use this clip's style, layout and captions.`
      : typeof res.json.error === 'string' ? res.json.error : 'Could not copy the style. Try again.', res.ok ? 'success' : 'error');
  }

  const platforms = Object.entries(clip.byPlatform).sort(([, a], [, b]) => b - a);
  return (
    <section aria-labelledby="top-clip-title" className="flex flex-wrap items-center justify-between gap-4 rounded-lg border border-border bg-card p-5">
      <div className="min-w-0 space-y-1.5">
        <h2 id="top-clip-title" className="flex items-center gap-2 text-xs font-medium text-muted-foreground">
          <Trophy className="h-3.5 w-3.5 text-primary" aria-hidden="true" /> Your top clip
        </h2>
        <Link href={`/clips/${clip.id}`} className="block truncate font-display text-base font-semibold hover:underline">{clip.title}</Link>
        <p className="flex flex-wrap items-center gap-x-4 gap-y-1 text-xs text-muted-foreground">
          <span><strong className="tabular-nums text-foreground">{clip.views.toLocaleString()}</strong> views</span>
          {platforms.map(([platform, views]) => (
            <span key={platform} className="flex items-center gap-1">
              <PlatformIcon platform={platform} className="h-3.5 w-3.5" /> <span className="sr-only">{humanize(platform)}</span>
              <span className="tabular-nums">{views.toLocaleString()}</span>
            </span>
          ))}
          {clip.creatorName && <span>{clip.creatorName}</span>}
        </p>
      </div>
      {clip.creatorId && permissions.includes('clip.edit') && (
        <Button size="sm" variant="outline" disabled={busy} onClick={() => void reuseStyle()}>
          {busy ? 'Copying…' : 'Use this style for the next clips'}
        </Button>
      )}
    </section>
  );
}
