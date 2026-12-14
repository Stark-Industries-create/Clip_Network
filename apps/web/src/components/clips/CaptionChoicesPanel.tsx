'use client';

import React, { useCallback, useEffect, useMemo, useState } from 'react';
import { Check, Loader2, RotateCcw } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Skeleton, SkeletonRegion } from '@/components/ui/skeleton';
import { Panel } from '@/components/ui/section';
import { useAuth } from '@/components/providers/AuthProvider';
import { apiRequest } from '@/lib/saas-types';
import { grade, scoreTone } from '@/lib/clip-scores';
import { cn } from '@/lib/utils';
import { previewCaption, trendNote, type TrendSource } from './caption-choices';

export interface CaptionChoices {
  titles: { text: string; score: number; trend: TrendSource | null }[];
  hashtags: { tag: string; score: number; trend: TrendSource }[];
  ownTags: string[];
  defaults: { title: string; hashtags: string[] };
  trends: { status: 'READY' | 'STALE' | 'PENDING' | 'OFF'; source: string | null; week: string | null; searchedCount: number };
  editablePosts: number;
  /** The title and hashtags the waiting posts use now; title null when it is none of the choices. */
  current: { title: string | null; hashtags: string[] } | null;
}

/** YouTube uses the first 100 characters of the caption as the video title. */
const YOUTUBE_TITLE = 100;

const SOURCE_NAMES: Record<string, string> = {
  GOOGLE_TRENDS: 'Google Trends', SERPAPI_TRENDS: 'Google Trends', YOUTUBE_SUGGEST: 'YouTube search suggestions',
};

/**
 * Ranked titles and hashtags for a clip from this week's trending searches, scored 0-100 like the moment. The
 * top-rated title and hashtags are picked to start with (what automatic captions use); a person can pick others
 * and put them on every post that has not gone out.
 */
