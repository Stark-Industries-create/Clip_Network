'use client';

import React, { useEffect, useState } from 'react';
import Link from 'next/link';
import { Download, Loader2, Pencil, Send } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { useAuth } from '@/components/providers/AuthProvider';
import { apiRequest } from '@/lib/saas-types';
import { cn } from '@/lib/utils';

/** Records that a clip was played or saved, for activation. Never blocks or reports failure: it is only counted. */
export function recordClipEvent(token: string | null, clipId: string, kind: 'PLAYED' | 'DOWNLOADED') {
  if (!token) return;
  void apiRequest(`/api/v1/clips/${encodeURIComponent(clipId)}/events`, { method: 'POST', token, body: { kind } }).catch(() => undefined);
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

  const editHref = onClipPage ? '#quick-edit' : `/clips/${clipId}#quick-edit`;
  const publishHref = connected === false ? '/social-accounts' : onClipPage ? '#where-it-posts' : `/clips/${clipId}#where-it-posts`;
  return (
    <div className={cn('flex flex-wrap gap-2', className)}>
      <Button onClick={() => void download()} disabled={saving}>
        {saving ? <Loader2 className="mr-1.5 h-4 w-4 animate-spin" /> : <Download className="mr-1.5 h-4 w-4" />} Download
      </Button>
      <Button variant="outline" asChild>
        <Link href={editHref}><Pencil className="mr-1.5 h-4 w-4" /> Quick edit</Link>
      </Button>
      <Button variant="outline" asChild>
        <Link href={publishHref} onClick={connected === false ? connectFirst : undefined}>
          <Send className="mr-1.5 h-4 w-4" /> Publish
        </Link>
      </Button>
      {connected === false && <p className="basis-full text-xs text-muted-foreground">Publishing asks you to connect a social account first.</p>}
    </div>
  );
}
