'use client';

import React, { Suspense } from 'react';
import { useRouter, useSearchParams } from 'next/navigation';
import { AppShell } from '@/components/layout/AppShell';
import { ReplayStart } from '@/components/ReplayStart';

/** Clip one finished replay: paste it, pick a part if it is longer than the plan allows, and watch its best clip. */
function NewReplay() {
  const router = useRouter();
  const initialUrl = useSearchParams().get('url') ?? '';
  return (
    <AppShell title="Clip a replay" subtitle="One finished broadcast. Its strongest moment is made first." breadcrumb="OPERATIONS / CLIP A REPLAY">
      <div className="max-w-2xl rounded-lg border border-border bg-card p-5">
        <ReplayStart initialUrl={initialUrl} onSubmitted={({ videoId }) => router.push(`/replays/${videoId}`)}
          onImported={(videoId) => router.push(`/replays/${videoId}`)} />
      </div>
    </AppShell>
  );
}

/** useSearchParams needs a Suspense boundary so the page can be built ahead of time. */
export default function NewReplayPage() {
  return <Suspense><NewReplay /></Suspense>;
}
