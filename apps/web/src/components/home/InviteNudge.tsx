'use client';

import React, { useEffect, useState } from 'react';
import { Check, Copy, X } from 'lucide-react';
import { useAuth } from '@/components/providers/AuthProvider';
import { apiRequest } from '@/lib/saas-types';

// GET /api/v1/referrals (apps/api/src/services/referrals.ts).
interface Referrals {
  link: string;
  bonusPerReferral: number;
}

const DISMISSED_KEY = 'cn-invite-nudge-dismissed';

/**
 * The invite ask, as one quiet line under "Waiting for you": shown once the workspace has posted its first clip
 * (the high point), with the reward both sides get and a button that copies the link. Closing it hides it on this
 * device for good; the link stays under Settings, Invite. Part of the growth plan's referral loop.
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

  const control = 'inline-flex min-h-8 items-center gap-1.5 rounded-md px-2 text-muted-foreground outline-none hover:bg-secondary hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring';
  return (
    <p className="flex flex-wrap items-center gap-x-2 gap-y-1 text-sm">
      <span className="mr-auto">
        Invite a streamer. When they make their first clip, you each get {data.bonusPerReferral} extra clips this month.
      </span>
      <button type="button" onClick={() => void copy()} className={control}>
        {copied ? <Check className="h-4 w-4" aria-hidden="true" /> : <Copy className="h-4 w-4" aria-hidden="true" />}
        {copied ? 'Copied' : 'Copy invite link'}
      </button>
      <button type="button" onClick={dismiss} aria-label="Close the invite suggestion" className={control}>
        <X className="h-4 w-4" aria-hidden="true" />
      </button>
      <span className="sr-only" aria-live="polite">{copied ? 'Invite link copied' : ''}</span>
    </p>
  );
}
