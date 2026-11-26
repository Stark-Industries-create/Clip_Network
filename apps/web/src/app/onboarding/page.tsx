'use client';

import React, { useEffect, useState } from 'react';
import { useRouter } from 'next/navigation';
import { ArrowRight, CheckCircle2, Clapperboard, Radio, Rocket } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Switch } from '@/components/ui/switch';
import { useAuth } from '@/components/providers/AuthProvider';
import { PlatformIcon } from '@/components/ui/profile-photo';
import { apiRequest, describeChannelScan, type ChannelScanResult } from '@/lib/saas-types';

const DESTINATIONS = [
  { id: 'youtube', platform: 'YOUTUBE_SHORTS', label: 'YouTube' },
  { id: 'tiktok', platform: 'TIKTOK', label: 'TikTok' },
  { id: 'instagram', platform: 'INSTAGRAM_REELS', label: 'Instagram' },
  { id: 'facebook', platform: 'FACEBOOK_REELS', label: 'Facebook' },
  { id: 'x', platform: 'X', label: 'X' },
] as const;

const SOURCE_PLATFORMS = [
  { id: 'TWITCH', label: 'Twitch' },
  { id: 'YOUTUBE', label: 'YouTube' },
  { id: 'KICK', label: 'Kick' },
] as const;

// Same rule the server enforces for creator handles.
const HANDLE_PATTERN = /^@?[A-Za-z0-9_.-]{2,60}$/;
const HANDLE_HINT = 'Use the channel name from its URL, letters, numbers, _ . - only.';

