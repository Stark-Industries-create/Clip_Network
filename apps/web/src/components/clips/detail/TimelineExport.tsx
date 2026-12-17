'use client';

import React, { useEffect, useRef, useState } from 'react';
import { Captions, Clapperboard, FileVideo, Loader2 } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { useAuth } from '@/components/providers/AuthProvider';
import { apiRequest } from '@/lib/saas-types';

interface TimelineFiles {
  stem: string; sourceFileName: string; sourceUrl: string; timeline: string; srt: string; parts: number; notes: string[];
}

/**
 * "Open in Premiere or DaVinci": the clip as an editable sequence (XML), its captions (SRT) and the source
 * footage the sequence points at. Three links rather than three automatic downloads, which browsers block.
 */
export function TimelineExport({ clipId }: { clipId: string }) {
  const { token, notify } = useAuth();
  const [loading, setLoading] = useState(false);
  const [files, setFiles] = useState<{ data: TimelineFiles; xml: string; srt: string } | null>(null);
  const urls = useRef<string[]>([]);
  useEffect(() => () => { urls.current.forEach((url) => URL.revokeObjectURL(url)); }, []);

  async function prepare() {
    if (!token || loading) return;
    setLoading(true);
    const res = await apiRequest<TimelineFiles>(`/api/v1/clips/${encodeURIComponent(clipId)}/export/timeline`, { token }).catch(() => null);
    setLoading(false);
    const data = res?.ok ? res.json.data : null;
    if (!data) {
      notify(typeof res?.json.error === 'string' ? res.json.error : 'The timeline could not be made. Try again in a moment.', 'error');
      return;
    }
    const blobUrl = (text: string, type: string) => {
      const url = URL.createObjectURL(new Blob([text], { type }));
      urls.current.push(url);
      return url;
    };
    setFiles({ data, xml: blobUrl(data.timeline, 'application/xml'), srt: data.srt ? blobUrl(data.srt, 'application/x-subrip') : '' });
  }

  if (!files) {
    return (
      <Button variant="outline" className="h-10" onClick={() => void prepare()} disabled={loading}>
        {loading ? <Loader2 aria-hidden className="h-4 w-4 animate-spin motion-reduce:animate-none" /> : <Clapperboard aria-hidden className="h-4 w-4" />} Open in Premiere or DaVinci
      </Button>
    );
  }
  const { data } = files;
  return (
    <section aria-label="Files for Premiere or DaVinci" className="space-y-2">
      <div className="flex flex-wrap gap-2">
        <Button variant="outline" className="h-10" asChild><a href={data.sourceUrl} rel="noopener"><FileVideo className="h-4 w-4" aria-hidden /> Source video</a></Button>
        <Button variant="outline" className="h-10" asChild><a href={files.xml} download={`${data.stem}.xml`}><Clapperboard className="h-4 w-4" aria-hidden /> Timeline (XML)</a></Button>
        {files.srt && <Button variant="outline" className="h-10" asChild><a href={files.srt} download={`${data.stem}.srt`}><Captions className="h-4 w-4" aria-hidden /> Captions (SRT)</a></Button>}
      </div>
      <p className="text-xs text-muted-foreground">
        Save all {files.srt ? 'three' : 'both'} in one folder, then import the XML (Premiere: File, Import; DaVinci: File, Import, Timeline).
        {data.parts > 1 ? ` The timeline keeps your ${data.parts} cuts as separate pieces.` : ''} If asked, link the media to {data.sourceFileName}.
      </p>
      {data.notes.map((note) => <p key={note} className="text-xs text-muted-foreground">{note}</p>)}
    </section>
  );
}
