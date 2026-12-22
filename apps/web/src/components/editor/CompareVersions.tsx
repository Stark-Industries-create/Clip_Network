'use client';

import Link from 'next/link';
import { useEffect, useRef, useState } from 'react';
import { Pause, Play, X } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { apiRequest } from '@/lib/saas-types';
import { frameSizeOf } from '@clip-network/shared/client';
import { Select } from '@/components/ui/select';

/** What a version changed, in words (its spec lists the edit fields). */
const CHANGE_LABELS: Record<string, string> = {
  trim: 'new length', cuts: 'parts cut', captions: 'caption fixes', style: 'look', editingStyleId: 'style', reframe: 'framing',
  texts: 'text boxes', layout: 'layout', format: 'format', title: 'title', crop: 'crop', captionStyle: 'caption preset', instructions: 'instructions',
};
const describe = (changes: string[] | undefined) => [...new Set((changes ?? []).map((c) => CHANGE_LABELS[c] ?? 'other changes'))].join(', ');

interface VersionRow { version: number; renderStatus: string; hasVideo: boolean; durationSec: number; spec?: { changes?: string[]; format?: string } }

/**
 * Two versions of the clip side by side, played together: after an export the new one opens beside the one it
 * replaced. Either side can show any finished version.
 */
/**
 * `done`: where to go once the new version looks right. Finishing an export used to end on this comparison with only
 * Play and Close, so the reviewer had to find their own way back to approving the clip.
 */
export function CompareVersions({ clipId, token, current, onClose, done }: {
  clipId: string; token: string | null; current: number; onClose: () => void; done?: { href: string; label: string };
}) {
  const [versions, setVersions] = useState<VersionRow[]>([]);
  const [left, setLeft] = useState<number | null>(null);
  const [right, setRight] = useState(current);
  const [urls, setUrls] = useState<Record<number, string | null>>({});
  const [playing, setPlaying] = useState(false);
  const players = useRef<(HTMLVideoElement | null)[]>([null, null]);

  useEffect(() => {
    if (!token) return;
    void apiRequest<{ versions: VersionRow[] }>(`/api/v1/clips/${clipId}/versions`, { token }).then((res) => {
      const finished = (res.json.data?.versions ?? []).filter((v) => v.renderStatus === 'COMPLETED' && v.hasVideo);
      setVersions(finished);
      // The version this one replaced: the newest finished one before it.
      setLeft(finished.find((v) => v.version < current)?.version ?? null);
    });
  }, [clipId, token, current]);

  useEffect(() => {
    if (!token) return;
    for (const version of [left, right]) {
      if (version === null || version in urls) continue;
      void apiRequest<{ signedUrl: string | null }>(`/api/v1/clips/${clipId}/versions/${version}/media-url`, { token })
        .then((res) => setUrls((all) => ({ ...all, [version]: res.json.data?.signedUrl ?? null })));
    }
  }, [left, right, clipId, token, urls]);

  const both = (action: (video: HTMLVideoElement) => void) => players.current.forEach((video) => { if (video) action(video); });
  const toggle = () => {
    if (playing) { both((v) => v.pause()); setPlaying(false); return; }
    // From the same moment, so the two stay side by side.
    const at = players.current[1]?.currentTime ?? 0;
    both((v) => { v.currentTime = Math.min(at, Math.max(0, v.duration - 0.05) || at); void v.play().catch(() => undefined); });
    setPlaying(true);
  };

  const side = (index: 0 | 1, version: number | null, choose: (v: number) => void) => {
    // Each version in its own shape (9:16 for versions from before formats).
    const shape = frameSizeOf(versions.find((v) => v.version === version)?.spec?.format);
    const landscape = shape.width > shape.height;
    return (
    <figure className="flex min-w-0 flex-1 flex-col items-center gap-2">
      <Select value={version ?? ''} onChange={(e) => choose(Number(e.target.value))} aria-label={index === 0 ? 'Version on the left' : 'Version on the right'}
        className="rounded-md border border-border bg-background px-2 py-1 text-xs">
        {version === null && <option value="">No earlier version</option>}
        {versions.map((v) => <option key={v.version} value={v.version}>Version {v.version}{v.version === current ? ' (current)' : ''} · {v.durationSec.toFixed(1)} s</option>)}
      </Select>
      <div className={`relative isolate w-full overflow-hidden rounded-lg bg-black ${landscape ? 'max-w-full' : 'max-w-[min(42vh,100%)]'}`}
        style={{ aspectRatio: `${shape.width} / ${shape.height}`, ...(landscape ? {} : { maxWidth: `min(${Math.round((75 * shape.width) / shape.height)}vh, 100%)` }) }}>
        {version !== null && urls[version] ? (
          <video ref={(el) => { players.current[index] = el; }} src={urls[version] ?? undefined} playsInline muted={index === 0} preload="auto"
            onEnded={() => setPlaying(false)} className="cn-composited absolute inset-0 h-full w-full object-contain" />
        ) : (
          <p className="absolute inset-0 flex items-center justify-center p-4 text-center text-xs text-white/70">
            {version === null ? 'This is the first version.' : 'Loading…'}
          </p>
        )}
      </div>
      <figcaption className="max-w-full truncate text-xs text-muted-foreground">
        {describe(versions.find((v) => v.version === version)?.spec?.changes) || (version !== null ? `Version ${version}` : '')}
      </figcaption>
    </figure>
    );
  };

  return (
    <div role="dialog" aria-label="Compare versions" className="fixed inset-0 z-50 flex flex-col bg-background/95 p-4 backdrop-blur-sm">
      <div className="mb-3 flex items-center justify-between">
        <h2 className="text-sm font-semibold">Compare versions</h2>
        <div className="flex items-center gap-2">
          <Button size="sm" variant="secondary" onClick={toggle}>{playing ? <Pause className="mr-1 h-3.5 w-3.5" /> : <Play className="mr-1 h-3.5 w-3.5" />}{playing ? 'Pause both' : 'Play both'}</Button>
          {done && <Button size="sm" asChild><Link href={done.href}>{done.label}</Link></Button>}
          <Button size="icon" variant="ghost" onClick={onClose} aria-label="Close"><X className="h-4 w-4" /></Button>
        </div>
      </div>
      <div className="flex min-h-0 flex-1 flex-col gap-4 overflow-y-auto sm:flex-row sm:overflow-visible">
        {side(0, left, setLeft)}
        {side(1, right, setRight)}
      </div>
      <p className="mt-2 text-center text-xs text-muted-foreground">The left one plays without sound so the two do not talk over each other.</p>
    </div>
  );
}
