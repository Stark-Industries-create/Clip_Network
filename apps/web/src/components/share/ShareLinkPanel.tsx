'use client';

import React, { useState } from 'react';
import { Check, Copy, Link2Off } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Switch } from '@/components/ui/switch';
import { useAuth } from '@/components/providers/AuthProvider';
import { apiRequest } from '@/lib/saas-types';
import { appHref } from '@/lib/hosts';

/** The full address of a share page, from the API's answer or built here when the API only knows the path. */
function absoluteShareUrl(token: string, url: string | null | undefined) {
  if (url && /^https?:\/\//.test(url)) return url;
  const href = appHref(`/c/${token}`);
  return /^https?:\/\//.test(href) || typeof window === 'undefined' ? href : `${window.location.origin}${href}`;
}

/**
 * "Share link" for a finished clip: off until someone turns it on. On, it shows the public page's address with
 * a Copy button. Stop sharing clears the token on the server, so every copy of the old link stops working.
 */
export function ShareLinkPanel({ clipId, shareToken, canShare, onChanged }: {
  clipId: string;
  shareToken: string | null | undefined;
  canShare: boolean;
  onChanged?: () => void;
}) {
  const { token, notify } = useAuth();
  const [current, setCurrent] = useState<{ token: string; url: string } | null>(
    shareToken ? { token: shareToken, url: absoluteShareUrl(shareToken, null) } : null,
  );
  const [busy, setBusy] = useState(false);
  // The switch moves with the press; it goes back if the server refuses.
  const [turned, setTurned] = useState<boolean | null>(null);
  const [copied, setCopied] = useState(false);

  async function setSharing(enabled: boolean) {
    if (!token || busy) return;
    setBusy(true);
    setTurned(enabled);
    const res = await apiRequest<{ shareToken: string | null; url: string | null }>(`/api/v1/clips/${encodeURIComponent(clipId)}/share`, {
      method: 'POST', token, body: { enabled },
    });
    setBusy(false);
    setTurned(null);
    if (!res.ok || !res.json.data) {
      notify(typeof res.json.error === 'string' ? res.json.error : 'Could not change sharing. Try again.', 'error');
      return;
    }
    const next = res.json.data.shareToken;
    setCurrent(next ? { token: next, url: absoluteShareUrl(next, res.json.data.url) } : null);
    setCopied(false);
    notify(next ? 'Share link is on.' : 'Sharing stopped. The old link no longer works.', next ? 'success' : 'info');
    onChanged?.();
  }

  async function copy() {
    if (!current) return;
    try {
      await navigator.clipboard.writeText(current.url);
      setCopied(true);
      window.setTimeout(() => setCopied(false), 2000);
    } catch {
      notify('Could not copy. Select the link and copy it yourself.', 'error');
    }
  }

  return (
    <div className="space-y-3 p-5 text-sm">
      <div className="flex items-start justify-between gap-4">
        <p className="text-[13px] leading-relaxed text-muted-foreground">
          Anyone with the link can watch this clip, without signing in. Only the video, its title and the creator&apos;s name are shown.
        </p>
        {canShare && <Switch checked={turned ?? Boolean(current)} disabled={busy} aria-label="Share link" onCheckedChange={(on) => void setSharing(on)} />}
      </div>
      {current ? (
        <>
          <div className="flex gap-2">
            <Input readOnly value={current.url} aria-label="Share link address" className="font-mono text-xs"
              onFocus={(event) => event.currentTarget.select()} />
            <Button variant="outline" className="shrink-0" onClick={() => void copy()}>
              {copied ? <Check className="h-4 w-4" aria-hidden /> : <Copy className="h-4 w-4" aria-hidden />}
              {copied ? 'Copied' : 'Copy'}
            </Button>
          </div>
          {canShare && (
            <Button size="sm" variant="ghost" className="text-muted-foreground" disabled={busy} onClick={() => void setSharing(false)}>
              <Link2Off className="h-4 w-4" aria-hidden />
              Stop sharing
            </Button>
          )}
        </>
      ) : (
        <p className="text-xs text-muted-foreground">
          {canShare ? 'Off. Turn it on to get a link anyone can open.' : 'Off. Ask someone who can review or edit clips to turn it on.'}
        </p>
      )}
    </div>
  );
}
