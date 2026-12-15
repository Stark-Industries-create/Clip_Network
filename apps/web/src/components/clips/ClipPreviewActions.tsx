'use client';

import React, { useEffect, useRef, useState } from 'react';
import Link from 'next/link';
import { Captions, Clapperboard, Download, FileVideo, Loader2, Pencil, Send } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { useAuth } from '@/components/providers/AuthProvider';
import { apiRequest } from '@/lib/saas-types';
import { cn } from '@/lib/utils';

/** Records that a clip was played or saved, for activation. Never blocks or reports failure: it is only counted. */
export function recordClipEvent(token: string | null, clipId: string, kind: 'PLAYED' | 'DOWNLOADED') {
  if (!token) return;
  void apiRequest(`/api/v1/clips/${encodeURIComponent(clipId)}/events`, { method: 'POST', token, body: { kind } }).catch(() => undefined);
}

const warmed = new Set<string>();
/**
 * Starts making the editor's copy of the recording as soon as someone points at Edit, so the editor usually
 * opens with it ready. Once per clip per page load; the answer is not used and failures are ignored.
 */
export function warmEditor(token: string | null, clipId: string) {
  if (!token || warmed.has(clipId)) return;
  warmed.add(clipId);
  void apiRequest(`/api/v1/clips/${encodeURIComponent(clipId)}/editor?wait=0`, { token }).catch(() => undefined);
}

/**
 * The three things to do with a finished clip, next to its preview: save it (people often post by hand),
 * make a quick change, or publish. Publishing asks to connect a social account first when none is connected.
 * `onClipPage` points Quick edit and Publish at sections of the clip page instead of linking to it.
 */
export function ClipPreviewActions({ clipId, onClipPage = false, className }: { clipId: string; onClipPage?: boolean; className?: string }) {
  const { token, notify } = useAuth();
  const [saving, setSaving] = useState(false);
  // Null while loading; whether any social account is connected decides what Publish does.
  const [connected, setConnected] = useState<boolean | null>(null);

  useEffect(() => {
    if (!token) return;
    let cancelled = false;
    void apiRequest<{ status: string }[]>('/api/v1/social-accounts', { token }).then((res) => {
      if (!cancelled) setConnected(res.ok && Array.isArray(res.json.data) ? res.json.data.some((a) => a.status === 'CONNECTED') : false);
    });
    return () => { cancelled = true; };
  }, [token]);

  async function download() {
    if (!token || saving) return;
    setSaving(true);
    const res = await apiRequest<{ signedUrl: string | null }>(`/api/v1/clips/${encodeURIComponent(clipId)}/media-url?download=1`, { token });
    setSaving(false);
    const url = res.ok ? res.json.data?.signedUrl : null;
    if (!url) {
      notify('The video file is not available to download yet. Try again in a moment.', 'error');
      return;
    }
    recordClipEvent(token, clipId, 'DOWNLOADED');
    // The signed link asks the browser to save the file rather than play it.
    const link = document.createElement('a');
    link.href = url;
    link.rel = 'noopener';
    document.body.appendChild(link);
    link.click();
    link.remove();
  }

  function connectFirst() {
    // After the platform's sign-in, Social accounts finishes connecting and sends the person back here.
    try { window.sessionStorage.setItem('clipnetwork.afterConnect', `/clips/${clipId}#where-it-posts`); } catch { /* optional */ }
  }

  const editHref = `/clips/${clipId}/edit`;
  const publishHref = connected === false ? '/social-accounts' : onClipPage ? '#where-it-posts' : `/clips/${clipId}#where-it-posts`;
  return (
    <div className={cn('flex flex-wrap gap-2', className)}>
      {/* Outline: on the clip page lime belongs to the review decision (Approve and post). */}
      <Button variant="outline" onClick={() => void download()} disabled={saving}>
        {saving ? <Loader2 className="mr-1.5 h-4 w-4 animate-spin" /> : <Download className="mr-1.5 h-4 w-4" />} Download
      </Button>
      <Button variant="outline" asChild>
        <Link href={editHref} onMouseEnter={() => warmEditor(token, clipId)} onFocus={() => warmEditor(token, clipId)} onTouchStart={() => warmEditor(token, clipId)}>
          <Pencil className="mr-1.5 h-4 w-4" /> Edit
        </Link>
      </Button>
      <Button variant="outline" asChild>
        <Link href={publishHref} onClick={connected === false ? connectFirst : undefined}>
          <Send className="mr-1.5 h-4 w-4" /> Publish
        </Link>
      </Button>
      {connected === false && <p className="basis-full text-xs text-muted-foreground">Publishing asks you to connect a social account first.</p>}
      {onClipPage && <TimelineExport clipId={clipId} />}
    </div>
  );
}

