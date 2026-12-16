'use client';

import React, { useCallback, useEffect, useState } from 'react';
import { Check, Loader2, RotateCcw, Shuffle } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Skeleton, SkeletonRegion } from '@/components/ui/skeleton';
import { Panel } from '@/components/ui/section';
import { PlatformIcon } from '@/components/ui/profile-photo';
import { useAuth } from '@/components/providers/AuthProvider';
import { apiRequest } from '@/lib/saas-types';
import { grade, scoreTone } from '@/lib/clip-scores';
import { humanize } from '@/lib/humanize';
import { cn } from '@/lib/utils';
import { ALL_ACCOUNTS, previewCaption, sameChoice, startingScope, titlesDiffer, trendNote, type CaptionPost, type TrendSource } from './caption-choices';

export interface CaptionChoices {
  titles: { text: string; score: number; trend: TrendSource | null }[];
  hashtags: { tag: string; score: number; trend: TrendSource }[];
  ownTags: string[];
  defaults: { title: string; hashtags: string[] };
  trends: { status: 'READY' | 'STALE' | 'PENDING' | 'OFF'; source: string | null; week: string | null; searchedCount: number };
  editablePosts: number;
  /** The waiting posts, one per account, with what each caption uses now. */
  posts: CaptionPost[];
  /** What the waiting posts share; title null when they use different ones or none of the choices. */
  current: { title: string | null; hashtags: string[] } | null;
}

/** YouTube uses the first 100 characters of the caption as the video title. */
const YOUTUBE_TITLE = 100;

const SOURCE_NAMES: Record<string, string> = {
  GOOGLE_TRENDS: 'Google Trends', SERPAPI_TRENDS: 'Google Trends', YOUTUBE_SUGGEST: 'YouTube search suggestions',
};

