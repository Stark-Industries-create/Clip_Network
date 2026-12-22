'use client';

import React, { Suspense, useState } from 'react';
import { useRouter, useSearchParams } from 'next/navigation';
import { ChevronDown } from 'lucide-react';
import { AppShell } from '@/components/layout/AppShell';
import { ReplayStart } from '@/components/ReplayStart';
import { StylePicker } from '@/components/styles/StylePicker';
import { PageStack } from '@/components/ui/section';
import { pillsForStyle, pillsFromRunStyle, runStyleFromPills, type RunStyle, type StylePills } from '@/lib/run-style';

/** The look chosen in the paste box, carried in the address; anything unreadable is left out (the API checks the rest). */
function readStyle(raw: string | null): RunStyle | null {
  try { return raw ? JSON.parse(raw) as RunStyle : null; } catch { return null; }
}

const SWITCHES: { key: keyof StylePills; label: string }[] = [
  { key: 'wordPop', label: 'Word-pop captions' },
  { key: 'facecamSplit', label: 'Split screen for gameplay with a facecam' },
  { key: 'autoSfx', label: 'Sound effects' },
];

/**
 * Clip one finished replay. Two columns: on the left the video, the part to clip, what to look for and the styles with
 * their examples playing; on the right what it costs, the button and the smaller choices. The style chosen in the paste
 * box arrives in the address and can be changed here. With no style in the address and nothing changed here, no
 * style is sent, so the channel's own saved look still applies.
 */
function NewReplay() {
  const router = useRouter();
  const params = useSearchParams();
  const initialUrl = params.get('url') ?? '';
  const [fromAddress] = useState(() => readStyle(params.get('style')));
  const [pills, setPills] = useState<StylePills>(() => pillsFromRunStyle(fromAddress));
  const [styleId, setStyleId] = useState(fromAddress?.editingStyleId ?? '');
  const [changed, setChanged] = useState(false);
  const choose = (next: StylePills) => { setPills(next); setChanged(true); };
  const style = fromAddress || changed || styleId ? runStyleFromPills(pills, styleId) : null;
  return (
    <AppShell title="Clip a video">
      <PageStack>
        <ReplayStart initialUrl={initialUrl} style={style} onSubmitted={({ videoId }) => router.push(`/replays/${videoId}`)}
          onImported={(videoId) => router.push(`/replays/${videoId}`)} submitLabel="Get clips"
          look={(
            <StylePicker value={styleId} onChange={(id, picked) => {
              setStyleId(id);
              setPills((p) => (picked ? pillsForStyle(p, picked) : pillsFromRunStyle(fromAddress)));
            }} />
          )}
          aside={(
            <details className="group border-t border-border pt-2">
              <summary className="flex min-h-10 cursor-pointer list-none items-center gap-2 rounded-md text-sm text-muted-foreground outline-none hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring [&::-webkit-details-marker]:hidden">
                <ChevronDown aria-hidden className="h-4 w-4 -rotate-90 transition-transform group-open:rotate-0 motion-reduce:transition-none" />
                More options
              </summary>
              <ul>
                {SWITCHES.filter((item) => !styleId || item.key !== 'wordPop').map((item) => (
                  <li key={item.key}>
                    <label className="flex min-h-10 cursor-pointer items-center gap-2 text-sm">
                      <input type="checkbox" className="accent-primary" checked={pills[item.key]}
                        onChange={(e) => choose({ ...pills, [item.key]: e.target.checked })} />
                      {item.label}
                    </label>
                  </li>
                ))}
              </ul>
            </details>
          )} />
      </PageStack>
    </AppShell>
  );
}

/** useSearchParams needs a Suspense boundary so the page can be built ahead of time. */
export default function NewReplayPage() {
  return <Suspense><NewReplay /></Suspense>;
}
