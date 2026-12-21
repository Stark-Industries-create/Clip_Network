'use client';

import React, { Suspense, useState } from 'react';
import { useRouter, useSearchParams } from 'next/navigation';
import { AppShell } from '@/components/layout/AppShell';
import { ReplayStart } from '@/components/ReplayStart';
import { RunStyleSelect } from '@/components/styles/RunStyleSelect';
import { LookCard, LookPicture } from '@/components/styles/LookPicture';
import { PageStack, Section } from '@/components/ui/section';
import { RECIPES, pillsFromRunStyle, recipeFor, runStyleFromPills, type RunStyle, type StylePills } from '@/lib/run-style';

/** The look chosen in the paste box, carried in the address; anything unreadable is left out (the API checks the rest). */
function readStyle(raw: string | null): RunStyle | null {
  try { return raw ? JSON.parse(raw) as RunStyle : null; } catch { return null; }
}

const SWITCHES: { key: keyof StylePills; label: string }[] = [
  { key: 'wordPop', label: 'Word-pop captions' },
  { key: 'facecamSplit', label: 'Facecam split' },
  { key: 'autoSfx', label: 'Sound effects' },
];

/**
 * Clip one finished replay. Two columns, like a render setup: on the left the link, the part to clip and the cost;
 * on the right a picture of how the clips will look, with the style cards under it. The style chosen in the paste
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
  const picked = recipeFor(pills);
  const recipe = RECIPES.find((r) => r.key === picked);
  return (
    <AppShell title="Clip a video" subtitle="Pick a part, then get clips.">
      <PageStack>
        <div className="grid gap-8 lg:grid-cols-[minmax(0,1fr)_22rem] lg:items-start">
          {/* No box around the form: the replay preview ReplayStart shows is its own box, and a box in a box is banned. */}
          <Section title="Video link" className="min-w-0">
            <ReplayStart initialUrl={initialUrl} style={style} onSubmitted={({ videoId }) => router.push(`/replays/${videoId}`)}
              onImported={(videoId) => router.push(`/replays/${videoId}`)} submitLabel="Get clips" />
          </Section>

          <aside aria-label="How the clips will look" className="space-y-4 lg:sticky lg:top-20">
            <RunStyleSelect value={styleId} onChange={(id, studio, sound) => {
              setStyleId(id);
              if (id) setPills(p => ({ ...p, autoSfx: sound, facecamSplit: studio ? false : p.facecamSplit }));
            }} />
            <div className="flex items-end gap-4">
              <LookPicture pills={pills} size="lg" className="w-40 shrink-0 shadow-lg" />
              <div className="min-w-0 pb-1 text-sm">
                <p className="font-medium">{style ? recipe?.label ?? 'Your own mix' : "The channel's saved look"}</p>
                {!style && <p className="mt-0.5 text-xs text-muted-foreground">Pick a style to use another one for this video.</p>}
                <ul className="mt-2 space-y-1.5">
                  {SWITCHES.map((item) => (
                    <li key={item.key}>
                      <label className="flex min-h-8 cursor-pointer items-center gap-2 text-xs">
                        <input type="checkbox" className="accent-primary" checked={pills[item.key]}
                          onChange={(e) => choose({ ...pills, [item.key]: e.target.checked })} />
                        <span className={pills[item.key] ? 'text-foreground' : 'text-muted-foreground'}>{item.label}</span>
                      </label>
                    </li>
                  ))}
                </ul>
              </div>
            </div>
            <div role="group" aria-label="Style" className="grid gap-2">
              {RECIPES.map((r) => (
                <LookCard key={r.key} pills={r.pills} label={r.label} hint={r.hint} selected={Boolean(style) && picked === r.key}
                  onSelect={() => choose({ ...r.pills })} />
              ))}
            </div>
          </aside>
        </div>
      </PageStack>
    </AppShell>
  );
}

/** useSearchParams needs a Suspense boundary so the page can be built ahead of time. */
export default function NewReplayPage() {
  return <Suspense><NewReplay /></Suspense>;
}