interface TimelineFiles {
  stem: string; sourceFileName: string; sourceUrl: string; timeline: string; srt: string; parts: number; notes: string[];
}

/**
 * "Open in Premiere or DaVinci": the clip as an editable sequence (XML), its captions (SRT) and the source
 * footage the sequence points at. Three links rather than three automatic downloads, which browsers block.
 */
function TimelineExport({ clipId }: { clipId: string }) {
  const { token, notify } = useAuth();
  const [loading, setLoading] = useState(false);
  const [files, setFiles] = useState<TimelineFiles | null>(null);
  const urls = useRef<string[]>([]);
  useEffect(() => () => { urls.current.forEach((url) => URL.revokeObjectURL(url)); }, []);

  async function prepare() {
    if (!token || loading) return;
    setLoading(true);
    const res = await apiRequest<TimelineFiles>(`/api/v1/clips/${encodeURIComponent(clipId)}/export/timeline`, { token });
    setLoading(false);
    if (!res.ok || !res.json.data) {
      notify(typeof res.json.error === 'string' ? res.json.error : 'The timeline could not be made. Try again in a moment.', 'error');
      return;
    }
    setFiles(res.json.data);
  }

  const blobUrl = (text: string, type: string) => {
    const url = URL.createObjectURL(new Blob([text], { type }));
    urls.current.push(url);
    return url;
  };

  if (!files) {
    return (
      <div className="basis-full text-center">
        <Button variant="ghost" size="sm" onClick={() => void prepare()} disabled={loading}>
          {loading ? <Loader2 className="mr-1.5 h-4 w-4 animate-spin" /> : <Clapperboard className="mr-1.5 h-4 w-4" />} Open in Premiere or DaVinci
        </Button>
      </div>
    );
  }
  const link = 'inline-flex items-center gap-1.5 rounded-md border border-border px-3 py-1.5 text-xs font-medium hover:bg-secondary focus-visible:outline-hidden focus-visible:ring-2 focus-visible:ring-ring';
  return (
    <section aria-label="Files for Premiere or DaVinci" className="basis-full space-y-2 rounded-lg border border-border p-3 text-left">
      <div className="flex flex-wrap gap-2">
        <a className={link} href={files.sourceUrl} rel="noopener"><FileVideo className="h-3.5 w-3.5" aria-hidden /> Source video</a>
        <a className={link} href={blobUrl(files.timeline, 'application/xml')} download={`${files.stem}.xml`}><Clapperboard className="h-3.5 w-3.5" aria-hidden /> Timeline (XML)</a>
        {files.srt && <a className={link} href={blobUrl(files.srt, 'application/x-subrip')} download={`${files.stem}.srt`}><Captions className="h-3.5 w-3.5" aria-hidden /> Captions (SRT)</a>}
      </div>
      <p className="text-xs text-muted-foreground">
        Save all {files.srt ? 'three' : 'both'} in one folder, then import the XML (Premiere: File, Import; DaVinci: File, Import, Timeline).
        {files.parts > 1 ? ` The timeline keeps your ${files.parts} cuts as separate pieces.` : ''} If asked, link the media to {files.sourceFileName}.
      </p>
      {files.notes.map((note) => <p key={note} className="text-xs text-muted-foreground">{note}</p>)}
    </section>
  );
}
