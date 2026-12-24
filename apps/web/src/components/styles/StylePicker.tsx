'use client';

import React, { useEffect, useRef, useState } from 'react';
import Link from 'next/link';
import { Check, LayoutGrid, Lock } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Dialog } from '@/components/ui/dialog';
import { Skeleton } from '@/components/ui/skeleton';
import { ToggleGroup, ToggleGroupItem } from '@/components/ui/toggle-group';
import { useAuth } from '@/components/providers/AuthProvider';
import { apiRequest } from '@/lib/saas-types';
import { styleFacts, styleStory, type EditingStyle, type EditingStyleList } from '@/lib/editing-style';
import { StyleOffer } from '@/components/PlanOffer';
import { styleTabs } from '@/lib/run-style';
import { cn } from '@/lib/utils';
import { StylePicture } from './StylePicture';

/** Shown first on Home: one of each kind, so the common videos need no browsing. */
const FIRST_STYLES = ['gaming', 'reaction-stream', 'podcast-premium', 'viral-pace'].map((id) => `builtin:${id}`);

export interface StyleChoice { value: string; onChange: (id: string, style?: EditingStyle) => void; disabled?: boolean }

export function useStyles() {
  const { token, workspace } = useAuth();
  const [list, setList] = useState<EditingStyleList | null>(null);
  const [failed, setFailed] = useState(false);
  const [attempt, setAttempt] = useState(0);
  useEffect(() => {
    let current = true;
    setList(null);
    setFailed(false);
    if (token) void apiRequest<EditingStyleList>('/api/v1/editing-styles', { token }).then((res) => {
      if (!current) return;
      if (res.ok && res.json.data) setList(res.json.data);
      else setFailed(true);
    }).catch(() => { if (current) setFailed(true); });
    return () => { current = false; };
  }, [token, workspace?.id, attempt]);
  const all = list ? [...list.custom, ...list.builtIn] : [];
  return { list, all, failed, retry: () => setAttempt((n) => n + 1) };
}

export function StyleTile({ style, label = style.name, selected, onSelect, disabled, autoPlay }: {
  style: EditingStyle; label?: string; selected: boolean; onSelect: () => void; disabled?: boolean; autoPlay?: boolean;
}) {
  const [active, setActive] = useState(false);
  const { bestFor, does } = styleStory(style.description);
  const about = bestFor ?? does;
  return (
    <button type="button" aria-pressed={selected} disabled={disabled} title={style.description ?? undefined} onClick={onSelect}
      onPointerEnter={(event) => { if (event.pointerType === 'mouse') setActive(true); }} onPointerLeave={() => setActive(false)}
      onFocus={() => setActive(true)} onBlur={() => setActive(false)}
      className="group block w-full rounded-lg text-left focus-visible:outline-hidden focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2 focus-visible:ring-offset-background disabled:opacity-60">
      <span className={cn('relative block overflow-hidden rounded-lg ring-1 transition-shadow duration-150 motion-reduce:transition-none',
        selected ? 'ring-2 ring-foreground' : 'ring-border group-hover:ring-foreground/40')}>
        <StylePicture style={style} active={active} autoPlay={autoPlay} closeUp />
        {style.locked && (
          <span className="absolute left-1.5 top-1.5 flex items-center gap-1 rounded bg-black/75 px-1.5 py-0.5 text-[11px] font-medium text-white">
            <Lock className="h-3 w-3" aria-hidden /> Starter
          </span>
        )}
        {selected && (
          <span className="absolute right-1.5 top-1.5 flex h-5 w-5 items-center justify-center rounded-full bg-foreground text-background">
            <Check className="h-3 w-3" aria-hidden />
          </span>
        )}
      </span>
      <span className="mt-2 block truncate text-sm font-medium">{label}</span>
      {about && <span className="mt-0.5 line-clamp-2 text-xs text-muted-foreground">{about}</span>}
    </button>
  );
}

/** The style being looked at: a large example, who it is for, and everything it does to a clip. */
export function StyleDetail({ style, children, pictureClassName }: { style: EditingStyle; children: React.ReactNode; pictureClassName?: string }) {
  const { bestFor, does } = styleStory(style.description);
  return (
    <section aria-live="polite" aria-label={style.name} className="grid grid-cols-[8.5rem_minmax(0,1fr)] gap-4 md:flex md:flex-col">
      <StylePicture key={style.id} style={style} active autoPlay className={cn('w-full self-start rounded-lg', pictureClassName)} />
      {/* Beside the picture on a phone; on wide screens the button comes before the facts, so it stays in view. */}
      <div className="min-w-0 md:contents">
        <div>
          <h3 className="font-display text-base font-semibold">{style.name}</h3>
          {bestFor && <p className="text-sm text-muted-foreground">{bestFor}</p>}
          {does && <p className="mt-1.5 text-sm">{does}</p>}
        </div>
        <dl className="mt-3 space-y-1.5 text-xs md:order-last md:mt-0">
          {styleFacts(style.spec).map((fact) => (
            <div key={fact.label} className="grid grid-cols-[4.5rem_minmax(0,1fr)] gap-2">
              <dt className="text-muted-foreground">{fact.label}</dt><dd>{fact.value}</dd>
            </div>
          ))}
        </dl>
      </div>
      <div className="col-span-2">{children}</div>
    </section>
  );
}

