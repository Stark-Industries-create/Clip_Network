'use client';

import { useAutomationPlan, useWatchingPlan } from '@/components/PlanOffer';
import { capturePendingLinkFromUrl, PENDING_LINK_KEY } from '@/lib/pending-link';
import React, { useEffect, useState } from 'react';
import { useRouter } from 'next/navigation';
import { ArrowRight, CheckCircle2 } from 'lucide-react';
import { BrandMark } from '@/components/brand/BrandMark';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { useAuth } from '@/components/providers/AuthProvider';
import { needsTerms, TermsStep } from '@/components/auth/TermsStep';
import { PlatformIcon } from '@/components/ui/profile-photo';
import { parseChannelLink } from '@/lib/channel-link';
import { ReplayStart, looksLikeReplay } from '@/components/ReplayStart';
import { humanize } from '@/lib/humanize';
import { apiRequest } from '@/lib/saas-types';
import { checkoutHref, takePendingPlan, upgradeHref } from '@/lib/upgrade';
import { cn } from '@/lib/utils';
import { CHANNEL_RIGHTS_NOTE } from '@/lib/upload-recording';
import { PosterTitle } from '@/components/brand/Poster';
import { Checkbox } from '@/components/ui/checkbox';

const DESTINATIONS = [
  { id: 'youtube', platform: 'YOUTUBE_SHORTS', label: 'YouTube Shorts' },
  { id: 'tiktok', platform: 'TIKTOK', label: 'TikTok' },
  { id: 'instagram', platform: 'INSTAGRAM_REELS', label: 'Instagram Reels' },
  { id: 'facebook', platform: 'FACEBOOK_REELS', label: 'Facebook Reels' },
  { id: 'x', platform: 'X', label: 'X' },
] as const;

/** How clips get approved: by a person, by Autopilot after a wait, or by Autopilot at once. */
const APPROVAL = [
  { id: 'manual', hours: null, label: 'I pick the moments', detail: 'You choose which moments become clips.' },
  { id: 'wait', hours: 2, label: 'Autopilot after 2 hours', detail: 'Every moment is clipped. Clips that pass your checks post after 2 hours unless reviewed.' },
  { id: 'now', hours: 0, label: 'Autopilot at once', detail: 'Every moment is clipped. Clips that pass your checks post as soon as they are made.' },
] as const;
type ApprovalId = (typeof APPROVAL)[number]['id'];

/**
 * First run, replay-first for everyone: paste a finished replay and its best clip is made first, with an
 * optional "Also clip this channel's future streams". Free is the plan, the platform comes from the link and
 * the workspace keeps the name given at sign-up; posting and approvals are offered once there is a clip.
 * (A channel-first run left Free workspaces whose newest broadcast is over 2 hours with no clip at all.)
 *
 * "Add a whole channel instead" keeps the earlier two screens: paste the channel to clip, then pick where
 * clips post and who approves them.
 */
