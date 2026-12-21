'use client';

import React, { useEffect, useRef, useState } from 'react';
import Link from 'next/link';
import { Link2, Loader2 } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { useAuth } from '@/components/providers/AuthProvider';
import { PlatformIcon } from '@/components/ui/profile-photo';
import { humanize } from '@/lib/humanize';
import { apiRequest } from '@/lib/saas-types';
import { parseChannelLink } from '@/lib/channel-link';
import type { RunStyle } from '@/lib/run-style';
import { Input } from '@/components/ui/input';
import { Select } from '@/components/ui/select';
import { upgradeHref } from '@/lib/upgrade';
import { clipsForRun, SPOKEN_LANGUAGE_CHOICES } from '@clip-network/shared';
import { importFromLink, isFileLink } from '@/lib/upload-recording';
import { Slider } from '@/components/ui/slider';
import { length } from './replay-length';

type Segment = { startSec: number; endSec: number };

/** What the API says about a pasted replay (`POST /api/v1/replays/preview`). */
interface ReplayPreview {
  platform: 'TWITCH' | 'YOUTUBE' | 'KICK';
  title: string;
  durationSec: number;
  thumbnailUrl: string | null;
  channel: { handle: string; displayName: string; channelUrl: string };
  maxSegmentSec: number;
  suggestedSegment: Segment | null;
  verdict: 'OK' | 'UNKNOWN_LENGTH' | 'TOO_LONG' | 'NOT_ENOUGH_HOURS' | 'NO_CLIPS_LEFT';
  message: string;
  clipsLeft: number;
  /** Clips one run of a recording makes at most on this plan; null when only its length limits it. */
  clipsPerRun?: number | null;
}

/** Shortest part that can be clipped (MIN_SEGMENT_SEC on the server). */
const MIN_PART_SEC = 60;
/** Parts move in quarter minutes: fine enough to skip an intro, coarse enough to drag. */
const PART_STEP_SEC = 15;

/** 1:05:00, 12:30. */
export function clock(sec: number) {
  const s = Math.max(0, Math.round(sec));
  const h = Math.floor(s / 3600);
  const m = Math.floor((s % 3600) / 60);
  const r = s % 60;
  return h ? `${h}:${String(m).padStart(2, '0')}:${String(r).padStart(2, '0')}` : `${m}:${String(r).padStart(2, '0')}`;
}


/** True when the text looks like a single replay link rather than a channel. */
export function looksLikeReplay(raw: string) {
  return /twitch\.tv\/(?:[\w-]+\/)?videos\/\d+|youtu\.be\/[\w-]{11}|youtube\.com\/(?:watch\?.*v=|live\/)[\w-]{11}|kick\.com\/[\w-]+\/videos\/[0-9a-f-]{36}/i.test(raw);
}

/**
 * Paste one replay and clip it. The platform and channel come from the link; a replay longer than the
 * plan allows asks which part to clip (the first allowed stretch is chosen to start with). "Also clip this
 * channel's future streams" watches the channel too (the same switch as "Auto-clip my next stream").
 */