export function CaptionChoicesPanel({ clipId, canChange, onApplied }: {
  clipId: string;
  canChange: boolean;
  onApplied: () => Promise<void> | void;
}) {
  const { token, notify } = useAuth();
  const [choices, setChoices] = useState<CaptionChoices | null>(null);
  const [failed, setFailed] = useState(false);
  const [title, setTitle] = useState('');
  const [picked, setPicked] = useState<string[]>([]);
  const [busy, setBusy] = useState(false);
  const [done, setDone] = useState<string | null>(null);
  const [error, setError] = useState('');

  const load = useCallback(async () => {
    if (!token) return;
    setFailed(false);
    const res = await apiRequest<CaptionChoices>(`/api/v1/clips/${clipId}/caption-options`, { token });
    if (!res.ok || !res.json.data) {
      setFailed(true);
      return;
    }
    const data = res.json.data;
    setChoices(data);
    // Start from what the posts use; the top-rated choice when they use none of these (or nothing waits yet).
    setTitle(data.current?.title ?? data.defaults.title);
    setPicked(data.current?.title ? data.current.hashtags : data.defaults.hashtags);
  }, [token, clipId]);

  useEffect(() => {
    void load();
  }, [load]);

  const same = (a: string, list: string[], b: { title: string | null; hashtags: string[] } | null | undefined) =>
    Boolean(b) && a === b!.title && list.join(' ') === b!.hashtags.join(' ');
  const atTopPicks = same(title, picked, choices?.defaults);
  // Nothing to apply while the posts already use exactly this choice.
  const inUse = same(title, picked, choices?.current);
  const preview = useMemo(() => (choices ? previewCaption(title, choices.ownTags, picked) : ''), [choices, title, picked]);

  function toggle(tag: string) {
    setDone(null);
    // Kept in rank order, so the strongest tags come first in the caption.
    setPicked((current) => {
      const next = current.includes(tag) ? current.filter((t) => t !== tag) : [...current, tag];
      const order = choices?.hashtags.map((h) => h.tag) ?? [];
      return next.sort((a, b) => order.indexOf(a) - order.indexOf(b));
    });
  }

  async function apply() {
    if (!token || !choices) return;
    setBusy(true);
    setError('');
    const res = await apiRequest<{ updated: number; tooLong: string[] }>(`/api/v1/clips/${clipId}/caption-options`, {
      method: 'POST', token, body: { title, hashtags: picked },
    });
    setBusy(false);
    if (!res.ok || !res.json.data) {
      setError(typeof res.json.error === 'string' ? res.json.error : 'Could not update the captions. Try again.');
      return;
    }
    const { updated, tooLong } = res.json.data;
    const message = updated === 1 ? 'Caption updated on 1 post.' : `Captions updated on ${updated} posts.`;
    setDone(tooLong.length ? `${message} Too long for ${tooLong.length === 1 ? 'one account' : `${tooLong.length} accounts`}; those keep their caption.` : message);
    notify(message, 'success');
    setChoices({ ...choices, current: { title, hashtags: picked } });
    await onApplied();
  }

  // A score only means something when there are trend choices to rank.
  const top = choices?.titles[0]?.trend ? choices.titles[0] : undefined;
  const ranked = (choices?.titles.length ?? 0) > 1;
  const sourceName = choices?.trends.source ? SOURCE_NAMES[choices.trends.source] ?? 'search trends' : null;

  return (
    <Panel
      id="title-and-hashtags"
      title="Title and hashtags"
      description={choices ? (
        choices.trends.status === 'PENDING' ? 'Looking up this week’s searches for this creator.'
          : choices.trends.status === 'OFF' ? 'Trending searches are switched off.'
            : `Ranked by ${choices.trends.status === 'STALE' ? 'last week’s' : 'this week’s'} ${sourceName ?? 'searches'}`
      ) : 'Ranked by this week’s searches'}
      action={top ? (
        <span className={cn('font-display text-3xl font-bold tabular-nums', scoreTone(top.score))} title="How well the top title fits what people search (0-100)">{top.score}</span>
      ) : undefined}
      bodyClassName="space-y-5 text-sm"
    >
      {!choices && !failed && (
        <SkeletonRegion label="Loading title choices">
          <div className="space-y-2">
            {[0, 1, 2].map((i) => <Skeleton key={i} className="h-12 w-full" />)}
          </div>
        </SkeletonRegion>
      )}

      {failed && (
        <div className="flex flex-wrap items-center justify-between gap-3">
          <p className="text-muted-foreground">Could not load title choices.</p>
          <Button size="sm" variant="outline" onClick={() => void load()}>Try again</Button>
        </div>
      )}

      {choices && (
        <>
          {choices.trends.status === 'PENDING' && (
            <div className="flex flex-wrap items-center justify-between gap-3 rounded-md bg-secondary/50 px-3 py-2 text-xs">
              <span>Searches are on their way. The clip’s own title is shown meanwhile.</span>
              <Button size="sm" variant="ghost" onClick={() => void load()}>Refresh</Button>
            </div>
          )}

          <fieldset className="space-y-2">
            <legend className="mb-2 flex w-full items-baseline justify-between text-xs font-medium">
              <span>Title</span>
              <span className="font-mono text-[11px] text-muted-foreground">{choices.titles.length} {choices.titles.length === 1 ? 'choice' : 'choices'}</span>
            </legend>
            <div role="radiogroup" aria-label="Title" className="space-y-2">
              {choices.titles.map((option, index) => {
                const selected = option.text === title;
                return (
                  <label key={option.text}
                    className={cn('flex min-h-12 cursor-pointer items-start gap-3 rounded-md border px-3 py-2.5 transition-colors',
                      selected ? 'border-foreground bg-secondary' : 'border-border hover:bg-secondary/50',
                      !canChange && 'cursor-default')}>
                    <input type="radio" name={`title-${clipId}`} aria-label={option.text} className="mt-1 h-4 w-4" checked={selected} disabled={!canChange || busy}
                      onChange={() => { setTitle(option.text); setDone(null); }} />
                    <span className="min-w-0 flex-1 space-y-0.5">
                      <span className="block break-words leading-snug">{option.text}</span>
                      <span className="block font-mono text-[11px] text-muted-foreground">
                        {index === 0 && ranked && <span className="mr-2 font-semibold text-success">Top pick</span>}
                        {trendNote(option.trend)}
                        {option.text.length > YOUTUBE_TITLE && <span className="ml-2 text-warning">Cut at {YOUTUBE_TITLE} on YouTube</span>}
                      </span>
                    </span>
                    <span className="shrink-0 text-right">
                      <span className={cn('block font-mono text-sm font-semibold tabular-nums', scoreTone(option.score))}>{option.score}</span>
                      <span className="block font-mono text-[11px] text-muted-foreground">{grade(option.score)}</span>
                    </span>
                  </label>
                );
              })}
            </div>
          </fieldset>

          <fieldset className="space-y-2">
            <legend className="mb-2 flex w-full items-baseline justify-between text-xs font-medium">
              <span>Hashtags</span>
              {choices.hashtags.length > 0 && (
                <span className="font-mono text-[11px] text-muted-foreground">{picked.length} of {choices.hashtags.length} picked</span>
              )}
            </legend>
            {choices.hashtags.length === 0 ? (
              <p className="text-xs text-muted-foreground">
                {choices.trends.status === 'PENDING' ? 'Trend hashtags appear once the searches are in.' : 'No trending search fits this clip this week.'}
              </p>
            ) : (
              <ul className="flex flex-wrap gap-2">
                {choices.hashtags.map((option) => {
                  const on = picked.includes(option.tag);
                  return (
                    <li key={option.tag}>
                      <button type="button" aria-pressed={on} disabled={!canChange || busy} onClick={() => toggle(option.tag)}
                        title={trendNote(option.trend)}
                        className={cn('inline-flex h-9 items-center gap-2 rounded-md border px-3 text-xs transition-colors focus-visible:outline-hidden focus-visible:ring-2 focus-visible:ring-ring disabled:cursor-default',
                          on ? 'border-foreground bg-foreground text-background' : 'border-border bg-card hover:bg-secondary')}>
                        {on && <Check className="h-3.5 w-3.5" aria-hidden />}
                        <span className="font-medium">{option.tag}</span>
                        <span className={cn('font-mono tabular-nums', on ? 'text-background/70' : scoreTone(option.score))}>{option.score}</span>
                      </button>
                    </li>
                  );
                })}
              </ul>
            )}
            {choices.ownTags.length > 0 && (
              <p className="font-mono text-[11px] text-muted-foreground">Always on: {choices.ownTags.join(' ')}</p>
            )}
          </fieldset>

          <div className="space-y-1.5">
            <div className="flex items-baseline justify-between text-xs font-medium">
              <span>Caption preview</span>
              <span className="font-mono text-[11px] text-muted-foreground">{preview.length} characters</span>
            </div>
            <p className="whitespace-pre-wrap break-words rounded-md border border-border bg-background px-3 py-2 font-mono text-xs leading-relaxed">{preview}</p>
          </div>

          {error && <p role="alert" className="text-xs text-destructive">{error}</p>}
          {done && (
            <p role="status" className="flex items-start gap-2 text-xs text-success">
              <Check className="mt-0.5 h-3.5 w-3.5 shrink-0" aria-hidden />{done}
            </p>
          )}

          {canChange ? (
            choices.editablePosts > 0 ? (
              <div className="flex flex-wrap items-center gap-2 border-t border-border pt-4">
                {inUse ? (done ? null : (
                  <p className="flex items-center gap-2 text-xs text-muted-foreground">
                    <Check className="h-3.5 w-3.5 text-success" aria-hidden />
                    {choices.editablePosts === 1 ? 'The post uses' : `All ${choices.editablePosts} posts use`} {atTopPicks ? 'the top picks' : 'this choice'}.
                  </p>
                )) : (
                  <Button className="w-full sm:w-auto" disabled={busy || !title} onClick={() => void apply()}>
                    {busy ? <Loader2 className="h-4 w-4 animate-spin" aria-hidden /> : null}
                    {busy ? 'Updating…' : `Use on ${choices.editablePosts === 1 ? '1 post' : `${choices.editablePosts} posts`}`}
                  </Button>
                )}
                {!atTopPicks && (
                  <Button variant="ghost" size="sm" disabled={busy} onClick={() => { setTitle(choices.defaults.title); setPicked(choices.defaults.hashtags); setDone(null); }}>
                    <RotateCcw className="h-3.5 w-3.5" aria-hidden />Back to top picks
                  </Button>
                )}
              </div>
            ) : (
              <p className="border-t border-border pt-4 text-xs text-muted-foreground">
                No post is waiting to go out. Add accounts under Where it posts and its caption uses the top picks.
              </p>
            )
          ) : (
            <p className="border-t border-border pt-4 text-xs text-muted-foreground">You can see the choices. Changing captions needs scheduling access.</p>
          )}
        </>
      )}
    </Panel>
  );
}
