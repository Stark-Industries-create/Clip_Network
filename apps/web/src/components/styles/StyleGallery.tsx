'use client';

import React, { useRef, useState } from 'react';
import { Check } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { ToggleGroup, ToggleGroupItem } from '@/components/ui/toggle-group';
import type { EditingStyle, EditingStyleList } from '@/lib/editing-style';
import { StyleOffer } from '@/components/PlanOffer';
import { styleTabs } from '@/lib/run-style';
import { StyleDetail, StyleTile } from './StylePicker';

/**
 * Every style as a playing example, by kind, with the one being looked at large beside the grid: who it is for, what it
 * does, and the button that makes new clips use it. The workspace's own styles are the first kind.
 */
export function StyleGallery({ list, canEdit, busy, onDefault, onEdit, onDelete }: {
  list: EditingStyleList;
  canEdit: boolean;
  busy: boolean;
  /** Makes new clips use this style, or plain captions with null. */
  onDefault: (id: string | null) => void;
  /** Opens the style in the studio (a built-in one as a copy). */
  onEdit: (style: EditingStyle) => void;
  onDelete: (style: EditingStyle) => void;
}) {
  const groups = styleTabs(list);
  const [kind, setKind] = useState('');
  const [looking, setLooking] = useState('');
  const detail = useRef<HTMLDivElement>(null);
  const home = groups.find((group) => group.styles.some((style) => style.id === list.defaultStyleId))
    ?? groups.find((group) => group.styles.length > 1) ?? groups[0];
  const current = groups.find((group) => group.label === kind) ?? home;
  const shown = current?.styles.find((style) => style.id === looking)
    ?? current?.styles.find((style) => style.id === list.defaultStyleId) ?? current?.styles[0];
  if (!current || !shown) return null;
  const inUse = [...list.custom, ...list.builtIn].find((style) => style.id === list.defaultStyleId);
  const isDefault = shown.id === list.defaultStyleId;

  function look(id: string) {
    setLooking(id);
    // On a narrow screen the large example sits above the grid: bring it back into view.
    if (window.matchMedia('(max-width: 1023px)').matches) {
      detail.current?.scrollIntoView({ behavior: window.matchMedia('(prefers-reduced-motion: reduce)').matches ? 'auto' : 'smooth', block: 'start' });
    }
  }

  return (
    <div className="space-y-6">
      <p className="text-sm text-muted-foreground">
        New clips use <strong className="font-medium text-foreground">{inUse?.name ?? 'plain captions'}</strong>. A creator can have their own style.
        {!canEdit && ' Only owners and admins can change this.'}
      </p>
      <ToggleGroup type="single" value={current.label} onValueChange={(label) => { if (label) { setKind(label); setLooking(''); } }}
        aria-label="Kind of style" className="-mx-1 flex-nowrap justify-start overflow-x-auto p-1 [scrollbar-width:none] lg:flex-wrap [&>*]:shrink-0">
        {groups.map((group) => <ToggleGroupItem key={group.label} value={group.label}>{group.label}</ToggleGroupItem>)}
      </ToggleGroup>
      <div className="grid gap-8 lg:grid-cols-[minmax(0,1fr)_18rem] lg:items-start">
        <div ref={detail} className="scroll-mt-20 lg:sticky lg:top-20 lg:order-2">
          {/* As tall as the window allows with the facts and buttons still in view under it. */}
          <StyleDetail style={shown} pictureClassName="md:w-[clamp(9rem,calc((100dvh_-_36rem)*9/16),18rem)]">
            <div className="space-y-2">
              {shown.locked ? <StyleOffer name={shown.name} /> : canEdit && (isDefault ? (
                <p className="flex min-h-9 items-center gap-2 text-sm font-medium"><Check className="h-4 w-4 text-success" aria-hidden /> New clips use this style</p>
              ) : (
                <Button className="w-full" disabled={busy} onClick={() => onDefault(shown.id)}>Use for new clips</Button>
              ))}
              <div className="flex gap-2">
                {!shown.locked && <Button variant="outline" className="flex-1" disabled={busy} onClick={() => onEdit(shown)}>
                  {!canEdit ? 'See settings' : shown.builtIn ? 'Copy and change' : 'Change'}
                </Button>}
                {canEdit && !shown.builtIn && <Button variant="ghost" disabled={busy} onClick={() => onDelete(shown)}>Delete</Button>}
              </div>
              {canEdit && isDefault && <Button variant="ghost" className="w-full text-muted-foreground" disabled={busy} onClick={() => onDefault(null)}>Use plain captions instead</Button>}
            </div>
          </StyleDetail>
        </div>
        <ul className="grid grid-cols-2 content-start gap-x-4 gap-y-6 sm:grid-cols-3 xl:grid-cols-4">
          {current.styles.map((style) => (
            <li key={style.id}>
              <StyleTile style={style} label={style.id === list.defaultStyleId ? `${style.name} (in use)` : style.name}
                selected={style.id === shown.id} onSelect={() => look(style.id)} autoPlay />
            </li>
          ))}
        </ul>
      </div>
    </div>
  );
}
