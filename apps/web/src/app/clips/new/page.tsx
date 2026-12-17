'use client';

import React, { useCallback, useEffect, useState } from 'react';
import Link from 'next/link';
import { Scissors, Users } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { HeroPasteBar } from '@/components/HeroPasteBar';
import { AppShell } from '@/components/layout/AppShell';
import { useAuth } from '@/components/providers/AuthProvider';
import { PlatformIcon, ProfilePhoto, Thumbnail } from '@/components/ui/profile-photo';
import { humanize } from '@/lib/humanize';
import type { PickableRecording } from '@/lib/home-turn';
import { momentsLabel, recordingHref } from '@/lib/recording-link';
import { apiRequest, type Creator } from '@/lib/saas-types';
import { EmptyState } from '@/components/ui/empty-state';
import { PageStack, Section } from '@/components/ui/section';
import { Skeleton, SkeletonRegion } from '@/components/ui/skeleton';

type CreatorRow = Creator & { _count?: { clips: number; channelVideos: number } };

/** Enough to choose from at a glance; the rest are on Recordings. */
const PICKS = 4;

/**
 * A new clip starts from a link, from a recording whose best moments are already found, or from a channel, in that
 * order: the paste box is the one main action, the rest are shortcuts to what is already here.
 */
export default function IngestCreatorsPage() {
  const { token, permissions } = useAuth();
  // Only members and up can make clips, from a link or from a moment.
  const canMake = permissions.includes('clip.review') && permissions.includes('clip.edit');
  const [picks, setPicks] = useState<PickableRecording[]>([]);
  const [pickCount, setPickCount] = useState(0);
  const [creators, setCreators] = useState<CreatorRow[] | null>(null);
  const [loadFailed, setLoadFailed] = useState(false);

  const load = useCallback(async () => {
    if (!token) return;
    setLoadFailed(false);
    void apiRequest<PickableRecording[]>(`/api/v1/monitor/videos?state=pick&limit=${PICKS}`, { token }).then((res) => {
      if (!res.ok || !res.json.data) return;
      setPicks(res.json.data);
      setPickCount((res.json as { meta?: { stateCounts?: { pick: number } } }).meta?.stateCounts?.pick ?? res.json.data.length);
    }).catch(() => undefined);
    const res = await apiRequest<CreatorRow[]>('/api/v1/creators', { token });
    // The holder of uploaded files is not a channel anyone can browse.
    if (res.ok && res.json.data) setCreators(res.json.data.filter((creator) => creator.platform !== 'UPLOAD'));
    else setLoadFailed(true);
  }, [token]);

  useEffect(() => {
    void load();
  }, [load]);

  return (
    <AppShell
      title="New clip"
      actions={
        <Button size="sm" variant="outline" asChild>
          <Link href="/clips/new/manual"><Scissors className="mr-1.5 h-3.5 w-3.5" /> Cut a clip by hand</Link>
        </Button>
      }
    >
      <PageStack>
        {canMake && <HeroPasteBar onAdded={() => void load()} />}
        {canMake && picks.length > 0 && (
          <Section title="Moments ready to pick" count={pickCount}
            action={pickCount > picks.length ? <Link href="/sources?tab=pick" className="text-xs text-muted-foreground hover:text-foreground hover:underline">See all</Link> : undefined}>
            <ul className="grid gap-3 sm:grid-cols-2 xl:grid-cols-4">
              {picks.map((recording) => (
                <li key={recording.id}>
                  <Link href={recordingHref(recording)} className="group block rounded-lg outline-none focus-visible:ring-2 focus-visible:ring-ring">
                    <Thumbnail src={recording.thumbnailUrl} className="aspect-video w-full rounded-lg object-cover" />
                    <span className="mt-2 line-clamp-2 text-sm font-medium leading-snug">{recording.title}</span>
                    <span className="mt-0.5 block text-xs text-muted-foreground">{momentsLabel(recording)}</span>
                  </Link>
                </li>
              ))}
            </ul>
          </Section>
        )}
        <Section title="Channels" count={creators && !loadFailed ? creators.length : undefined}>
          {loadFailed ? (
            <div role="alert" className="flex items-center gap-3 text-sm">
              <span>Could not load your channels.</span>
              <Button variant="outline" onClick={() => void load()}>Try again</Button>
            </div>
          ) : creators === null ? (
            <SkeletonRegion label="Loading channels…">
              <ul className="grid gap-4 sm:grid-cols-2 xl:grid-cols-3 2xl:grid-cols-4">
                {[0, 1, 2].map((i) => (
                  <li key={i} className="flex items-center gap-4 rounded-lg border border-border bg-card p-4">
                    <Skeleton className="h-14 w-14 shrink-0 rounded-full" />
                    <div className="flex-1 space-y-2"><Skeleton className="h-4 w-1/2" /><Skeleton className="h-3 w-2/3" /><Skeleton className="h-3 w-1/3" /></div>
                  </li>
                ))}
              </ul>
            </SkeletonRegion>
          ) : creators.length === 0 ? (
            <EmptyState
              icon={Users}
              title="No channels yet"
              description="Paste a YouTube, Twitch or Kick channel above and its recordings show here."
            />
          ) : (
            <ul className="grid gap-4 sm:grid-cols-2 xl:grid-cols-3 2xl:grid-cols-4">
              {creators.map((c) => (
                <li key={c.id}>
                  <Link href={`/clips/new/creator/${c.id}`}
                    className="flex h-full items-center gap-4 rounded-lg border border-border bg-card p-4 transition-colors hover:border-foreground/30">
                    <ProfilePhoto src={c.avatarUrl} name={c.displayName} size={56} />
                    <div className="min-w-0 flex-1">
                      <h3 className="truncate font-display text-sm font-semibold">{c.displayName}</h3>
                      <div className="mt-0.5 flex items-center gap-1.5 text-xs text-muted-foreground">
                        <PlatformIcon platform={c.platform} /> {humanize(c.platform)} · @{c.handle}
                      </div>
                      <div className="mt-2 flex gap-3 text-xs text-muted-foreground">
                        <span><strong className="text-foreground">{c._count?.channelVideos ?? 0}</strong> videos found</span>
                        <span><strong className="text-foreground">{c._count?.clips ?? 0}</strong> clips</span>
                      </div>
                      {c.sourceAccessError && <div className="mt-1 truncate text-xs text-destructive">{c.sourceAccessError}</div>}
                    </div>
                  </Link>
                </li>
              ))}
            </ul>
          )}
        </Section>
      </PageStack>
    </AppShell>
  );
}