export default function OnboardingPage() {
  const router = useRouter();
  const { booting, token, user, workspace, devVerificationToken, refreshSession, notify } = useAuth();
  const [step, setStep] = useState(1);
  const [wsName, setWsName] = useState('');
  const [primaryPlatform, setPrimaryPlatform] = useState<'TWITCH' | 'YOUTUBE' | 'KICK'>('TWITCH');

  // Step 3: Creator channel
  const [creatorHandle, setCreatorHandle] = useState('');
  const [creatorName, setCreatorName] = useState('');
  const [creatorTopics, setCreatorTopics] = useState('');
  const [creatorLanguage, setCreatorLanguage] = useState('auto');
  const [createdCreatorId, setCreatedCreatorId] = useState<string | null>(null);

  // Step 4: Posting account
  // The destination to sign in to after setup; null connects one later in Social Accounts.
  const [connectProvider, setConnectProvider] = useState<string | null>(null);
  // Off by default: clips wait in the approval queue until the workspace chooses automatic posting.
  const [autoPublish, setAutoPublish] = useState(false);

  const [runInitialScan, setRunInitialScan] = useState(true);
  const [busy, setBusy] = useState(false);
  // Which posting platforms the site owner has switched on; null while loading.
  const [providerReady, setProviderReady] = useState<Record<string, boolean> | null>(null);

  useEffect(() => {
    if (!booting && !user) router.replace('/login');
    if (workspace && !wsName) setWsName(workspace.name);
  }, [booting, user, workspace, wsName, router]);

  useEffect(() => {
    if (!token) return;
    let cancelled = false;
    void apiRequest<{ id: string; ready: boolean }[]>('/api/v1/social-accounts/providers', { token }).then((res) => {
      if (cancelled) return;
      setProviderReady(res.ok && res.json.data ? Object.fromEntries(res.json.data.map((p) => [p.id, p.ready])) : {});
    });
    return () => {
      cancelled = true;
    };
  }, [token]);

  if (booting || !user || !workspace || !token) return null;

  const handleInvalid = creatorHandle.trim().length > 0 && !HANDLE_PATTERN.test(creatorHandle.trim());

  async function handleAddFirstCreator() {
    // Going Back and Continue again must not create the creator a second time.
    if (createdCreatorId) {
      setStep(4);
      return;
    }
    const handle = creatorHandle.trim().replace(/^@/, '');
    if (!handle || !creatorName.trim()) {
      notify('Enter a channel name and display name, or choose Skip.', 'error');
      return;
    }
    if (!HANDLE_PATTERN.test(creatorHandle.trim())) {
      notify(HANDLE_HINT, 'error');
      return;
    }
    setBusy(true);
    const res = await apiRequest<{ id: string }>('/api/v1/creators', {
      method: 'POST',
      token,
      body: {
        handle,
        displayName: creatorName.trim(),
        platform: primaryPlatform,
        channelUrl:
          primaryPlatform === 'YOUTUBE'
            ? `https://www.youtube.com/@${encodeURIComponent(handle)}`
            : primaryPlatform === 'KICK'
              ? `https://kick.com/${handle}`
              : `https://www.twitch.tv/${handle}`,
        tags: [handle],
        requiredTopics: creatorTopics.split(',').map((s) => s.trim()).filter(Boolean),
        bannedKeywords: [],
        disallowLogos: true,
        enableSfx: true,
        spokenLanguage: creatorLanguage,
      },
    });
    setBusy(false);
    if (res.status === 409 && res.json.data) {
      setCreatedCreatorId(res.json.data.id);
      notify(`${creatorName} is already in this workspace.`, 'info');
      setStep(4);
    } else if (res.ok && res.json.data) {
      setCreatedCreatorId(res.json.data.id);
      notify(`${creatorName} added. We'll watch the channel for new videos and clip them for you.`, 'success');
      setStep(4);
    } else {
      notify(typeof res.json.error === 'string' ? res.json.error : 'We couldn’t add this creator. Check the channel name and try again.', 'error');
    }
  }

  async function handleChooseDestination() {
    // Automatic posting needs the workspace opt-in too; the switch here means both.
    if (autoPublish) {
      setBusy(true);
      const res = await apiRequest('/api/v1/workspace/automation', { method: 'PATCH', token, body: { autoPublishEnabled: true } });
      setBusy(false);
      if (!res.ok) {
        setAutoPublish(false);
        notify('We couldn’t turn on automatic posting. Clips will wait for your approval; you can turn it on later in Settings.', 'error');
      }
    }
    setStep(5);
  }

  /** Sends the user to the platform's own sign-in page; it returns to Social Accounts to finish. */
  async function startConnect(provider: string) {
    const res = await apiRequest<{ url: string }>(`/api/v1/social-accounts/direct/${provider}/connect`, { method: 'POST', token });
    if (!res.ok || !res.json.data?.url) {
      const label = DESTINATIONS.find((d) => d.id === provider)?.label ?? 'This platform';
      notify(`${label} isn't available yet. You can connect it later in Social Accounts.`, 'error');
      return false;
    }
    if (createdCreatorId) {
      // Social Accounts routes this creator's clips to the new account once it connects.
      try { window.sessionStorage.setItem('clipnetwork.routeCreatorId', createdCreatorId); } catch { /* optional */ }
    }
    window.location.assign(res.json.data.url);
    return true;
  }

  async function handleComplete() {
    setBusy(true);
    if (!user?.emailVerified && devVerificationToken) {
      const verify = await apiRequest('/api/v1/auth/verify-email', {
        method: 'POST',
        body: { token: devVerificationToken },
      });
      if (!verify.ok) {
        notify('We couldn’t confirm your email yet. Use the link in your inbox to verify it.', 'error');
      }
    }
    const res = await apiRequest('/api/v1/onboarding/complete', {
      method: 'POST',
      token,
      body: {
        workspaceName: wsName.trim() || workspace?.name || 'My Studio',
        primaryPlatform,
        selectedPlan: 'FREE',
      },
    });

    if (res.ok) {
      await refreshSession();
      notify('Your workspace is ready.', 'success');
      if (runInitialScan && createdCreatorId) {
        const scan = await apiRequest<ChannelScanResult>('/api/v1/monitor/scan', {
          method: 'POST',
          token,
          body: { creatorId: createdCreatorId },
        });
        if (!scan.ok || !scan.json.data) {
          notify('We couldn’t check the channel for new videos. Try again from the dashboard.', 'error');
        } else {
          notify(describeChannelScan(scan.json.data), scan.json.data.creatorsScanned ? 'success' : 'error');
        }
      }
      if (connectProvider && await startConnect(connectProvider)) return;
      router.push('/dashboard');
    } else {
      notify(typeof res.json.error === 'string' ? res.json.error : 'We couldn’t finish setting up your workspace. Check your connection and try again.', 'error');
    }
    setBusy(false);
  }

  const visibleStep = step === 1 ? 1 : step - 1;

  return (
    <div className="min-h-screen bg-background text-foreground flex items-center justify-center p-4">
      <div className="w-full max-w-xl rounded-lg border border-border bg-card p-6 sm:p-8 space-y-6">
        <div className="flex items-center justify-between">
          <div className="flex items-center gap-2.5">
            <div className="flex h-7 w-7 items-center justify-center rounded-md bg-primary text-primary-foreground">
              <Clapperboard className="h-3.5 w-3.5" />
            </div>
            <span className="font-display text-sm font-semibold">Clip Network setup</span>
          </div>
          <span className="font-mono text-xs text-muted-foreground">Step {visibleStep} / 4</span>
        </div>

        <div className="grid grid-cols-4 gap-1.5" role="progressbar" aria-valuemin={1} aria-valuemax={4} aria-valuenow={visibleStep}
          aria-label="Onboarding progress">
          {[1, 2, 3, 4].map((s) => (
            <div key={s} className={`h-1 rounded-full ${s <= visibleStep ? 'bg-primary' : 'bg-secondary'}`} />
          ))}
        </div>

        {step === 1 && (
          <div className="space-y-4">
            <div>
              <h1 className="font-display text-xl font-semibold">Welcome, {user.name}</h1>
              <p className="text-xs text-muted-foreground mt-1">
                Name your workspace and choose where the creator you clip streams most.
              </p>
            </div>
            <div className="space-y-1.5">
              <Label>Workspace Name</Label>
              <Input value={wsName} onChange={(e) => setWsName(e.target.value)} />
            </div>
            <div className="space-y-1.5">
              <Label>Main streaming platform</Label>
              <div className="grid grid-cols-3 gap-2">
                {SOURCE_PLATFORMS.map(({ id, label }) => (
                  <Button
                    key={id}
                    type="button"
                    size="sm"
                    variant={primaryPlatform === id ? 'default' : 'outline'}
                    onClick={() => setPrimaryPlatform(id)}
                  >
                    {label}
                  </Button>
                ))}
              </div>
            </div>
            <div className="flex justify-end pt-2">
              <Button onClick={() => setStep(3)}>
                Continue <ArrowRight className="ml-1.5 h-3.5 w-3.5" />
              </Button>
            </div>
          </div>
        )}

        {step === 3 && (
          <div className="space-y-4">
            <div>
              <h2 className="font-display text-xl font-semibold">Add a creator channel to clip</h2>
              <p className="text-xs text-muted-foreground mt-1">
                Clip Network watches this channel for new videos and starts clipping them automatically.
              </p>
            </div>
            <div className="grid gap-3 sm:grid-cols-2">
              <div className="space-y-1">
                <Label htmlFor="ob-handle">Channel name</Label>
                <Input
                  id="ob-handle"
                  placeholder="yourchannel"
                  value={creatorHandle}
                  onChange={(e) => setCreatorHandle(e.target.value)}
                  aria-invalid={handleInvalid}
                  aria-describedby="ob-handle-hint"
                />
                <p id="ob-handle-hint" className={`text-[11px] ${handleInvalid ? 'text-destructive' : 'text-muted-foreground'}`}>
                  {HANDLE_HINT}
                </p>
              </div>
              <div className="space-y-1">
                <Label htmlFor="ob-name">Display Name</Label>
                <Input id="ob-name" placeholder="Your Creator" value={creatorName} onChange={(e) => setCreatorName(e.target.value)} />
              </div>
            </div>
            <div className="grid gap-3 sm:grid-cols-2">
              <div className="space-y-1">
                <Label>Required Campaign Topics (comma-separated)</Label>
                <Input value={creatorTopics} onChange={(e) => setCreatorTopics(e.target.value)} />
              </div>
              <div className="space-y-1">
                <Label>Spoken Language</Label>
                <select
                  className="h-10 w-full rounded-md border border-input bg-background px-3 text-xs"
                  value={creatorLanguage}
                  onChange={(e) => setCreatorLanguage(e.target.value)}
                >
                  <option value="auto">Detect automatically</option>
                  <option value="en">English</option>
                  <option value="ne">Nepali (नेपाली)</option>
                  <option value="hi">Hindi (हिन्दी)</option>
                </select>
              </div>
            </div>
            <div className="flex justify-between pt-2">
              <Button variant="ghost" onClick={() => setStep(1)}>Back</Button>
              <div className="flex gap-2">
                <Button variant="outline" onClick={() => setStep(4)}>Skip</Button>
                <Button onClick={handleAddFirstCreator} disabled={busy || handleInvalid}>
                  {busy ? 'Adding...' : createdCreatorId ? 'Continue' : 'Add Channel & Continue'}
                </Button>
              </div>
            </div>
          </div>
        )}

        {step === 4 && (
          <div className="space-y-4">
            <div>
              <h2 className="font-display text-xl font-semibold">Where should clips be posted?</h2>
              <p className="text-xs text-muted-foreground mt-1">
                Pick a platform. After setup you sign in on that platform to connect the account, and clips from{' '}
                {creatorName || 'your creator'} are routed to it. You can add more in Social Accounts at any time.
              </p>
            </div>
            <div role="radiogroup" aria-label="Destination platform" className="grid gap-2 sm:grid-cols-3">
              {DESTINATIONS.map(({ id, platform, label }) => {
                const unavailable = providerReady !== null && !providerReady[id];
                return (
                  <button key={id} type="button" role="radio" aria-checked={connectProvider === id}
                    disabled={providerReady === null || unavailable}
                    onClick={() => setConnectProvider(connectProvider === id ? null : id)}
                    className={`flex flex-col items-center justify-center gap-0.5 rounded-md border px-3 py-2.5 text-xs font-medium transition-colors disabled:cursor-not-allowed ${
                      unavailable ? 'opacity-60' : ''} ${
                      connectProvider === id ? 'border-primary bg-primary/10 text-primary' : 'border-border bg-background hover:border-primary/50'}`}>
                    <span className="flex items-center gap-2"><PlatformIcon platform={platform} className="h-4 w-4" /> {label}</span>
                    {unavailable && <span className="text-[10px] font-normal text-muted-foreground">Coming soon</span>}
                  </button>
                );
              })}
            </div>
            <label className="flex items-center justify-between rounded-md border border-border bg-background p-3 text-xs">
              <div>
                <div className="font-medium">Post clips that pass your checks automatically</div>
                <div className="text-[11px] text-muted-foreground">
                  Off: every clip waits in your approval queue. You can change this later in Settings.
                </div>
              </div>
              <Switch checked={autoPublish} onCheckedChange={setAutoPublish} />
            </label>
            <div className="flex justify-between pt-2">
              <Button variant="ghost" onClick={() => setStep(3)}>Back</Button>
              <div className="flex gap-2">
                <Button variant="outline" onClick={() => { setConnectProvider(null); setStep(5); }}>Skip</Button>
                <Button onClick={() => void handleChooseDestination()} disabled={busy}>Continue</Button>
              </div>
            </div>
          </div>
        )}

        {step === 5 && (
          <div className="space-y-4">
            <div className="flex items-start gap-3 rounded-md border border-border bg-background p-4">
              <CheckCircle2 className="h-5 w-5 text-primary shrink-0 mt-0.5" />
              <div className="space-y-1 text-xs">
                <div className="font-semibold text-foreground">You&apos;re all set</div>
                <p className="text-muted-foreground">
                  {connectProvider
                    ? `Workspace "${wsName}" is ready. Next you sign in to ${DESTINATIONS.find((d) => d.id === connectProvider)?.label} to connect the account clips are posted to.`
                    : `Workspace "${wsName}" is ready on the Free plan. Connect a posting account any time in Social Accounts.`}
                </p>
              </div>
            </div>

            {createdCreatorId && primaryPlatform === 'YOUTUBE' && (
              <label className="flex items-center justify-between rounded-md border border-primary/40 bg-primary/5 p-3 text-xs">
                <div className="flex items-center gap-2">
                  <Radio className="h-4 w-4 text-primary" />
                  <span>Scan this channel for new uploads</span>
                </div>
                <Switch checked={runInitialScan} onCheckedChange={setRunInitialScan} />
              </label>
            )}

            <div className="flex justify-between pt-2">
              <Button variant="ghost" onClick={() => setStep(4)}>Back</Button>
              <Button onClick={handleComplete} disabled={busy}>
                <Rocket className="mr-1.5 h-4 w-4" />
                {busy ? 'Setting up…' : connectProvider ? 'Finish and connect account' : 'Go to dashboard'}

              </Button>
            </div>
          </div>
        )}
      </div>
    </div>
  );
}
