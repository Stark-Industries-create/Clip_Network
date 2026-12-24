'use client';

import { useState, type CSSProperties, type ReactNode } from 'react';
import { ChevronDown, Lock } from 'lucide-react';
import type { CaptionLook } from '@clip-network/shared';
import { Button } from '@/components/ui/button';
import { PlanOffer } from '@/components/PlanOffer';
import { StylePicture, styleExample } from '@/components/styles/StylePicture';
import { cn } from '@/lib/utils';
import type { StyleOption } from './ToolRail';

/** How many looks show before "More styles". */
const FIRST = 6;

/** Each caption font with a browser fallback of the same kind, for the small previews. */
const FALLBACK: Record<CaptionLook['font'], string> = {
  'DejaVu Sans': 'sans-serif',
  'DejaVu Serif': 'serif',
  'DejaVu Sans Mono': 'monospace',
  'Noto Sans': 'sans-serif',
  'Noto Serif': 'serif',
  Anton: 'Impact, "Arial Narrow", sans-serif',
  Caveat: 'cursive',
  'Permanent Marker': 'cursive',
  'Instrument Serif': 'serif',
};

interface Tile { id: string; name: string; description?: string | null; captions: CaptionLook | null; locked?: boolean; option?: StyleOption; pick: () => void }

/**
 * The caption looks as a grid of small previews: the first six, with "More styles" for the rest. The chosen
 * look always shows, even when it sits further down the list.
 */
export function StylePresetGrid({ presets, selectedId, plainSelected, onPick, onPlain }: {
  presets: StyleOption[];
  selectedId: string | null;
  plainSelected: boolean;
  onPick: (option: StyleOption) => void;
  onPlain: () => void;
}) {
  const [showAll, setShowAll] = useState(false);
  const [pointed, setPointed] = useState<string | null>(null);
  // A style that is not on the plan, once pressed: the offer shows instead of using it.
  const [wanted, setWanted] = useState<string | null>(null);
  // The styles the plan has come first; the one the clip was made with can always be picked again.
  const ordered = [...presets].sort((a, b) => Number(Boolean(a.locked)) - Number(Boolean(b.locked)));
  const tiles: Tile[] = [
    ...ordered.map((option) => {
      const locked = Boolean(option.locked) && option.id !== selectedId;
      return { id: option.id, name: option.name, description: option.description, captions: option.spec.captions, option, locked,
        pick: () => { setWanted(locked ? option.name : null); if (!locked) onPick(option); } };
    }),
    { id: 'plain', name: 'Plain captions', description: 'The clip’s own caption preset, with no style.', captions: null, pick: () => { setWanted(null); onPlain(); } },
  ];
  const isSelected = (tile: Tile) => (tile.captions ? !plainSelected && selectedId === tile.id : plainSelected);
  const chosen = tiles.findIndex(isSelected);
  const visible = showAll || tiles.length <= FIRST
    ? tiles
    : chosen >= FIRST ? [...tiles.slice(0, FIRST - 1), tiles[chosen]!] : tiles.slice(0, FIRST);

  return (
    <div className="space-y-2">
      <div className="grid grid-cols-3 gap-2" id="style-tiles">
        {visible.map((tile) => {
          const on = isSelected(tile);
          return (
            <button key={tile.id} type="button" aria-pressed={on} title={tile.description ?? undefined} onClick={tile.pick}
              onPointerEnter={() => setPointed(tile.id)} onPointerLeave={() => setPointed(null)} onFocus={() => setPointed(tile.id)} onBlur={() => setPointed(null)}
              className="group min-w-0 text-left focus-visible:outline-hidden">
              <span className={cn('relative block overflow-hidden rounded-md ring-offset-2 ring-offset-background group-focus-visible:ring-2 group-focus-visible:ring-ring', on && 'ring-2 ring-foreground')}>
                {tile.option && styleExample(tile.option.id)
                  ? <StylePicture style={tile.option} active={pointed === tile.id} />
                  : <span className="flex aspect-[9/16] items-end bg-[#111110] [&>*]:w-full"><CaptionPreview captions={tile.captions} /></span>}
                {tile.locked && (
                  <span className="absolute left-1 top-1 flex h-5 w-5 items-center justify-center rounded bg-black/75 text-white">
                    <Lock className="h-3 w-3" aria-hidden /><span className="sr-only">Part of Starter</span>
                  </span>
                )}
              </span>
              <span className={cn('mt-1.5 block truncate text-xs', on ? 'font-medium text-foreground' : 'text-muted-foreground')}>{tile.name}</span>
            </button>
          );
        })}
      </div>
      {wanted && <div role="status"><PlanOffer>{wanted} is part of Starter.</PlanOffer></div>}
      {tiles.length > FIRST && (
        <Button type="button" size="sm" variant="ghost" aria-expanded={showAll} aria-controls="style-tiles" onClick={() => setShowAll((v) => !v)} className="w-full">
          {showAll ? 'Fewer styles' : `More styles (${tiles.length - FIRST})`}
          <ChevronDown className={`h-3.5 w-3.5 transition-transform ${showAll ? 'rotate-180' : ''}`} aria-hidden />
        </Button>
      )}
    </div>
  );
}

/** A dark frame with a short line drawn in the look's font, colours, case, outline and box; the last word is highlighted. */
function CaptionPreview({ captions }: { captions: CaptionLook | null }) {
  const look = captions;
  const place = look?.position === 'TOP' ? 'items-start' : look?.position === 'MIDDLE' ? 'items-center' : 'items-end';
  const stroke = look ? Math.min(1.5, look.outlinePx / 4) : 1;
  const shadow = look ? look.shadowPx / 3 : 0;
  const text: CSSProperties = {
    fontFamily: look ? `'${look.font}', ${FALLBACK[look.font]}` : 'sans-serif',
    fontSize: `${Math.round((look?.sizePx ?? 56) * 0.22)}px`,
    fontWeight: look && !look.bold ? 400 : 700,
    textTransform: look?.uppercase ? 'uppercase' : 'none',
    color: look?.textColor ?? '#FFFFFF',
    WebkitTextStroke: stroke > 0 ? `${stroke}px ${look?.outlineColor ?? '#000000'}` : undefined,
    paintOrder: 'stroke fill',
    textShadow: shadow > 0 ? `0 ${shadow}px ${shadow}px rgba(0,0,0,0.8)` : undefined,
    lineHeight: 1.15,
  };
  const boxed: ReactNode = (
    <span className="rounded-sm px-1" style={{
      ...text,
      backgroundColor: look?.background ? withAlpha(look.backgroundColor, look.backgroundOpacity) : undefined,
    }}>
      That was <span style={{ color: look?.highlightColor ?? '#FFFFFF' }}>huge</span>
    </span>
  );
  return (
    <span aria-hidden className={`flex aspect-[16/10] justify-center bg-[#14120f] p-1.5 text-center ${place}`}>{boxed}</span>
  );
}

function withAlpha(hex: string, opacity: number) {
  const alpha = Math.round((Math.max(0, Math.min(100, opacity)) / 100) * 255).toString(16).padStart(2, '0');
  return `${hex}${alpha}`;
}
