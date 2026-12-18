'use client';

import React, { Suspense } from 'react';
import { useRouter, useSearchParams } from 'next/navigation';
import { AppShell } from '@/components/layout/AppShell';
import { ReplayStart } from '@/components/ReplayStart';
import { PageStack, Section } from '@/components/ui/section';
import type { RunStyle } from '@/lib/run-style';

/** The look chosen in the paste box, carried in the address; anything unreadable is left out (the API checks the rest). */
function readStyle(raw: string | null): RunStyle | null {
  try { return raw ? JSON.parse(raw) as RunStyle : null; } catch { return null; }
}

/** Clip one finished replay: paste it, pick a part if it is longer than the plan allows, and watch its best clip. */
function NewReplay() {
  const router = useRouter();
  const params = useSearchParams();
  const initialUrl = params.get('url') ?? '';
  const style = readStyle(params.get('style'));
  return (
    <AppShell title="Clip a video" subtitle="Check the part and the cost, then get clips. The strongest moment is made first.">
      <PageStack>
        {/* No box around the form: the replay preview ReplayStart shows is its own box, and a box in a box is banned. */}
        <Section title="Video link" className="max-w-2xl">
          <ReplayStart initialUrl={initialUrl} style={style} onSubmitted={({ videoId }) => router.push(`/replays/${videoId}`)}
            onImported={(videoId) => router.push(`/replays/${videoId}`)} submitLabel="Get clips" />
        </Section>
      </PageStack>
    </AppShell>
  );
}

/** useSearchParams needs a Suspense boundary so the page can be built ahead of time. */
export default function NewReplayPage() {
  return <Suspense><NewReplay /></Suspense>;
}