/**
 * Every style with its example, by kind, and the one being looked at large beside them with all it does. `children` draws
 * the button under it. Opens on `value`; `labelFor` can add a word to a name, such as "Current: ".
 * The large example is kept small enough for the button under it to stay in view. `compact` fits a page section.
 */
export function StyleBrowser({ list, value, labelFor, compact = false, children }: {
  list: EditingStyleList; value: string; labelFor?: (style: EditingStyle) => string; compact?: boolean; children: (shown: EditingStyle) => React.ReactNode;
}) {
  const groups = styleTabs(list);
  const [picked, setPicked] = useState('');
  const [looking, setLooking] = useState('');
  const detail = useRef<HTMLDivElement>(null);
  const own = groups.find((group) => group.styles.some((style) => style.id === value))?.label;
  const current = groups.find((group) => group.label === (picked || own)) ?? groups.find((group) => group.styles.length > 1) ?? groups[0];
  const shown = current?.styles.find((style) => style.id === looking) ?? current?.styles.find((style) => style.id === value) ?? current?.styles[0];
  if (!current || !shown) return null;

  function look(id: string) {
    setLooking(id);
    // On a narrow screen the large example sits above the grid: bring it back into view.
    if (window.matchMedia('(max-width: 767px)').matches) {
      detail.current?.scrollIntoView({ behavior: window.matchMedia('(prefers-reduced-motion: reduce)').matches ? 'auto' : 'smooth', block: 'start' });
    }
  }

  return (
    <>
      <ToggleGroup type="single" value={current.label} onValueChange={(label) => { if (label) setPicked(label); }}
        aria-label="Kind of style" className="-mx-1 flex-nowrap justify-start overflow-x-auto p-1 md:flex-wrap [&>*]:shrink-0">
        {groups.map((group) => <ToggleGroupItem key={group.label} value={group.label}>{group.label}</ToggleGroupItem>)}
      </ToggleGroup>
      <div className="mt-5 grid gap-6 md:grid-cols-[minmax(0,1fr)_17rem] md:items-start">
        <div ref={detail} className="scroll-mt-20 md:sticky md:top-5 md:order-2">
          <StyleDetail style={shown} pictureClassName="md:w-44">{children(shown)}</StyleDetail>
        </div>
        <ul className={cn('grid grid-cols-2 content-start gap-x-4 gap-y-5 sm:grid-cols-3', compact && 'xl:grid-cols-2')}>
          {current.styles.map((style) => (
            <li key={style.id}><StyleTile style={style} label={labelFor?.(style)} selected={style.id === shown.id} onSelect={() => look(style.id)} autoPlay /></li>
          ))}
        </ul>
      </div>
    </>
  );
}

/** The styles in a dialog, where a button picks the one being looked at. */
function StyleDialog({ list, value, onChange, open, onClose }: StyleChoice & { list: EditingStyleList; open: boolean; onClose: () => void }) {
  const pick = (id: string, style?: EditingStyle) => { onChange(id, style); onClose(); };
  return (
    <Dialog open={open} onClose={onClose} title="Pick a style" className="max-w-5xl"
      description="Examples use stock footage and sample words, edited by the same engine as your clips."
      footer={<>
        {value && <Button size="sm" variant="ghost" onClick={() => pick('')}>Use my default</Button>}
        {list.ownStyles !== false && <Button size="sm" variant="ghost" asChild><Link href="/styles">Make your own</Link></Button>}
        <Button size="sm" variant="outline" onClick={onClose}>Close</Button>
      </>}>
      {open && (
        <StyleBrowser list={list} value={value}>
          {(shown) => (shown.locked ? <StyleOffer name={shown.name} /> : (
            <Button size="sm" className="w-full" onClick={() => pick(shown.id, shown)}>
              {shown.id === value ? 'Keep this style' : 'Use this style'}
            </Button>
          ))}
        </StyleBrowser>
      )}
    </Dialog>
  );
}

const Failed = ({ retry }: { retry: () => void }) => (
  <p className="text-xs text-muted-foreground">Styles could not be loaded. <button type="button" className="underline underline-offset-2" onClick={retry}>Try again</button></p>
);

