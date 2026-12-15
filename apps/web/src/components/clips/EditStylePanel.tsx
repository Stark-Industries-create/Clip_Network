'use client';

import React, { useCallback, useEffect, useMemo, useState } from 'react';
import Link from 'next/link';
import { Check, Loader2 } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Panel } from '@/components/ui/section';
import { useAuth } from '@/components/providers/AuthProvider';
import { usePrefersReducedMotion } from '@/components/home/HeroClip';
import { CaptionPreview } from '@/components/styles/CaptionPreview';
import { colorFilter } from '@/components/styles/studio-data';
import { apiRequest } from '@/lib/saas-types';
import { VIRAL_PACE_STYLE_ID, type EditingStyle, type EditingStyleList } from '@/lib/editing-style';
import { cn } from '@/lib/utils';
import { editHighlights, featuredStyles, previewZoom, styleVersionRequest } from './edit-style-choice';

/** Width of the preview frame in pixels; the caption sizes are laid out for a 1080-pixel-wide frame. */
const PREVIEW_WIDTH = 150;
const TICK_MS = 340;

/**
 * Pick how the clip is edited (pacing, framing, captions, sound) from a short list, watch a preview of the
 * look over the recording's picture, and make a new version in it with one button.
 */
export function EditStylePanel({ clip, backdropUrl, busyElsewhere, onQueued }: {
  clip: { id: string; currentVersion?: number; editingStyleId?: string | null };
  /** A still of the recording (cropped to fill the frame); a dark frame without one. */
  backdropUrl: string | null;
  /** True while another version is being made. */
  busyElsewhere: boolean;
  onQueued: () => Promise<void> | void;
}) {
  const { token, notify } = useAuth();
  const reduced = usePrefersReducedMotion();
  const [styles, setStyles] = useState<EditingStyle[] | null>(null);
  const [loadFailed, setLoadFailed] = useState(false);
  const [selected, setSelected] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [queued, setQueued] = useState<string | null>(null);
  const [tick, setTick] = useState(0);
  const current = clip.editingStyleId ?? null;

  const load = useCallback(async () => {
    if (!token) return;
    setLoadFailed(false);
    const res = await apiRequest<EditingStyleList>('/api/v1/editing-styles', { token });
    if (res.ok && res.json.data) setStyles([...res.json.data.builtIn, ...res.json.data.custom]);
    else setLoadFailed(true);
  }, [token]);
  useEffect(() => { void load(); }, [load]);

  const choices = useMemo(() => (styles ? featuredStyles(styles, current) : []), [styles, current]);
  // The short-form edit is suggested unless the clip already has a style; then that one is shown first.
  useEffect(() => {
    if (selected || !choices.length) return;
    setSelected(choices.some((s) => s.id === VIRAL_PACE_STYLE_ID) && current !== VIRAL_PACE_STYLE_ID ? VIRAL_PACE_STYLE_ID : choices[0]!.id);
  }, [choices, selected, current]);
  useEffect(() => {
    if (reduced) return;
    const timer = window.setInterval(() => setTick((t) => t + 1), TICK_MS);
    return () => window.clearInterval(timer);
  }, [reduced]);

  const style = choices.find((s) => s.id === selected) ?? null;
  const zoom = style && !reduced ? previewZoom(style.spec, tick) : 1;
  const isCurrent = style?.id === current;

  async function make() {
    if (!token || !style) return;
    setBusy(true);
    setError('');
    const res = await apiRequest(`/api/v1/clips/${clip.id}/versions`, {
      method: 'POST', token, body: styleVersionRequest(clip.currentVersion ?? 1, style.id),
    });
    setBusy(false);
    if (!res.ok) {
      setError(typeof res.json.error === 'string' ? res.json.error : 'Could not start the new version. Try again in a moment.');
      return;
    }
    setQueued(style.name);
    notify(`Making a ${style.name} version. It plays here when it is ready.`, 'success');
    await onQueued();
  }

  return (
    <Panel id="edit-style" title="Edit style" description="How the clip is cut, framed, captioned and scored." bodyClassName="p-4">
      {loadFailed ? (
        <div role="alert" className="flex items-center gap-3 text-sm">
          <span>Could not load the styles.</span>
          <Button size="sm" variant="outline" onClick={() => void load()}>Retry</Button>
        </div>
      ) : !styles ? (
        <div className="flex items-center gap-2 text-sm text-muted-foreground" role="status">
          <Loader2 className="h-4 w-4 animate-spin" aria-hidden /> Loading styles
        </div>
      ) : (
        <div className="space-y-4">
          <div role="radiogroup" aria-label="Edit style" className="space-y-1.5">
            {choices.map((choice) => {
              const on = choice.id === selected;
              return (
                <button key={choice.id} type="button" role="radio" aria-checked={on} onClick={() => setSelected(choice.id)}
                  className={cn(
                    'flex min-h-11 w-full items-start gap-3 rounded-md border px-3 py-2 text-left transition-colors',
                    'focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring',
                    on ? 'border-foreground/60 bg-muted' : 'border-border hover:bg-muted/50',
                  )}>
                  <span aria-hidden className={cn('mt-1 flex h-3.5 w-3.5 shrink-0 items-center justify-center rounded-full border',
                    on ? 'border-foreground' : 'border-muted-foreground/60')}>
                    {on && <span className="h-1.5 w-1.5 rounded-full bg-foreground" />}
                  </span>
                  <span className="min-w-0 flex-1">
                    <span className="flex flex-wrap items-center gap-2">
                      <span className="font-display text-sm font-semibold">{choice.name}</span>
                      {choice.id === VIRAL_PACE_STYLE_ID && (
                        <span className="rounded-[6px] border border-foreground/40 px-1.5 font-mono text-[11px] leading-5">Suggested</span>
                      )}
                      {choice.id === current && <span className="font-mono text-[11px] leading-5 text-muted-foreground">Current</span>}
                    </span>
                  </span>
                </button>
              );
            })}
            <Link href={`/clips/${clip.id}/edit`} className="inline-block px-1 pt-1 text-xs text-muted-foreground underline-offset-4 hover:underline">
              All styles and fine-tuning in the editor
            </Link>
          </div>

          {style && (
            <figure className="flex items-start gap-3">
              <div className="relative shrink-0 overflow-hidden rounded-md bg-neutral-900" style={{ width: PREVIEW_WIDTH, aspectRatio: '9 / 16' }}
                aria-label={`Preview of the ${style.name} style`} role="img">
                {backdropUrl && (
                  // eslint-disable-next-line @next/next/no-img-element -- a remote platform still, shown as is
                  <img src={backdropUrl} alt="" className="absolute inset-0 h-full w-full object-cover"
                    style={{ transform: `scale(${zoom})`, transformOrigin: '50% 30%', filter: colorFilter(style.spec.color) || undefined }} />
                )}
                <div className={cn('absolute inset-x-1',
                  style.spec.captions.position === 'TOP' ? 'top-[12%]' : style.spec.captions.position === 'MIDDLE' ? 'top-1/2 -translate-y-1/2' : 'bottom-[15%]')}>
                  <CaptionPreview key={style.id} captions={style.spec.captions} scale={PREVIEW_WIDTH / 1080} />
                </div>
              </div>
              <figcaption className="min-w-0 flex-1 space-y-2">
                {style.description && <p className="text-xs text-muted-foreground">{style.description}</p>}
                <ul className="flex flex-wrap gap-1">
                  {editHighlights(style.spec).map((item) => (
                    <li key={item} className="rounded-[6px] bg-muted px-1.5 font-mono text-[11px] leading-5 text-muted-foreground">{item}</li>
                  ))}
                </ul>
              </figcaption>
            </figure>
          )}

          <div className="space-y-2">
            {queued ? (
              <p role="status" className="flex items-center gap-2 text-sm">
                <Check className="h-4 w-4 shrink-0" aria-hidden />
                Making the {queued} version. It replaces the video above when it is ready.
              </p>
            ) : (
              // Solid but not lime: on the clip page the lime stays on approving and posting.
              <Button className="h-11 w-full bg-foreground text-background hover:bg-foreground/90" disabled={!style || isCurrent || busy || busyElsewhere} onClick={() => void make()}>
                {busy ? <Loader2 className="h-4 w-4 animate-spin" aria-hidden /> : null}
                {isCurrent ? 'This is the current style' : `Make a ${style?.name ?? ''} version`}
              </Button>
            )}
            {busyElsewhere && !queued && <p className="text-xs text-muted-foreground">A new version is being made. You can pick again when it is ready.</p>}
            {error && <p role="alert" className="text-sm text-destructive">{error}</p>}
          </div>
        </div>
      )}
    </Panel>
  );
}
