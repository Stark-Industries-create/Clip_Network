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
 * The invite offer on Home, one quiet row shown once the workspace has posted its first clip (the high point): what both
 * sides get or what has been earned, the most a month can earn, and a button that copies the link (and a native share
 * where the device has one). Closing it hides it for good on every device (stored on the server, and on this
 * device so it never flashes back while loading); the offer stays in the account menu and under Settings, Invite. Seen, link copied or shared,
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
    <section aria-labelledby="invite-offer-title" className="flex flex-wrap items-center gap-x-6 gap-y-3 border-t border-border pt-4">
      <div className="min-w-0 flex-1 basis-72">
        <h2 id="invite-offer-title" className="text-sm font-medium">Give {bonus} clips, get {bonus} clips</h2>
        <p className="mt-0.5 text-sm text-muted-foreground">
          {earned > 0
            ? `${earned} clips earned from ${data.rewarded} ${data.rewarded === 1 ? 'friend' : 'friends'}. Up to ${monthMax} a month.`
            : `When a friend makes their first clip, you both get ${bonus} extra. Up to ${monthMax} a month.`}
        </p>
      </div>
      <div className="flex items-center gap-1">
        <Button variant="outline" onClick={() => void copy()}>
          {copied ? <Check className="h-4 w-4" aria-hidden="true" /> : <Copy className="h-4 w-4" aria-hidden="true" />}
          {copied ? 'Copied' : 'Copy invite link'}
        </Button>
        {canShare ? (
          <Button variant="ghost" onClick={() => void share()}><Share2 className="h-4 w-4" aria-hidden="true" /> Share</Button>
        ) : (
          <Button asChild variant="ghost">
            <a href={postOnX} target="_blank" rel="noopener noreferrer" onClick={() => trackPlacement(token, REFERRAL_CARD, 'CLICKED')}>
              <Share2 className="h-4 w-4" aria-hidden="true" /> Post on X
            </a>
          </Button>
        )}
        <Button type="button" variant="ghost" size="icon" onClick={dismiss} aria-label="Close the invite offer" className="text-muted-foreground">
          <X className="h-4 w-4" aria-hidden="true" />
        </Button>
      </div>
      <span className="sr-only" aria-live="polite">{copied ? 'Invite link copied' : ''}</span>
    </section>
  );
}
