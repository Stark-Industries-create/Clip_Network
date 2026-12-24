'use client';

import React, { useState } from 'react';
import { ToggleGroup, ToggleGroupItem } from '@/components/ui/toggle-group';
import { LookClip } from './LookClip';
import { LOOK_KINDS } from './looks';

/** Pick the kind of video, see five looks made for it. */
export function LookBrowser() {
  const [kind, setKind] = useState(LOOK_KINDS[0].kind);
  const { looks } = LOOK_KINDS.find((item) => item.kind === kind) ?? LOOK_KINDS[0];
  return (
    <div className="space-y-6">
      <ToggleGroup value={kind} onValueChange={setKind} size="default" aria-label="Kind of video">
        {LOOK_KINDS.map((item) => <ToggleGroupItem key={item.kind} value={item.kind} className="pointer-coarse:min-h-11">{item.kind}</ToggleGroupItem>)}
      </ToggleGroup>
      <ul key={kind} className="-mx-4 flex snap-x scroll-px-4 gap-3 overflow-x-auto px-4 [scrollbar-width:none] sm:-mx-6 sm:scroll-px-6 sm:px-6 lg:mx-0 lg:grid lg:grid-cols-5 lg:gap-4 lg:overflow-visible lg:px-0">
        {looks.map((look, i) => (
          <li key={look.id} className="cn-look w-[56vw] max-w-[240px] shrink-0 snap-start space-y-2.5 lg:w-auto lg:max-w-none" style={{ '--i': i } as React.CSSProperties}>
            <div className="relative aspect-[9/16] overflow-hidden rounded-lg bg-black"><LookClip id={look.id} /></div>
            <p className="text-sm font-medium">{look.name}</p>
          </li>
        ))}
      </ul>
    </div>
  );
}
