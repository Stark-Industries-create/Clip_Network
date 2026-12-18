'use client';

import React, { useEffect, useState } from 'react';
import { Check, Copy, X } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { useAuth } from '@/components/providers/AuthProvider';
import { apiRequest } from '@/lib/saas-types';

// GET /api/v1/referrals (apps/api/src/services/referrals.ts).
interface Referrals {
  link: string;
  bonusPerReferral: number;
}

const DISMISSED_KEY = 'cn-invite-nudge-dismissed';

/**
 * Asked at the high point: once the workspace has posted its first clip, Home offers the invite link, with the
 * reward both sides get. Closing it hides it on this device for good; the link stays under Settings, Invite.
 */
export function InviteNudge({ posted }: { posted: number }) {
  const { token } = useAuth();
  const [hidden, setHidden] = useState(true);
  const [data, setData] = useState<Referrals | null>(null);
  const [copied, setCopied] = useState(false);

  useEffect(() => {
    try {
      setHidden(window.localStorage.getItem(DISMISSED_KEY) === '1');
    } catch {
      setHidden(false);
    }
  }, []);

  useEffect(() => {
    if (!token || hidden || posted < 1 || data) return;
    void apiRequest<Referrals>('/api/v1/referrals', { token, cache: true }).then((res) => {
      if (res.ok && res.json.data) setData(res.json.data);
    });
  }, [token, hidden, posted, data]);

  if (hidden || posted < 1 || !data) return null;

  function dismiss() {
    setHidden(true);
    try { window.localStorage.setItem(DISMISSED_KEY, '1'); } catch { /* private mode: hidden for this visit only */ }
  }

  async function copy() {
    if (!data) return;
    try {
      await navigator.clipboard.writeText(data.link);
      setCopied(true);
      setTimeout(() => setCopied(false), 2000);
    } catch {
      setCopied(false);
    }
  }

  return (
    <section aria-labelledby="invite-nudge-title" className="relative rounded-lg border border-border bg-card p-4 pr-12">
      <h2 id="invite-nudge-title" className="font-display text-base font-semibold">
        {posted === 1 ? 'Your first clip is out.' : `${posted} clips are out.`} Know someone who streams?
      </h2>
      <p className="mt-1 text-sm text-muted-foreground">
        Send them your invite link. When they make their first clip, you each get {data.bonusPerReferral} extra clips this month.
      </p>
      <div className="mt-3 flex max-w-xl flex-wrap items-center gap-2">
        <input
          readOnly
          aria-label="Invite link"
          value={data.link}
          onFocus={(e) => e.currentTarget.select()}
          className="h-10 min-w-0 flex-1 basis-56 rounded-md border border-border bg-background px-3 font-mono text-[13px]"
        />
        <Button variant="outline" onClick={() => void copy()}>
          {copied ? <Check className="mr-1.5 h-4 w-4" aria-hidden="true" /> : <Copy className="mr-1.5 h-4 w-4" aria-hidden="true" />}
          {copied ? 'Copied' : 'Copy link'}
        </Button>
      </div>
      <button
        type="button"
        onClick={dismiss}
        aria-label="Close the invite suggestion"
        className="absolute right-2 top-2 inline-flex h-10 w-10 items-center justify-center rounded-md text-muted-foreground hover:bg-muted hover:text-foreground"
      >
        <X className="h-4 w-4" aria-hidden="true" />
      </button>
    </section>
  );
}
