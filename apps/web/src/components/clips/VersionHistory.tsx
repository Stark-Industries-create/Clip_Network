'use client';

import React, { useState } from 'react';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { VideoPlayer } from '@/components/ui/video-player';
import { useAuth } from '@/components/providers/AuthProvider';
import { apiRequest } from '@/lib/saas-types';
import { humanize, friendlyError } from '@/lib/humanize';
import { playerStyle } from '@/lib/formats';

export interface ClipVersionRow {
  id: string;
  version: number;
  kind: 'ORIGINAL' | 'EDIT' | 'REGENERATE';
  spec: { title: string; startSec: number; endSec: number; layout: string; captionStyle: string; changes: string[]; format?: string };
  renderStatus: 'QUEUED' | 'RUNNING' | 'COMPLETED' | 'FAILED';
  errorMessage: string | null;
  hasVideo: boolean;
  durationSec: number;
  createdAt: string;
}

const CHANGE_LABELS: Record<string, string> = {
  trim: 'new cut', layout: 'layout', captionStyle: 'caption style', captions: 'captions', title: 'title', crop: 'crop', editingStyleId: 'editing style',
};
const KIND_LABELS: Record<ClipVersionRow['kind'], string> = { ORIGINAL: 'First version', EDIT: 'Edited', REGENERATE: 'Made again' };
const STATUS_LABELS: Record<ClipVersionRow['renderStatus'], string> = {
  QUEUED: 'Waiting', RUNNING: 'Being made', COMPLETED: 'Ready', FAILED: 'Failed',
};

/** Every version of a clip, newest first, with a player to compare any version with the current one. */
export function VersionHistory({ clipId, currentVersion, versions }: {
  clipId: string;
  currentVersion: number;
  versions: ClipVersionRow[];
}) {
  const { token } = useAuth();
  const [compare, setCompare] = useState<{ version: number; url: string | null } | null>(null);
  const [error, setError] = useState('');

  async function watch(version: number) {
    if (!token) return;
    setError('');
    const res = await apiRequest<{ signedUrl: string | null }>(`/api/v1/clips/${clipId}/versions/${version}/media-url`, { token });
    if (!res.ok || !res.json.data) {
      setError('Could not load that version. Try again.');
      return;
    }
    setCompare({ version, url: res.json.data.signedUrl });
  }

  return (
    <div className="space-y-3 p-5">
      <ol className="divide-y divide-border">
        {versions.map((v) => (
          <li key={v.id} className="py-3 text-xs first:pt-0 last:pb-0">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <span className="font-medium">
                Version {v.version}{v.version === currentVersion ? ' (current)' : ''} · {KIND_LABELS[v.kind]}
              </span>
              <Badge variant={v.renderStatus === 'FAILED' ? 'destructive' : v.renderStatus === 'COMPLETED' ? 'outline' : 'secondary'}>
                {STATUS_LABELS[v.renderStatus]}
              </Badge>
            </div>
            <p className="mt-1 text-muted-foreground">
              {v.durationSec.toFixed(1)}s · {humanize(v.spec.layout)} · {humanize(v.spec.captionStyle)} captions
              {v.spec.changes.length > 0 && <> · Changed {v.spec.changes.map((c) => CHANGE_LABELS[c] ?? c).join(', ')}</>}
            </p>
            {v.errorMessage && v.renderStatus === 'FAILED' && <p className="mt-1 text-destructive">{friendlyError(v.errorMessage, 'Could not make this version. Try again.')}</p>}
            {v.hasVideo && v.version !== currentVersion && (
              <Button size="sm" variant="ghost" className="-ml-2 mt-1 h-10 px-2" onClick={() => void watch(v.version)}>
                Watch next to the current version
              </Button>
            )}
          </li>
        ))}
      </ol>
      {error && <p role="alert" className="text-xs text-destructive">{error}</p>}
      {compare && (
        <div className="space-y-2 border-t border-border pt-3">
          <div className="flex items-center justify-between text-xs">
            <span className="font-medium">Version {compare.version}</span>
            <Button size="sm" variant="ghost" className="h-10 px-2" onClick={() => setCompare(null)}>Close</Button>
          </div>
          {compare.url
            ? <VideoPlayer className="mx-auto block w-full rounded bg-black" playsInline src={compare.url}
              style={playerStyle(versions.find((v) => v.version === compare.version)?.spec.format, 50)} />
            : <p className="text-xs text-muted-foreground">This version's video is not available.</p>}
        </div>
      )}
    </div>
  );
}