/** The style of the next clips as a row of playing examples, with every other style one press away. */
export function StylePicker({ value, onChange, disabled }: StyleChoice) {
  const { list, all, failed, retry } = useStyles();
  const [open, setOpen] = useState(false);
  if (failed) return <Failed retry={retry} />;
  const chosen = all.find((style) => style.id === value);
  const saved = all.find((style) => style.id === list?.defaultStyleId);
  const onPlan = list?.builtIn.filter((style) => !style.locked) ?? [];
  // A plan with a few styles shows exactly those.
  const first = list && onPlan.length < list.builtIn.length ? onPlan : FIRST_STYLES.flatMap((id) => all.find((style) => style.id === id) ?? []);
  // A style picked in the dialog takes the first place, so the choice is always in view.
  const row = [...new Set([...(saved ? [saved] : []), ...(chosen ? [chosen] : []), ...first])].slice(0, 4);
  if (chosen && !first.includes(chosen) && chosen !== saved) row.sort((a, b) => Number(b === chosen) - Number(a === chosen));
  return (
    <div>
      <div className="flex min-h-10 items-center justify-between gap-3">
        <h3 className="text-sm font-medium">Style</h3>
        <Button type="button" size="sm" variant="ghost" disabled={!list || disabled} onClick={() => setOpen(true)}>
          <LayoutGrid className="mr-1.5 h-3.5 w-3.5" aria-hidden />{list ? `All ${all.length} styles` : 'All styles'}
        </Button>
      </div>
      <ul className="-mx-1 mt-1 grid auto-cols-[10.5rem] grid-flow-col gap-4 overflow-x-auto p-1 sm:auto-cols-auto sm:grid-flow-row sm:grid-cols-4">
        {!list ? Array.from({ length: 4 }, (_, i) => <li key={i}><Skeleton className="aspect-[9/16] w-full rounded-lg" /><Skeleton className="mt-1.5 h-4 w-2/3" /></li>)
          : row.map((style) => {
            const isSaved = style === saved;
            const selected = value ? style.id === value : isSaved;
            return (
              <li key={style.id}>
                <StyleTile style={style} label={isSaved ? `${style.name} (default)` : style.name} selected={selected} disabled={disabled} autoPlay
                  onSelect={() => (selected || isSaved ? onChange('') : onChange(style.id, style))} />
              </li>
            );
          })}
      </ul>
      {list && <StyleDialog list={list} value={value} onChange={onChange} open={open} onClose={() => setOpen(false)} />}
    </div>
  );
}

/** The style of the next clips as one centred line under the paste box: its name, and every example one press away. */
export function StyleLine({ value, onChange, disabled, className }: StyleChoice & { className?: string }) {
  const { list, all, failed } = useStyles();
  const [open, setOpen] = useState(false);
  // The setup page after pasting offers the same choice, so a failed list is left out here.
  if (failed) return null;
  const shown = all.find((style) => style.id === (value || list?.defaultStyleId));
  return (
    <div className={cn('flex min-h-10 items-center justify-center gap-2 text-sm', className)}>
      {!list ? <Skeleton className="h-4 w-48" /> : <>
        {shown && <StylePicture style={shown} className="w-6 shrink-0 rounded" />}
        <span className="min-w-0 truncate"><span className="text-muted-foreground">Style </span>{shown?.name ?? 'Plain captions'}</span>
        <Button type="button" size="sm" variant="ghost" className="pointer-coarse:min-h-11" disabled={disabled} onClick={() => setOpen(true)}>Change</Button>
        <StyleDialog list={list} value={value} onChange={onChange} open={open} onClose={() => setOpen(false)} />
      </>}
    </div>
  );
}

/** The same choice as one line, for places where the style is a detail: the picture, the name and a Change button. */
export function StyleField({ value, onChange, disabled, label = 'Style', emptyLabel = 'Your default', large = false }: StyleChoice & {
  label?: string; emptyLabel?: string; large?: boolean;
}) {
  const { list, all, failed, retry } = useStyles();
  const [open, setOpen] = useState(false);
  if (failed) return <Failed retry={retry} />;
  const shown = all.find((style) => style.id === (value || list?.defaultStyleId));
  return (
    <div className="flex items-center gap-4">
      {!list ? <Skeleton className={cn('aspect-[9/16] shrink-0 rounded-md', large ? 'w-36' : 'w-12')} />
        : shown && <StylePicture style={shown} autoPlay className={cn('shrink-0 rounded-md', large ? 'w-36' : 'w-12')} />}
      <div className="min-w-0">
        <p className="text-xs text-muted-foreground">{label}</p>
        <p className="truncate text-sm font-medium">{value ? shown?.name ?? (list ? 'Style unavailable' : 'Loading') : emptyLabel}</p>
        {large && value && shown?.description && <p className="mt-1 text-xs text-muted-foreground">{shown.description}</p>}
        <Button type="button" size="sm" variant="outline" className="mt-2" disabled={!list || disabled} onClick={() => setOpen(true)}>Change style</Button>
      </div>
      {list && <StyleDialog list={list} value={value} onChange={onChange} open={open} onClose={() => setOpen(false)} />}
    </div>
  );
}
