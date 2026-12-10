'use client';

import React, { useCallback, useEffect, useState } from 'react';
import Link from 'next/link';
import { Plus, Scissors, Users } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { QuickStart } from '@/components/QuickStart';
import { AppShell } from '@/components/layout/AppShell';
import { useAuth } from '@/components/providers/AuthProvider';
import { PlatformIcon, ProfilePhoto } from '@/components/ui/profile-photo';
import { humanize } from '@/lib/humanize';
import { apiRequest, type Creator } from '@/lib/saas-types';
import { EmptyState } from '@/components/ui/empty-state';
import { PageStack, Section } from '@/components/ui/section';
import { Skeleton, SkeletonRegion } from '@/components/ui/skeleton';

type CreatorRow = Creator & { _count?: { clips: number; channelVideos: number } };

/** A new clip starts from a tagged creator: pick one to browse the recordings detected on their channel. */
export default function IngestCreatorsPage() {
  const { token } = useAuth();
  const [creators, setCreators] = useState<CreatorRow[] | null>(null);
  const [loadFailed, setLoadFailed] = useState(false);

  const load = useCallback(async () => {
    if (!token) return;
    setLoadFailed(false);
    const res = await apiRequest<CreatorRow[]>('/api/v1/creators', { token });
    if (res.ok && res.json.data) setCreators(res.json.data);
    else setLoadFailed(true);
  }, [token]);

  useEffect(() => {
    void load();
  }, [load]);

  return (
    <AppShell
      title="New clip"
      subtitle="Pick a creator to see every recording found on their channel."
      actions={
        <Button size="sm" variant="outline" asChild>
          <Link href="/clips/new/manual"><Scissors className="mr-1.5 h-3.5 w-3.5" /> Cut a clip by hand</Link>
        </Button>
      }
    >
      <PageStack>
        <QuickStart />
        <Section
          title="Creators"
          count={creators && !loadFailed ? creators.length : undefined}
          description="Pick one to browse the recordings found on their channel."
        >
          {loadFailed ? (
            <div role="alert" className="flex items-center gap-3 text-sm">
              <span>Could not load your creators.</span>
              <Button size="sm" variant="outline" onClick={() => void load()}>Retry</Button>
            </div>
          ) : creators === null ? (
            <SkeletonRegion label="Loading creators…">
              <ul className="grid gap-4 sm:grid-cols-2 xl:grid-cols-3">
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
              title="No creators added yet"
              description="Tag a YouTube, Twitch or Kick channel and its recordings appear here."
              action={{ label: 'Tag a creator', icon: Plus, href: '/creators' }}
            />
          ) : (
            <ul className="grid gap-4 sm:grid-cols-2 xl:grid-cols-3">
              {creators.map((c) => (
                <li key={c.id}>
                  <Link href={`/clips/new/creator/${c.id}`}
                    className="flex h-full items-center gap-4 rounded-lg border border-border bg-card p-4 transition-colors hover:border-primary/60">
                    <ProfilePhoto src={c.avatarUrl} name={c.displayName} size={56} />
                    <div className="min-w-0 flex-1">
                      <h3 className="truncate font-display text-sm font-semibold">{c.displayName}</h3>
                      <div className="mt-0.5 flex items-center gap-1.5 text-xs text-muted-foreground">
                        <PlatformIcon platform={c.platform} /> {humanize(c.platform)} · @{c.handle}
                      </div>
                      <div className="mt-2 flex gap-3 text-[11px] text-muted-foreground">
                        <span><strong className="text-foreground">{c._count?.channelVideos ?? 0}</strong> videos found</span>
                        <span><strong className="text-foreground">{c._count?.clips ?? 0}</strong> clips</span>
                      </div>
                      {c.sourceAccessError && <div className="mt-1 truncate text-[11px] text-destructive">{c.sourceAccessError}</div>}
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
