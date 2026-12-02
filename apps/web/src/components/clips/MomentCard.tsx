'use client';

import React, { useEffect, useState } from 'react';
import { ExternalLink, Play } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { clock } from '@/components/ReplayStart';

export type Embed = { kind: 'YOUTUBE' | 'TWITCH'; id: string } | null;

/** A link to the original recording at this second, for platforms the page cannot play inline. */
export function sourceLinkAt(videoUrl: string, startSec: number) {
  const at = Math.max(0, Math.floor(startSec));
  try {
    const url = new URL(videoUrl);
    if (/youtube\.com|youtu\.be/.test(url.hostname)) url.searchParams.set('t', `${at}s`);
    else url.searchParams.set('t', `${Math.floor(at / 3600)}h${Math.floor((at % 3600) / 60)}m${at % 60}s`);
    return url.toString();
  } catch {
    return videoUrl;
  }
}

/**
 * A moment found in the recording, before (or while) its vertical clip is made. "Play the original" plays that
 * stretch of the broadcast itself, in the platform's own player: it is labelled as the original footage, because
 * the finished clip adds the vertical layout and captions.
 */
export function MomentCard({ startSec, endSec, words, status, embed, videoUrl, strongest = false }: {
  startSec: number; endSec: number; words: string; status: string; embed: Embed; videoUrl: string; strongest?: boolean;
}) {
  const [playing, setPlaying] = useState(false);
  const [host, setHost] = useState('');
  useEffect(() => { setHost(window.location.hostname); }, []);
  const start = Math.max(0, Math.floor(startSec));
  const end = Math.ceil(endSec);
  const player = embed?.kind === 'YOUTUBE'
    ? `https://www.youtube-nocookie.com/embed/${embed.id}?start=${start}&end=${end}&autoplay=1&rel=0`
    : embed?.kind === 'TWITCH' && host
      ? `https://player.twitch.tv/?video=${embed.id}&time=${Math.floor(start / 3600)}h${Math.floor((start % 3600) / 60)}m${start % 60}s&parent=${encodeURIComponent(host)}&autoplay=true`
      : null;
  return (
    <article className="space-y-2 rounded-lg border border-border bg-card p-3 text-xs">
      <div className="flex items-center justify-between gap-2">
        <span className="font-mono tabular-nums text-muted-foreground">
          {strongest && <span className="mr-1.5 font-sans font-medium text-primary">Strongest</span>}
          {clock(startSec)} – {clock(endSec)}
        </span>
        <span className="text-muted-foreground">{status}</span>
      </div>
      <p className="line-clamp-3 text-sm leading-snug">&ldquo;{words}&rdquo;</p>
      {playing && player ? (
        <div className="space-y-1">
          <iframe title={`Original moment at ${clock(startSec)}`} src={player} className="aspect-video w-full rounded-md bg-black"
            allow="autoplay; encrypted-media; picture-in-picture; fullscreen" allowFullScreen />
          <p className="text-[11px] text-muted-foreground">Original footage. The finished clip is vertical, with captions.</p>
        </div>
      ) : player ? (
        <Button size="sm" variant="outline" onClick={() => setPlaying(true)}><Play className="mr-1.5 h-3.5 w-3.5" /> Play the original moment</Button>
      ) : (
        <Button size="sm" variant="outline" asChild>
          <a href={sourceLinkAt(videoUrl, startSec)} target="_blank" rel="noreferrer"><ExternalLink className="mr-1.5 h-3.5 w-3.5" /> Watch it on the platform</a>
        </Button>
      )}
    </article>
  );
}