export function ReplayStart({ initialUrl = '', style, onSubmitted, onImported, onChannel, submitLabel = 'Clip this replay' }: {
  /** The look picked where the link was pasted; without one the channel's own is used. */
  style?: RunStyle | null;
  /** A link the person already gave somewhere else: it is checked at once, without pressing Continue again. */
  initialUrl?: string;
  /** Given: a pasted channel link is handed over here instead of being refused as "not a replay". */
  onChannel?: (link: string) => void;
  /** Given: a Google Drive, Dropbox or video file link is imported as an upload, and this gets the recording's id. */
  onImported?: (videoId: string) => void;
  onSubmitted: (result: { videoId: string; creatorId: string; platform: 'TWITCH' | 'YOUTUBE' | 'KICK' }) => void | Promise<void>;
  submitLabel?: string;
}) {
  const { token, workspace, notify } = useAuth();
  const [link, setLink] = useState(initialUrl);
  const [watch, setWatch] = useState(false);
  // A plan limit refused the clip: the error gets an upgrade link.
  const [overLimit, setOverLimit] = useState(false);
  const upgrade = upgradeHref(workspace?.planTier);
  const [preview, setPreview] = useState<ReplayPreview | null>(null);
  const [segment, setSegment] = useState<Segment | null>(null);
  const [error, setError] = useState('');
  const [busy, setBusy] = useState<'checking' | 'clipping' | null>(null);
  // The person chose to clip only part of a video that fits the plan anyway, to keep hours for later.
  const [partOnly, setPartOnly] = useState(false);
  // What to find, in the creator's words ("the ten funniest moments"); empty means the best moments.
  const [wanted, setWanted] = useState('');
  // The spoken language of this video; "auto" leaves the channel's setting (which detects it by default).
  const [language, setLanguage] = useState('auto');

  const checkedOnArrival = useRef('');
  useEffect(() => {
    if (!initialUrl) return;
    setLink(initialUrl);
    if (!token || checkedOnArrival.current === initialUrl) return;
    checkedOnArrival.current = initialUrl;
    void check(undefined, initialUrl);
    // Only a new link (or the session arriving) starts a check, not every render's new `check`.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [initialUrl, token]);

  async function check(event?: React.FormEvent, url = link) {
    event?.preventDefault();
    if (!token || busy || !url.trim()) return;
    if (onChannel && parseChannelLink(url).kind === 'channel') { onChannel(url.trim()); return; }
    setBusy('checking');
    setError('');
    setOverLimit(false);
    if (onImported && isFileLink(url)) {
      try {
        onImported(await importFromLink(url, token, style));
      } catch (problem) {
        setError(problem instanceof Error ? problem.message : 'That link could not be imported. Try again.');
      }
      setBusy(null);
      return;
    }
    const res = await apiRequest<ReplayPreview>('/api/v1/replays/preview', { method: 'POST', token, body: { url: url.trim() } });
    setBusy(null);
    if (!res.ok || !res.json.data) {
      setPreview(null);
      setError(typeof res.json.error === 'string' ? res.json.error : 'Could not read that link. Check it and try again.');
      return;
    }
    setPreview(res.json.data);
    setSegment(res.json.data.suggestedSegment);
    setPartOnly(false);
  }

  async function clip() {
    if (!token || busy || !preview) return;
    setBusy('clipping');
    setError('');
    setOverLimit(false);
    const res = await apiRequest<{ videoId: string; creatorId: string; platform: 'TWITCH' | 'YOUTUBE' | 'KICK' }>('/api/v1/replays', {
      method: 'POST', token, body: { url: link.trim(), rightsConfirmed: true, ...(segment ? { segment } : {}), ...(language !== 'auto' ? { spokenLanguage: language } : {}),
        ...(style || wanted.trim() ? { style: { ...style, ...(wanted.trim() ? { strategy: { mode: 'BEST', ask: wanted.trim() } } : {}) } } : {}) },
    });
    if (res.ok && res.json.data) {
      if (watch) {
        const watched = await apiRequest(`/api/v1/creators/${encodeURIComponent(res.json.data.creatorId)}/watch`, {
          method: 'POST', token, body: { enabled: true },
        });
        if (!watched.ok) notify('Clipping started, but the channel could not be followed. Turn it on from the replay page.', 'error');
      }
      await onSubmitted(res.json.data);
      setBusy(null);
      return;
    }
    setBusy(null);
    const data = res.json.data as unknown as { suggestedSegment?: Segment } | undefined;
    if (res.json.errorCode === 'NEEDS_SEGMENT' && data?.suggestedSegment) setSegment(data.suggestedSegment);
    setOverLimit(res.status === 402);
    setError(typeof res.json.error === 'string' ? res.json.error : 'Could not start clipping. Try again.');
  }

  const blocked = preview && ['NO_CLIPS_LEFT', 'NOT_ENOUGH_HOURS'].includes(preview.verdict) && !segment;
  // The plan picked a part because the whole video does not fit; otherwise a part is the person's own choice.
  const planLimited = Boolean(preview?.suggestedSegment);
  // Worth offering a part only when the video is long enough to leave something out (two minimum parts).
  const canTrim = Boolean(preview && !planLimited && preview.verdict === 'OK' && preview.durationSec >= 2 * MIN_PART_SEC);
  function choosePartOnly(on: boolean) {
    setPartOnly(on);
    if (!preview) return;
    setSegment(on ? { startSec: 0, endSec: Math.min(preview.durationSec, preview.maxSegmentSec) } : null);
  }
  const partLength = segment ? segment.endSec - segment.startSec : 0;
  // What this run makes and counts, before anything starts (the same rule the engine uses, clipSlots).
  const runLength = segment ? partLength : preview?.durationSec ?? 0;
  const cost = preview && runLength > 0 && preview.clipsLeft > 0 && !blocked ? clipsForRun(runLength, preview.clipsPerRun ?? null, preview.clipsLeft) : null;
  const maxPart = preview ? Math.min(preview.maxSegmentSec, preview.durationSec) : 0;
  return (
    <div className="space-y-4">
      <form onSubmit={(e) => void check(e)} className="flex flex-col gap-2 sm:flex-row">
        <label htmlFor="replay-link" className="sr-only">Replay link</label>
        <div className="relative flex-1">
          <Link2 className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-muted-foreground" aria-hidden="true" />
          <input id="replay-link" value={link} autoFocus autoComplete="off" spellCheck={false}
            onChange={(e) => { setLink(e.target.value); setError(''); setPreview(null); setSegment(null); }}
            placeholder={onImported ? 'A Twitch, YouTube or Kick replay, or a Google Drive, Dropbox or MP4 link' : 'twitch.tv/videos/…, youtube.com/watch?v=… or kick.com/name/videos/…'}
            aria-describedby={error ? 'replay-error' : 'replay-help'} aria-invalid={Boolean(error)}
            className="h-11 w-full rounded-md border border-border bg-background pl-9 pr-3 text-sm outline-none focus-visible:ring-2 focus-visible:ring-primary" />
        </div>
        {!preview && (
          <Button type="submit" className="h-11 px-5" disabled={!link.trim() || busy !== null}>
            {busy === 'checking' ? <><Loader2 className="mr-1.5 h-4 w-4 animate-spin" /> Checking…</> : 'Check link'}
          </Button>
        )}
      </form>
      {error ? (
        <p id="replay-error" role="alert" className="text-xs text-destructive">
          {error}
          {overLimit && <> <Link href={upgrade} className="whitespace-nowrap font-medium text-primary underline underline-offset-2">Upgrade</Link></>}
        </p>
      ) : !preview && (
        <p id="replay-help" className="text-xs text-muted-foreground">
          {onImported
            ? 'A Twitch, YouTube or Kick replay, or a Drive or Dropbox link anyone can open, up to 2 GB. Importing a file confirms you own it or may clip it.'
            : 'A finished Twitch, YouTube or Kick broadcast.'}
        </p>
      )}

      {preview && (
        <div className="space-y-4 rounded-lg border border-border bg-background p-4">
          <div className="flex gap-3">
            {preview.thumbnailUrl ? (
              // eslint-disable-next-line @next/next/no-img-element -- platform thumbnails come from several hosts
              <img src={preview.thumbnailUrl} alt="" className="h-16 w-28 shrink-0 rounded object-cover" />
            ) : (
              <div className="flex h-16 w-28 shrink-0 items-center justify-center rounded bg-muted"><PlatformIcon platform={preview.platform} className="h-5 w-5" /></div>
            )}
            <div className="min-w-0 text-sm">
              <p className="line-clamp-2 font-medium">{preview.title}</p>
              <p className="mt-1 flex items-center gap-1.5 text-xs text-muted-foreground">
                <PlatformIcon platform={preview.platform} className="h-3.5 w-3.5" /> {preview.channel.displayName} · {humanize(preview.platform)}
                {preview.durationSec > 0 && <> · {length(preview.durationSec)}</>}
              </p>
            </div>
          </div>

          <label className="block space-y-1 text-xs">
            <span className="font-medium">What to find <span className="font-normal text-muted-foreground">(optional)</span></span>
            <Input value={wanted} maxLength={300} onChange={(event) => setWanted(event.target.value)} className="h-10 text-sm"
              placeholder="The ten funniest moments, or every talk about AI" />
            <span className="block text-muted-foreground">Leave it empty for the best moments.</span>
          </label>

          <label className="block space-y-1 text-xs">
            <span className="font-medium">Spoken language</span>
            <Select value={language} onChange={(event) => setLanguage(event.target.value)} className="h-10 w-full rounded-md border border-input bg-background px-3 text-sm">
              {SPOKEN_LANGUAGE_CHOICES.map((choice) => <option key={choice.code} value={choice.code}>{choice.label}</option>)}
            </Select>
            <span className="block text-muted-foreground">Captions and clip picks use this language. Pick it when detection gets it wrong.</span>
          </label>

          {canTrim && (
            <label className="flex cursor-pointer items-start gap-2 text-xs">
              <input type="checkbox" className="mt-0.5 accent-primary" checked={partOnly} onChange={(e) => choosePartOnly(e.target.checked)} />
              <span>
                <span className="font-medium">Clip only part of it</span>
                <span className="block text-muted-foreground">Skip the intro or the end and use fewer hours.</span>
              </span>
            </label>
          )}

          {segment && preview.durationSec > 0 && (
            <fieldset className="space-y-3">
              <legend className="text-sm font-medium">Which part should we clip?</legend>
              {planLimited && (
                <p className="text-xs text-muted-foreground">
                  This replay is {length(preview.durationSec)}. Your plan clips up to {length(preview.maxSegmentSec)} at a time.{' '}
                  <Link href={upgrade} className="whitespace-nowrap font-medium text-primary underline underline-offset-2">Upgrade to clip all of it</Link>
                </p>
              )}
              <div className="space-y-1">
                <label htmlFor="part-start" className="flex justify-between text-xs">
                  <span>Starts at</span><span className="font-mono tabular-nums">{clock(segment.startSec)}</span>
                </label>
                <Slider id="part-start" className="w-full" min={0} step={PART_STEP_SEC}
                  max={Math.max(0, preview.durationSec - partLength)} value={segment.startSec}
                  onChange={(e) => { const startSec = Number(e.target.value); setSegment({ startSec, endSec: startSec + partLength }); }} />
              </div>
              <div className="space-y-1">
                <label htmlFor="part-length" className="flex justify-between text-xs">
                  <span>Length</span><span className="font-mono tabular-nums">{length(partLength)}</span>
                </label>
                <Slider id="part-length" className="w-full" step={PART_STEP_SEC}
                  min={Math.min(MIN_PART_SEC, maxPart)} max={maxPart} value={partLength}
                  onChange={(e) => {
                    const len = Number(e.target.value);
                    const startSec = Math.min(segment.startSec, Math.max(0, preview.durationSec - len));
                    setSegment({ startSec, endSec: startSec + len });
                  }} />
              </div>
              {/* The replay as one bar with the chosen part lit, so where the part sits is seen at a glance. */}
              <div aria-hidden>
                <div className="relative h-5 overflow-hidden rounded-md border border-border bg-secondary">
                  <div className="absolute inset-y-0 bg-foreground/70"
                    style={{ left: `${(segment.startSec / preview.durationSec) * 100}%`, width: `${(partLength / preview.durationSec) * 100}%` }} />
                </div>
                <div className="mt-1 flex justify-between font-mono text-[10px] text-muted-foreground"><span>0:00</span><span>{clock(preview.durationSec)}</span></div>
              </div>
              <p className="text-xs">Clipping {clock(segment.startSec)} to {clock(segment.endSec)}.</p>
            </fieldset>
          )}

          {cost && (
            <p className="text-sm">
              Makes up to <span className="font-medium">{cost.most} {cost.most === 1 ? 'clip' : 'clips'}</span>
              {cost.setBy === 'PLAN' ? ' (your plan\'s clips per video; more moments it finds can be clipped after)'
                : cost.setBy === 'MONTH' ? ' (what is left this month; other moments it finds are kept for later)' : ''}.
              {' '}Each clip counts toward your monthly clips.
            </p>
          )}
          <p className={blocked ? 'text-xs text-warning' : 'text-xs text-muted-foreground'}>
            {segment
              ? `Uses about ${length(partLength)} of your monthly hours.`
              : preview.verdict === 'OK' && preview.durationSec > 0 ? `Uses about ${length(preview.durationSec)} of your monthly hours.` : preview.message}{' '}
            {preview.clipsLeft} clips left this month.
            {blocked && <> <Link href={upgrade} className="whitespace-nowrap font-medium text-primary underline underline-offset-2">Upgrade</Link></>}
          </p>
          <label className="flex cursor-pointer items-start gap-2 text-xs">
            <input type="checkbox" className="mt-0.5 accent-primary" checked={watch} onChange={(e) => setWatch(e.target.checked)} />
            <span>
              <span className="font-medium">Also clip {preview.channel.displayName}&apos;s future streams</span>
              <span className="block text-muted-foreground">Clips each new broadcast after it ends.</span>
            </span>
          </label>
          <div className="flex flex-wrap gap-2">
            <Button onClick={() => void clip()} disabled={busy !== null || Boolean(blocked)}>
              {busy === 'clipping' ? <><Loader2 className="mr-1.5 h-4 w-4 animate-spin" /> Starting…</> : submitLabel}
            </Button>
            <Button variant="ghost" disabled={busy !== null} onClick={() => { setPreview(null); setSegment(null); }}>Use another link</Button>
          </div>
          <p className="text-xs text-muted-foreground">By clicking {submitLabel}, you confirm you own this video or have permission to clip and repost it.</p>
        </div>
      )}
    </div>
  );
}
