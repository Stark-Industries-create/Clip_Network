'use client';

import React, { useEffect, useState } from 'react';
import { Check, Copy, Share2, X } from 'lucide-react';
import { useAuth } from '@/components/providers/AuthProvider';
import { Button } from '@/components/ui/button';
import { apiRequest } from '@/lib/saas-types';
import { loadPlacements, REFERRAL_CARD, trackPlacement } from '@/lib/marketing';

// GET /api/v1/referrals (apps/api/src/services/referrals.ts).
interface Referrals {
  link: string;
  joined: number;
  rewarded: number;
  bonusPerReferral: number;
  maxRewardsPerMonth: number;
}

const DISMISSED_KEY = 'cn-invite-nudge-dismissed';

/**
 * The invite offer on Home, shown once the workspace has posted its first clip (the high point): what both sides get,
 * the most a month can earn, what has been earned so far, and the link with one button that copies it (and a native
 * share where the device has one). Closing it hides it for good on every device (stored on the server, and on this
 * device so it never flashes back while loading); the link stays under Settings, Invite. Seen, link copied or shared,
 * and closed are recorded once each: the card's funnel in admin, Marketing, In-app messages.
 */
function remember() {
  try { window.localStorage.setItem(DISMISSED_KEY, '1'); } catch { /* private mode: hidden for this visit only */ }
}

export function InviteNudge({ posted }: { posted: number }) {
  const { token } = useAuth();
  const [hidden, setHidden] = useState(true);
  const [data, setData] = useState<Referrals | null>(null);
  const [copied, setCopied] = useState(false);
  const [canShare, setCanShare] = useState(false);

  useEffect(() => {
    try {
      setHidden(window.localStorage.getItem(DISMISSED_KEY) === '1');
    } catch {
      setHidden(false);
    }
    setCanShare(typeof navigator !== 'undefined' && typeof navigator.share === 'function');
  }, []);

  useEffect(() => {
    if (!token || hidden || posted < 1 || data) return;
    let live = true;
    void Promise.all([loadPlacements(token), apiRequest<Referrals>('/api/v1/referrals', { token, cache: true })]).then(([placements, res]) => {
      if (!live) return;
      if (placements?.referralCardClosed) { setHidden(true); remember(); return; }
      if (res.ok && res.json.data) {
        setData(res.json.data);
        trackPlacement(token, REFERRAL_CARD, 'SEEN');
      }
    });
    return () => { live = false; };
  }, [token, hidden, posted, data]);

  if (hidden || posted < 1 || !data) return null;

  const bonus = data.bonusPerReferral;
  const monthMax = bonus * data.maxRewardsPerMonth;
  const earned = bonus * data.rewarded;

  function dismiss() {
    setHidden(true);
    remember();
    trackPlacement(token, REFERRAL_CARD, 'DISMISSED');
  }

  async function copy() {
    if (!data) return;
    try {
      await navigator.clipboard.writeText(data.link);
      setCopied(true);
      trackPlacement(token, REFERRAL_CARD, 'CLICKED');
      setTimeout(() => setCopied(false), 2000);
    } catch {
      setCopied(false);
    }
  }

  const shareText = `Turn your streams into clips. We both get ${bonus} free clips when you make your first one.`;

  async function share() {
    if (!data) return;
    try {
      trackPlacement(token, REFERRAL_CARD, 'CLICKED');
      await navigator.share({ title: 'Clip Network', text: shareText, url: data.link });
    } catch { /* closed the share sheet */ }
  }

  // Without a share sheet (most desktops), a post on X is the one-click way to reach other streamers.
  const postOnX = `https://x.com/intent/post?text=${encodeURIComponent(shareText)}&url=${encodeURIComponent(data.link)}`;

  return (
    <section aria-labelledby="invite-offer-title"
      className="relative overflow-hidden rounded-xl border border-border bg-card">
      <Button type="button" variant="ghost" size="icon" onClick={dismiss} aria-label="Close the invite offer"
        className="absolute right-3 top-3 h-8 w-8 text-muted-foreground">
        <X className="h-4 w-4" aria-hidden="true" />
      </Button>
      <div className="grid gap-6 p-6 sm:p-8 md:grid-cols-[1fr_auto] md:items-center md:gap-8">
        <div className="min-w-0 pr-8 md:pr-0">
          <p className="font-mono text-xs text-muted-foreground">+{bonus} clips for you · +{bonus} for them</p>
          <h2 id="invite-offer-title" className="mt-2 text-balance font-display text-2xl font-bold leading-[1.1] tracking-[-0.02em] sm:text-[30px]">
            Give {bonus} clips. Get {bonus} clips.
          </h2>
          <p className="mt-2 max-w-xl text-sm text-muted-foreground">
            Send your link to a streamer. When they make their first clip, you both get {bonus} extra clips, free.
            Invite up to {data.maxRewardsPerMonth} a month for {monthMax} extra clips.
          </p>
          {earned > 0 && (
            <p className="mt-3 text-sm">
              <span className="font-semibold text-foreground">{earned} clips earned so far</span>
              <span className="text-muted-foreground"> from {data.rewarded} {data.rewarded === 1 ? 'friend' : 'friends'}.</span>
            </p>
          )}
        </div>
        <div className="flex min-w-0 flex-col gap-2 md:w-80">
          <div className="flex min-w-0 items-center rounded-lg border border-border bg-background pl-3">
            <span className="min-w-0 flex-1 truncate font-mono text-xs text-muted-foreground" title={data.link}>{data.link}</span>
            <Button size="lg" variant="selected" onClick={() => void copy()} className="m-1 shrink-0">
              {copied ? <Check className="h-4 w-4" aria-hidden="true" /> : <Copy className="h-4 w-4" aria-hidden="true" />}
              {copied ? 'Copied' : 'Copy link'}
            </Button>
          </div>
          {canShare ? (
            <Button variant="outline" onClick={() => void share()}>
              <Share2 className="h-4 w-4" aria-hidden="true" />
              Share
            </Button>
          ) : (
            <Button asChild variant="outline">
              <a href={postOnX} target="_blank" rel="noopener noreferrer" onClick={() => trackPlacement(token, REFERRAL_CARD, 'CLICKED')}>
                <Share2 className="h-4 w-4" aria-hidden="true" />
                Post on X
              </a>
            </Button>
          )}
        </div>
      </div>
      <span className="sr-only" aria-live="polite">{copied ? 'Invite link copied' : ''}</span>
    </section>
  );
}