export default function OnboardingPage() {
  const router = useRouter();
  const { booting, token, user, workspace, workspaceRole, devVerificationToken, refreshSession, notify } = useAuth();
  const [step, setStep] = useState<1 | 2>(1);
  const [link, setLink] = useState('');
  const [creator, setCreator] = useState<{ id: string; name: string; platform: 'TWITCH' | 'YOUTUBE' | 'KICK' } | null>(null);
  const [connectProvider, setConnectProvider] = useState<string | null>(null);
  // Defaults that keep clips coming without more setup (docs/FUNNEL_PLAN.md): a short Autopilot wait, so
  // someone can still review first, and new streams of the channel clipped as they are found.
  const [approval, setApproval] = useState<ApprovalId>('wait');
  const [showApproval, setShowApproval] = useState(false);
  const [autoClip, setAutoClip] = useState(true);
  const automation = useAutomationPlan();
  const watching = useWatchingPlan();
  const [busy, setBusy] = useState(false);
  // Which posting platforms the site owner has switched on; null while loading.
  const [providerReady, setProviderReady] = useState<Record<string, boolean> | null>(null);
  // Replay-first; "channel" only after "Add a whole channel instead".
  const [variant, setVariant] = useState<'replay' | 'channel'>('replay');

  useEffect(() => {
    if (!booting && !user) router.replace('/login');
    // A client working in an agency's workspace has nothing to set up: it reviews that agency's clips.
    else if (!booting && workspaceRole === 'CLIENT') router.replace('/client');
  }, [booting, user, workspaceRole, router]);

  // A link pasted on the home page before signing up is the one to start with. It is read straight from
  // storage here, in one effect, so nothing depends on a render where it is still empty.
  useEffect(() => {
    capturePendingLinkFromUrl();
    try {
      const pending = window.sessionStorage.getItem(PENDING_LINK_KEY);
      if (pending) {
        setLink(pending);
        // A channel goes straight to the channel steps, with its link filled in.
        if (!looksLikeReplay(pending) && parseChannelLink(pending).kind === 'channel') setVariant('channel');
      }
    } catch { /* storage blocked: the box stays empty */ }
  }, []);

  // A paid plan picked on the pricing page (e.g. via "Sign up with Google"): its checkout comes first.
  useEffect(() => {
    if (!token) return;
    const plan = takePendingPlan();
    if (plan) router.replace(checkoutHref(plan));
  }, [token, router]);

  // Still recorded for the retention report; every new workspace gets the replay-first run.
  useEffect(() => {
    if (!token) return;
    void apiRequest('/api/v1/onboarding/variant', { token }).catch(() => undefined);
  }, [token]);

  useEffect(() => {
    if (!token) return;
    let cancelled = false;
    void apiRequest<{ id: string; ready: boolean }[]>('/api/v1/social-accounts/providers', { token }).then((res) => {
      if (!cancelled) setProviderReady(res.ok && res.json.data ? Object.fromEntries(res.json.data.map((p) => [p.id, p.ready])) : {});
    });
    return () => { cancelled = true; };
  }, [token]);

  if (booting || !user || !workspace || !token) return null;
  if (needsTerms(user, '/onboarding')) return <TermsStep />;

  /** The replay variant: mark setup done (Free, platform from the link) and go straight to its clips. */
  async function startFromReplay(result: { videoId: string; platform: 'TWITCH' | 'YOUTUBE' | 'KICK' }) {
    if (!user?.emailVerified && devVerificationToken) {
      await apiRequest('/api/v1/auth/verify-email', { method: 'POST', body: { token: devVerificationToken } });
    }
    // The clip is already being made, so a failed save does not stop the person: setup is asked again next time.
    const saved = await apiRequest('/api/v1/onboarding/complete', {
      method: 'POST', token,
      body: { workspaceName: workspace?.name || 'My Studio', primaryPlatform: result.platform, selectedPlan: 'FREE' },
    });
    if (!saved.ok) notify('Setup not saved. Your clip is still being made.', 'error');
    try { window.sessionStorage.removeItem(PENDING_LINK_KEY); } catch { /* optional */ }
    await refreshSession();
    router.push(`/replays/${result.videoId}?first=1`);
  }

  async function skipEverything() {
    setBusy(true);
    const saved = await apiRequest('/api/v1/onboarding/complete', {
      method: 'POST', token, body: { workspaceName: workspace?.name || 'My Studio', primaryPlatform: 'TWITCH', selectedPlan: 'FREE' },
    });
    if (!saved.ok) {
      setBusy(false);
      notify('Could not skip setup. Try again.', 'error');
      return;
    }
    await refreshSession();
    router.push('/dashboard');
  }

  if (variant === 'replay') {
    return (
      <div className="flex min-h-screen items-center justify-center bg-background p-4 text-foreground">
        <div className="w-full max-w-xl space-y-6 rounded-lg border border-border bg-card p-6 sm:p-8">
          <div className="flex items-center gap-2.5">
            <BrandMark size={28} motion="once" />
            <span className="font-display text-sm font-semibold">Clip Network</span>
          </div>
          <div>
            <PosterTitle text="Paste a replay to get your first clip" className="text-3xl sm:text-4xl" />
            <p className="mt-1 text-sm text-muted-foreground">
              A finished broadcast from Twitch, YouTube or Kick. Its strongest moment is clipped first.
            </p>
          </div>
          <ReplayStart initialUrl={looksLikeReplay(link) ? link : ''} onSubmitted={startFromReplay}
            onChannel={(channel) => { setLink(channel); setVariant('channel'); }} />
          <div className="flex flex-wrap justify-between gap-2 border-t border-border pt-4 text-xs">
            <button type="button" className="inline-flex min-h-6 items-center text-muted-foreground underline-offset-2 hover:underline pointer-coarse:min-h-11" onClick={() => setVariant('channel')}>
              Add a whole channel instead
            </button>
            <button type="button" className="inline-flex min-h-6 items-center text-muted-foreground underline-offset-2 hover:underline pointer-coarse:min-h-11 disabled:opacity-60" disabled={busy} onClick={() => void skipEverything()}>
              {busy ? 'Saving...' : 'Skip for now'}
            </button>
          </div>
        </div>
      </div>
    );
  }

  const parsed = link.trim() ? parseChannelLink(link) : null;
  const linkHint = !parsed || parsed.kind === 'channel' ? null
    : parsed.kind === 'recording' ? 'That is a single video. Paste the channel link instead, for example twitch.tv/name.'
      : 'Paste a Twitch, YouTube or Kick channel link, for example twitch.tv/name, youtube.com/@name or kick.com/name.';
  const noneReady = providerReady !== null && !Object.values(providerReady).some(Boolean);

  async function addChannel() {
    // Enter can fire again while the channel is being added; one request is enough.
    if (busy) return;
    if (creator) { setStep(2); return; }
    if (!parsed || parsed.kind !== 'channel') return;
    setBusy(true);
    const res = await apiRequest<{ id: string; displayName?: string }>('/api/v1/creators', {
      method: 'POST', token,
      body: {
        handle: parsed.handle, displayName: parsed.handle, platform: parsed.platform, channelUrl: parsed.channelUrl,
        tags: [parsed.handle], requiredTopics: [], bannedKeywords: [], disallowLogos: true, enableSfx: true, spokenLanguage: 'auto',
      },
    });
    setBusy(false);
    // Already in the workspace counts as done: the point is to have it.
    if ((res.ok || res.status === 409) && res.json.data) {
      try { window.sessionStorage.removeItem(PENDING_LINK_KEY); } catch { /* optional */ }
      setCreator({ id: res.json.data.id, name: res.json.data.displayName ?? parsed.handle, platform: parsed.platform });
      setStep(2);
    } else {
      notify(typeof res.json.error === 'string' ? res.json.error : 'Could not add this channel. Check the link and try again.', 'error',
        res.status === 402 ? { label: 'Upgrade', href: upgradeHref(workspace?.planTier) } : undefined);
    }
  }

  async function finish() {
    setBusy(true);
    if (!user?.emailVerified && devVerificationToken) {
      await apiRequest('/api/v1/auth/verify-email', { method: 'POST', body: { token: devVerificationToken } });
    }
    const done = await apiRequest('/api/v1/onboarding/complete', {
      method: 'POST', token,
      body: { workspaceName: workspace?.name || 'My Studio', primaryPlatform: creator?.platform ?? 'TWITCH', selectedPlan: 'FREE' },
    });
    if (!done.ok) {
      setBusy(false);
      notify(typeof done.json.error === 'string' ? done.json.error : 'Could not finish setup. Try again.', 'error');
      return;
    }
    const choice = APPROVAL.find((a) => a.id === approval)!;
    if (automation && choice.hours !== null) {
      // The same switch as the Autopilot button: approve after the wait, and post to every connected account.
      const auto = await apiRequest('/api/v1/workspace/automation', {
        method: 'PATCH', token, body: { autoPublishEnabled: true, autoApproveAfterHours: choice.hours, postToAllAccounts: true },
      });
      if (!auto.ok) notify('Could not turn on Autopilot. Clips wait for your approval until you turn it on from Review.', 'error');
    }
    // Look at the channel now instead of waiting for the next scheduled check (as the dashboard's paste box does).
    if (creator && watching && autoClip) {
      const watch = await apiRequest(`/api/v1/creators/${creator.id}/watch`, { method: 'POST', token, body: { enabled: true } });
      if (!watch.ok) notify('Could not turn on auto-clip. Turn it on from the channel page.', 'error');
    }
    if (creator) void apiRequest('/api/v1/monitor/scan', { method: 'POST', token, body: { creatorId: creator.id } }).catch(() => undefined);
    await refreshSession();
    // A channel just added opens on its own page, where its videos load and the best moments of each are found.
    const next = creator ? `/clips/new/creator/${creator.id}` : '/dashboard';
    if (connectProvider) {
      const res = await apiRequest<{ url: string }>(`/api/v1/social-accounts/direct/${connectProvider}/connect`, { method: 'POST', token });
      if (res.ok && res.json.data?.url) {
        // After the platform's sign-in, Social Accounts finishes the connection and sends the user on.
        try { window.sessionStorage.setItem('clipnetwork.afterConnect', next); } catch { /* optional */ }
        window.location.assign(res.json.data.url);
        return;
      }
      notify('Could not open sign-in. Connect the account from Social accounts.', 'error');
    }
    router.push(next);
  }

  return (
    <div className="flex min-h-screen items-center justify-center bg-background p-4 text-foreground">
      <div className="w-full max-w-xl space-y-6 rounded-lg border border-border bg-card p-6 sm:p-8">
        <div className="flex items-center justify-between">
          <div className="flex items-center gap-2.5">
            <BrandMark size={28} motion="once" />
            <span className="font-display text-sm font-semibold">Set up {workspace.name}</span>
          </div>
          <span className="text-xs text-muted-foreground">Step {step} of 2</span>
        </div>
        {/* Two segments: the first fills as soon as the person is here, so the finish line is one step away. */}
        <div className="grid grid-cols-2 gap-1.5" role="progressbar" aria-valuemin={1} aria-valuemax={2} aria-valuenow={step}
          aria-valuetext={`Step ${step} of 2`} aria-label="Setup progress">
          {[1, 2].map((n) => (
            <span key={n} className={`h-1 rounded-full transition-colors duration-300 motion-reduce:transition-none ${n <= step ? 'bg-foreground/75' : 'bg-secondary'}`} />
          ))}
        </div>

        {step === 1 && (
          <div className="space-y-4">
            <div>
              <PosterTitle text="Which channel should we clip?" className="text-3xl sm:text-4xl" />
              <p className="mt-1 text-sm text-muted-foreground">
                Its newest broadcast is clipped first, then every new one.
              </p>
            </div>
            <div className="space-y-1.5">
              <Label htmlFor="ob-link">Channel link</Label>
              <Input id="ob-link" value={link} onChange={(e) => setLink(e.target.value)} autoFocus
                placeholder="twitch.tv/name, youtube.com/@name or kick.com/name" aria-describedby="ob-link-hint"
                aria-invalid={Boolean(linkHint)} onKeyDown={(e) => { if (e.key === 'Enter') void addChannel(); }} />
              <p id="ob-link-hint" className={cn('text-xs', linkHint ? 'text-destructive' : 'text-muted-foreground')}>
                {linkHint ?? (parsed?.kind === 'channel' ? `${humanize(parsed.platform)} channel: ${parsed.handle}` : 'Twitch, YouTube or Kick.')}
              </p>
              {parsed?.kind === 'channel' && <p className="text-xs text-muted-foreground">{CHANNEL_RIGHTS_NOTE}</p>}
              {parsed?.kind === 'recording' && (
                <Button size="sm" variant="outline" onClick={() => setVariant('replay')}>Clip this replay instead</Button>
              )}
            </div>
            <div className="flex justify-between pt-2">
              <Button variant="ghost" onClick={() => setStep(2)}>Skip for now</Button>
              <Button onClick={() => void addChannel()} pending={busy} disabled={!creator && parsed?.kind !== 'channel'}>
                {busy ? 'Adding…' : creator ? 'Next' : 'Add channel'} {!busy && <ArrowRight className="ml-1.5 h-3.5 w-3.5" aria-hidden />}
              </Button>
            </div>
          </div>
        )}

        {step === 2 && (
          <div className="space-y-5">
            <div>
              <h2 className="font-display text-xl font-semibold">Where should clips post?</h2>
              <p className="mt-1 text-sm text-muted-foreground">
                {creator ? `${creator.name}'s clips post to the account you connect. ` : ''}Add more later in Social accounts.
              </p>
            </div>
            {noneReady ? (
              <p className="rounded-md border border-border bg-background p-3 text-sm text-muted-foreground">
                Posting isn't available yet. You can still make, review and download clips.
              </p>
            ) : (
              <div role="radiogroup" aria-label="Where clips post" className="grid gap-2 sm:grid-cols-3">
                {DESTINATIONS.map(({ id, platform, label }) => {
                  const unavailable = providerReady !== null && !providerReady[id];
                  return (
                    <button key={id} type="button" role="radio" aria-checked={connectProvider === id}
                      disabled={providerReady === null || unavailable}
                      onClick={() => setConnectProvider(connectProvider === id ? null : id)}
                      className={cn('flex flex-col items-center justify-center gap-0.5 rounded-md border px-3 py-2.5 text-xs font-medium transition-colors disabled:cursor-not-allowed',
                        unavailable && 'opacity-60',
                        connectProvider === id ? 'border-foreground bg-foreground/[0.06] text-foreground ring-1 ring-foreground' : 'border-border bg-background hover:border-foreground/40')}>
                      <span className="flex items-center gap-2"><PlatformIcon platform={platform} className="h-4 w-4" /> {label}</span>
                      {unavailable && <span className="text-xs font-normal text-muted-foreground">Not set up yet</span>}
                    </button>
                  );
                })}
              </div>
            )}
            {/* One decision at a time: the approval choice starts folded to its safe default ("you approve each
                clip") and opens only for people who want to change it. */}
            {!automation ? (
              <p className="text-sm text-muted-foreground">You pick the moments and approve every clip before it posts.</p>
            ) : !showApproval ? (
              <div className="flex items-start justify-between gap-3 rounded-md border border-border bg-background p-3 text-sm">
                <span className="min-w-0">
                  <span className="font-medium">Who approves clips: </span>{APPROVAL.find((a) => a.id === approval)!.label}
                  <span className="block text-xs text-muted-foreground">{APPROVAL.find((a) => a.id === approval)!.detail}</span>
                </span>
                <Button size="sm" variant="ghost" className="shrink-0" aria-expanded={false} onClick={() => setShowApproval(true)}>Change</Button>
              </div>
            ) : (
            <fieldset className="space-y-2">
              <legend className="mb-1 text-sm font-medium">Who approves clips?</legend>
              {APPROVAL.map((option) => (
                <label key={option.id} className={cn('flex cursor-pointer gap-3 rounded-md border p-3 text-sm',
                  approval === option.id ? 'border-foreground bg-foreground/[0.04] ring-1 ring-foreground' : 'border-border bg-background hover:border-foreground/40')}>
                  <input type="radio" name="approval" className="mt-1" checked={approval === option.id} onChange={() => setApproval(option.id)} />
                  <span>
                    <span className="font-medium">{option.label}</span>
                    <span className="block text-xs text-muted-foreground">{option.detail}</span>
                  </span>
                </label>
              ))}
              <p className="text-xs text-muted-foreground">Flagged clips always wait for you. Change this in Review.</p>
            </fieldset>
            )}
            {creator && watching && (
              <label className="flex cursor-pointer gap-3 rounded-md border border-border bg-background p-3 text-sm">
                <Checkbox className="mt-1" checked={autoClip} onChange={(e) => setAutoClip(e.target.checked)} />
                <span>
                  <span className="font-medium">Clip new streams automatically</span>
                  <span className="block text-xs text-muted-foreground">Clips each new broadcast on {creator.name}. Turn it off on the channel page.</span>
                </span>
              </label>
            )}
            <div className="flex justify-between pt-2">
              <Button variant="ghost" onClick={() => setStep(1)}>Back</Button>
              <Button onClick={() => void finish()} pending={busy}>
                {busy ? 'Finishing…' : connectProvider ? 'Finish and connect account' : 'Finish'}
              </Button>
            </div>
            {creator && (
              <p className="flex items-center gap-2 text-xs text-muted-foreground">
                <CheckCircle2 className="h-3.5 w-3.5 text-success" aria-hidden="true" /> {creator.name} added.
              </p>
            )}
          </div>
        )}
      </div>
    </div>
  );
}