/**
 * Ranked titles and hashtags for a clip from this week's trending searches, scored 0-100 like the moment. The
 * top-rated title and hashtags are picked to start with (what automatic captions use). A person can pick others for
 * every post that has not gone out or for one account, or give each account a different title and hashtags at once.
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
  // ALL_ACCOUNTS, or the post of the one account being changed.
  const [scope, setScope] = useState(ALL_ACCOUNTS);
  const [busy, setBusy] = useState(false);
  const [done, setDone] = useState<string | null>(null);
  const [error, setError] = useState('');

  /** Show what the chosen accounts use now; the top-rated choice when they share none of these (or nothing waits). */
  const show = useCallback((data: CaptionChoices, next: string) => {
    const now = next === ALL_ACCOUNTS ? data.current : data.posts.find((post) => post.id === next);
    setScope(next);
    setTitle(now?.title ?? data.defaults.title);
    setPicked(now?.title ? now.hashtags : data.defaults.hashtags);
  }, []);

  const load = useCallback(async (keepScope?: string) => {
    if (!token) return;
    setFailed(false);
    const res = await apiRequest<CaptionChoices>(`/api/v1/clips/${clipId}/caption-options`, { token });
    if (!res.ok || !res.json.data) {
      setFailed(true);
      return;
    }
    const data = { ...res.json.data, posts: res.json.data.posts ?? [] };
    setChoices(data);
    show(data, startingScope(data.posts, keepScope));
  }, [token, clipId, show]);

  useEffect(() => {
    void load();
  }, [load]);

  const post = choices?.posts.find((item) => item.id === scope);
  const targets = post ? [post] : choices?.posts ?? [];
  const choice = { title, hashtags: picked };
  const atTopPicks = sameChoice(choice, choices?.defaults);
  // Nothing to apply while every post it would go to already uses exactly this choice.
  const inUse = targets.length > 0 && targets.every((item) => sameChoice(choice, item));
  // One account's caption as it is now, until something else is picked.
  const preview = !choices ? '' : post && inUse ? post.captionText : previewCaption(title, post?.keptTags ?? choices.ownTags, picked);
  const alwaysOn = post?.keptTags ?? choices?.ownTags ?? [];
  const differ = titlesDiffer(choices?.posts ?? []);
  const several = (choices?.posts.length ?? 0) > 1;

  function toggle(tag: string) {
    setDone(null);
    // Kept in rank order, so the strongest tags come first in the caption.
    setPicked((current) => {
      const next = current.includes(tag) ? current.filter((t) => t !== tag) : [...current, tag];
      const order = choices?.hashtags.map((h) => h.tag) ?? [];
      return next.sort((a, b) => order.indexOf(a) - order.indexOf(b));
    });
  }

  async function apply(vary = false) {
    if (!token || !choices) return;
    setBusy(true);
    setError('');
    const res = await apiRequest<{ updated: number; tooLong: string[] }>(`/api/v1/clips/${clipId}/caption-options`, {
      method: 'POST', token,
      body: vary ? { vary } : { title, hashtags: picked, ...(post ? { postIds: [post.id] } : {}) },
    });
    if (!res.ok || !res.json.data) {
      setBusy(false);
      setError(typeof res.json.error === 'string' ? res.json.error : 'Could not update the captions. Try again.');
      return;
    }
    const { updated, tooLong } = res.json.data;
    const message = vary ? `Titles and hashtags spread over ${updated} posts.`
      : updated === 1 ? 'Caption updated on 1 post.' : `Captions updated on ${updated} posts.`;
    setDone(tooLong.length ? `${message} Too long for ${tooLong.length === 1 ? 'one account' : `${tooLong.length} accounts`}; those keep their caption.` : message);
    notify(message, 'success');
    // Read back what each post uses now. After spreading, open the first account to show it has its own.
    await load(vary ? undefined : scope);
    setBusy(false);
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

          {several && (
            <div className="space-y-2">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <span className="text-xs font-medium" id={`caption-scope-${clipId}`}>Change captions for</span>
                {canChange && (
                  <Button size="sm" variant="ghost" disabled={busy} onClick={() => void apply(true)}
                    title="Gives every waiting post another title and hashtag mix from the choices below">
                    <Shuffle className="h-3.5 w-3.5" aria-hidden />Different for each account
                  </Button>
                )}
              </div>
              <div role="radiogroup" aria-labelledby={`caption-scope-${clipId}`} className="flex flex-wrap gap-2">
                {[{ id: ALL_ACCOUNTS, accountHandle: 'All accounts', platform: '' }, ...choices.posts].map((item) => {
                  const on = item.id === scope;
                  return (
                    <label key={item.id}
                      className={cn('inline-flex h-9 max-w-full cursor-pointer items-center gap-2 rounded-md border px-3 text-xs transition-colors has-[:focus-visible]:ring-2 has-[:focus-visible]:ring-ring',
                        on ? 'border-foreground bg-foreground text-background' : 'border-border bg-card hover:bg-secondary')}>
                      <input type="radio" className="sr-only" name={`scope-${clipId}`} checked={on} disabled={busy}
                        aria-label={item.platform ? `${item.accountHandle} on ${humanize(item.platform)}` : item.accountHandle}
                        onChange={() => { show(choices, item.id); setDone(null); setError(''); }} />
                      {item.platform && <PlatformIcon platform={item.platform} className="h-3.5 w-3.5 shrink-0" />}
                      <span className="truncate font-medium">{item.accountHandle}</span>
                    </label>
                  );
                })}
              </div>
              {scope === ALL_ACCOUNTS && differ && (
                <p className="text-xs text-muted-foreground">Accounts use different titles now. A choice here replaces all of them.</p>
              )}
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
                const usedBy = several ? choices.posts.filter((item) => item.title === option.text) : [];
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
                      {usedBy.length > 0 && (
                        <span className="block truncate text-[11px] text-muted-foreground">
                          Used by {usedBy.length === choices.posts.length ? 'all accounts' : usedBy.map((item) => item.accountHandle).join(', ')}
                        </span>
                      )}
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
            {alwaysOn.length > 0 && (
              <p className="font-mono text-[11px] text-muted-foreground">Always on: {alwaysOn.join(' ')}</p>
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
                    {post && several ? `${post.accountHandle} uses` : choices.editablePosts === 1 ? 'The post uses' : `All ${choices.editablePosts} posts use`} {atTopPicks ? 'the top picks' : 'this choice'}.
                  </p>
                )) : (
                  <Button className="w-full sm:w-auto" disabled={busy || !title} onClick={() => void apply()}>
                    {busy ? <Loader2 className="h-4 w-4 animate-spin" aria-hidden /> : null}
                    {busy ? 'Updating…' : post && several ? `Use on ${post.accountHandle}` : `Use on ${choices.editablePosts === 1 ? '1 post' : `${choices.editablePosts} posts`}`}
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
