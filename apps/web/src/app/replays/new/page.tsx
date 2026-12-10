'use client';

import React, { Suspense } from 'react';
import { useRouter, useSearchParams } from 'next/navigation';
import { AppShell } from '@/components/layout/AppShell';
import { ReplayStart } from '@/components/ReplayStart';
import { PageStack, Section } from '@/components/ui/section';

/** Clip one finished replay: paste it, pick a part if it is longer than the plan allows, and watch its best clip. */
function NewReplay() {
  const router = useRouter();
  const initialUrl = useSearchParams().get('url') ?? '';
  return (
    <AppShell title="Clip a replay" subtitle="One finished broadcast. Its strongest moment is made first.">
      <PageStack>
        {/* No box around the form: the replay preview ReplayStart shows is its own box, and a box in a box is banned. */}
        <Section title="Replay link" className="max-w-2xl">
          <ReplayStart initialUrl={initialUrl} onSubmitted={({ videoId }) => router.push(`/replays/${videoId}`)}
            onImported={(videoId) => router.push(`/replays/${videoId}`)} />
        </Section>
      </PageStack>
    </AppShell>
  );
}

/** useSearchParams needs a Suspense boundary so the page can be built ahead of time. */
export default function NewReplayPage() {
  return <Suspense><NewReplay /></Suspense>;
}
