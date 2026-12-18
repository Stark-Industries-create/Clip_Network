'use client';

import React, { useState } from 'react';
import { Check, Copy } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { useAuth } from '@/components/providers/AuthProvider';
import { apiRequest } from '@/lib/saas-types';
import { appHref } from '@/lib/hosts';

/** The full address of an approval page, from the API's answer or built here when the API only knows the path. */
function absoluteReviewUrl(token: string, url: string | null | undefined) {
  if (url && /^https?:\/\//.test(url)) return url;
  const href = appHref(`/review/${token}`);
  return /^https?:\/\//.test(href) || typeof window === 'undefined' ? href : `${window.location.origin}${href}`;
}

/**
 * "Get an approval link" for a clip waiting for a decision: a link a client opens without an account to approve
 * the clip or ask for changes. It works once, for seven days, and decides as the person who made it.
 */
export function ApprovalLinkPanel({ clipId }: { clipId: string }) {
  const { token, notify } = useAuth();
  const [link, setLink] = useState<{ url: string; expiresAt: string } | null>(null);
  const [busy, setBusy] = useState(false);
  const [copied, setCopied] = useState(false);

  async function make() {
    if (!token || busy) return;
    setBusy(true);
    const res = await apiRequest<{ token: string; url: string | null; expiresAt: string }>(
      `/api/v1/clips/${encodeURIComponent(clipId)}/review-link`, { method: 'POST', token, body: {} });
    setBusy(false);
    if (!res.ok || !res.json.data) {
      notify(typeof res.json.error === 'string' ? res.json.error : 'Could not make the link. Try again.', 'error');
      return;
    }
    setLink({ url: absoluteReviewUrl(res.json.data.token, res.json.data.url), expiresAt: res.json.data.expiresAt });
    setCopied(false);
  }

  async function copy() {
    if (!link) return;
    try {
      await navigator.clipboard.writeText(link.url);
      setCopied(true);
      window.setTimeout(() => setCopied(false), 2000);
    } catch {
      notify('Could not copy. Select the link and copy it yourself.', 'error');
    }
  }

  return (
    <div className="space-y-3 p-5 text-sm">
      <p className="text-[13px] leading-relaxed text-muted-foreground">
        Send your client a link to approve this clip or ask for changes, without an account. It works once and for seven
        days, and their approval posts the clip just as yours would. Anyone with the link can decide, so send it only to them.
      </p>
      {link ? (
        <>
          <div className="flex gap-2">
            <Input readOnly value={link.url} aria-label="Approval link address" className="font-mono text-xs"
              onFocus={(event) => event.currentTarget.select()} />
            <Button variant="outline" className="shrink-0" onClick={() => void copy()}>
              {copied ? <Check className="h-4 w-4" aria-hidden /> : <Copy className="h-4 w-4" aria-hidden />}
              {copied ? 'Copied' : 'Copy'}
            </Button>
          </div>
          <p className="text-xs text-muted-foreground">Works until {new Date(link.expiresAt).toLocaleDateString()}.</p>
        </>
      ) : (
        <Button variant="outline" disabled={busy} onClick={() => void make()}>
          {busy ? 'Making the link…' : 'Get an approval link'}
        </Button>
      )}
    </div>
  );
}
