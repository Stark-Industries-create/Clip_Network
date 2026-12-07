'use client';

import React, { useCallback, useEffect, useMemo, useState } from 'react';
import { useRouter } from 'next/navigation';
import { Check, LogOut, MessageSquare, Play, X } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Select } from '@/components/ui/select';
import { StatusBadge } from '@/components/ui/status-badge';
import { PosterTitle, Timecode } from '@/components/brand/Poster';
import { useAuth } from '@/components/providers/AuthProvider';
import { apiRequest } from '@/lib/saas-types';
import { activeWorkspaceId } from '@/lib/active-workspace';

interface ClientCampaign { id: string; name: string; brand: string; status: string }
interface ClientClip {
  id: string;
  title: string;
  durationSec: number;
  approvalStatus: string;
  createdAt: string;
  thumbnailUrl: string | null;
  campaigns: { id: string; status: string; score: number }[];
  /** False when the clip is also in a campaign the client does not have: the agency decides it. */
  canDecide: boolean;
}
interface ReviewData { workspace: { name: string }; campaigns: ClientCampaign[]; clips: ClientClip[] }

const WAITING = ['AWAITING_APPROVAL', 'NEEDS_REVIEW'];
const DECISION_LABEL: Record<string, string> = {
  APPROVED: 'Approved', REJECTED: 'Rejected', DRAFT: 'Changes asked for',
};

function timecode(sec: number) {
  const s = Math.max(0, Math.round(sec));
  return `${String(Math.floor(s / 60)).padStart(2, '0')}:${String(s % 60).padStart(2, '0')}`;
}

/**
 * The one page an agency's client has: the clips of the campaigns the agency assigned to it, to watch and
 * approve, reject or send back with a note. The API refuses this person every other page's data.
 */
export default function ClientReviewPage() {
  const router = useRouter();
  const { booting, token, user, workspaceRole, workspaces, switchWorkspace, logout, notify } = useAuth();
  const [data, setData] = useState<ReviewData | null>(null);
  const [loadState, setLoadState] = useState<'loading' | 'ready' | 'error'>('loading');
  const [campaignFilter, setCampaignFilter] = useState('ALL');

  useEffect(() => {
    if (booting) return;
    if (!user) router.replace('/login');
    else if (workspaceRole && workspaceRole !== 'CLIENT') router.replace('/dashboard');
  }, [booting, user, workspaceRole, router]);

  const load = useCallback(async () => {
    if (!token || workspaceRole !== 'CLIENT') return;
    const res = await apiRequest<ReviewData>('/api/v1/client/review', { token });
    if (res.ok && res.json.data) {
      setData(res.json.data);
      setLoadState('ready');
    } else {
      setLoadState('error');
    }
  }, [token, workspaceRole]);

  useEffect(() => { void load(); }, [load]);

  const campaignName = useMemo(() => new Map((data?.campaigns ?? []).map((c) => [c.id, c.name])), [data]);
  const shown = useMemo(
    () => (data?.clips ?? []).filter((c) => campaignFilter === 'ALL' || c.campaigns.some((k) => k.id === campaignFilter)),
    [data, campaignFilter],
  );
  const waiting = shown.filter((c) => WAITING.includes(c.approvalStatus));
  const decided = shown.filter((c) => !WAITING.includes(c.approvalStatus));

  async function signOut() {
    await logout();
    router.replace('/login');
  }

  if (booting || !user || workspaceRole !== 'CLIENT') {
    return (
      <div className="flex min-h-screen items-center justify-center bg-background text-foreground">
        <span className="text-xs text-muted-foreground">Loading your clips…</span>
      </div>
    );
  }

  return (
    <div className="min-h-screen bg-background text-foreground">
      <title>Clips to review · Clip Network</title>
      <header className="sticky top-0 z-30 border-b border-border bg-background/85 backdrop-blur-md">
        <div className="mx-auto flex h-14 max-w-[1100px] items-center justify-between gap-3 px-4 sm:px-8">
          <div className="min-w-0">
            <div className="truncate font-display text-sm font-semibold">{data?.workspace.name || 'Clip Network'}</div>
            <div className="truncate font-mono text-[11px] text-muted-foreground">Client review · {user.email}</div>
          </div>
          <div className="flex shrink-0 items-center gap-2">
            {workspaces.length > 1 && (
              <Select
                aria-label="Workspace"
                className="h-8 max-w-44 rounded border border-input bg-background px-2 text-[11px]"
                value={activeWorkspaceId() ?? ''}
                onChange={(e) => switchWorkspace(e.target.value)}
              >
                {workspaces.map((w) => <option key={w.id} value={w.id}>{w.name}</option>)}
              </Select>
            )}
            <Button size="sm" variant="ghost" onClick={() => void signOut()}>
              <LogOut className="mr-1.5 h-3.5 w-3.5" aria-hidden /> Sign out
            </Button>
          </div>
        </div>
      </header>

      <main className="mx-auto w-full max-w-[1100px] px-4 py-6 sm:px-8">
        <div className="mb-6 space-y-1.5">
          <PosterTitle text="Clips to review" className="text-[26px] sm:text-[30px]" />
          <p className="max-w-2xl text-sm leading-relaxed text-muted-foreground">
            Watch each clip made for your campaigns. Approve it to let it post, or send it back with a note.
          </p>
        </div>

        {loadState === 'error' && (
          <div role="alert" className="flex items-center gap-3 text-sm">
            <span>Could not load your clips.</span>
            <Button size="sm" variant="outline" onClick={() => void load()}>Retry</Button>
          </div>
        )}
        {loadState === 'loading' && <p role="status" className="text-sm text-muted-foreground">Loading your clips…</p>}

        {data && (
          <>
            {data.campaigns.length === 0 ? (
              <p className="rounded-md border border-border bg-card/60 p-5 text-sm text-muted-foreground">
                No campaigns are shared with you yet. Ask your contact at {data.workspace.name || 'the agency'} to add you to one.
              </p>
            ) : (
              <div className="mb-5 flex flex-wrap items-center gap-2" role="group" aria-label="Campaign">
                {[{ id: 'ALL', name: 'All campaigns' }, ...data.campaigns].map((c) => (
                  <button
                    key={c.id}
                    type="button"
                    aria-pressed={campaignFilter === c.id}
                    onClick={() => setCampaignFilter(c.id)}
                    className={`rounded-md border px-3 py-1.5 text-xs transition-colors duration-150 ease-out motion-reduce:transition-none focus-visible:outline-hidden focus-visible:ring-2 focus-visible:ring-ring ${
                      campaignFilter === c.id ? 'border-foreground bg-foreground text-background' : 'border-border text-muted-foreground hover:text-foreground'
                    }`}
                  >
                    {c.name}
                  </button>
                ))}
              </div>
            )}

            {data.campaigns.length > 0 && (
              <section aria-labelledby="waiting-heading" className="mb-8">
                <div className="mb-3 flex items-center gap-3">
                  <Timecode code={String(waiting.length).padStart(2, '0')} label="waiting" />
                  <h2 id="waiting-heading" className="font-display text-sm font-semibold">Waiting for you</h2>
                </div>
                {waiting.length === 0 ? (
                  <p className="text-sm text-muted-foreground">Nothing to review right now. New clips show up here as soon as they are ready.</p>
                ) : (
                  <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-3">
                    {waiting.map((clip) => (
                      <ClipCard key={clip.id} clip={clip} campaignName={campaignName} onDecided={load} notify={notify} />
                    ))}
                  </div>
                )}
              </section>
            )}

            {decided.length > 0 && (
              <section aria-labelledby="decided-heading">
                <h2 id="decided-heading" className="mb-3 font-display text-sm font-semibold">Already decided</h2>
                <div className="divide-y divide-border overflow-hidden rounded-md border border-border bg-card/60">
                  {decided.map((clip) => (
                    <div key={clip.id} className="flex flex-wrap items-center justify-between gap-2 px-4 py-3 text-xs">
                      <div className="min-w-0">
                        <div className="truncate font-medium">{clip.title}</div>
                        <div className="text-muted-foreground">{clip.campaigns.map((k) => campaignName.get(k.id)).filter(Boolean).join(', ')}</div>
                      </div>
                      <StatusBadge status={clip.approvalStatus === 'DRAFT' ? 'CHANGES_REQUESTED' : clip.approvalStatus}>
                        {DECISION_LABEL[clip.approvalStatus] ?? 'Decided'}
                      </StatusBadge>
                    </div>
                  ))}
                </div>
              </section>
            )}
          </>
        )}
      </main>
    </div>
  );
}

function ClipCard({ clip, campaignName, onDecided, notify }: {
  clip: ClientClip;
  campaignName: Map<string, string>;
  onDecided: () => Promise<void>;
  notify: (message: string, tone?: 'info' | 'success' | 'error') => void;
}) {
  const { token } = useAuth();
  const [videoUrl, setVideoUrl] = useState<string | null>(null);
  const [videoState, setVideoState] = useState<'idle' | 'loading' | 'missing'>('idle');
  const [notes, setNotes] = useState('');
  const [busy, setBusy] = useState<string | null>(null);

  async function play() {
    setVideoState('loading');
    const res = await apiRequest<{ signedUrl: string | null }>(`/api/v1/client/clips/${clip.id}/media-url`, { token });
    if (res.ok && res.json.data?.signedUrl) {
      setVideoUrl(res.json.data.signedUrl);
      setVideoState('idle');
    } else {
      setVideoState('missing');
    }
  }

  async function decide(decision: 'APPROVED' | 'REJECTED' | 'CHANGES_REQUESTED') {
    if (decision !== 'APPROVED' && !notes.trim()) {
      notify('Add a note so the team knows what to change.', 'error');
      return;
    }
    setBusy(decision);
    const res = await apiRequest(`/api/v1/client/clips/${clip.id}/decision`, {
      method: 'POST', token, body: { decision, ...(notes.trim() ? { notes: notes.trim() } : {}) },
    });
    setBusy(null);
    if (res.ok) {
      notify(decision === 'APPROVED' ? 'Approved.' : 'Sent back to the team with your note.', 'success');
      await onDecided();
    } else {
      notify(typeof res.json.error === 'string' ? res.json.error : 'Could not save your decision. Try again.', 'error');
    }
  }

  const noteId = `note-${clip.id}`;
  return (
    <article className="flex flex-col overflow-hidden rounded-md border border-border bg-card/60">
      <div className="relative aspect-[9/16] max-h-[420px] w-full bg-black">
        {videoUrl ? (
          // The clip's captions are burned into the video.
          <video src={videoUrl} controls autoPlay playsInline className="h-full w-full object-contain" />
        ) : (
          <button
            type="button"
            onClick={() => void play()}
            disabled={videoState === 'loading'}
            className="group absolute inset-0 flex items-center justify-center focus-visible:outline-hidden focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring"
            aria-label={`Play ${clip.title}`}
          >
            {clip.thumbnailUrl && (
              // eslint-disable-next-line @next/next/no-img-element -- short-lived signed link
              <img src={clip.thumbnailUrl} alt="" className="absolute inset-0 h-full w-full object-cover opacity-80" />
            )}
            <span className="relative flex h-12 w-12 items-center justify-center rounded-full bg-background/90 text-foreground transition-transform duration-150 ease-out motion-reduce:transition-none group-hover:scale-105">
              <Play className="h-5 w-5" aria-hidden />
            </span>
            {videoState === 'missing' && (
              <span className="absolute bottom-3 left-3 right-3 rounded bg-background/90 px-2 py-1 text-[11px]">The video is not available yet.</span>
            )}
          </button>
        )}
        <span className="pointer-events-none absolute right-2 top-2 rounded bg-background/90 px-1.5 py-0.5 font-mono text-[11px]">{timecode(clip.durationSec)}</span>
      </div>
      <div className="flex flex-1 flex-col gap-3 p-4">
        <div>
          <h3 className="font-medium leading-snug">{clip.title}</h3>
          <div className="mt-1 text-xs text-muted-foreground">
            {clip.campaigns.map((k) => campaignName.get(k.id)).filter(Boolean).join(', ')}
          </div>
        </div>
        {!clip.canDecide ? (
          <p className="mt-auto rounded-md border border-border bg-background/40 px-3 py-2 text-xs text-muted-foreground">
            This clip is also part of another campaign, so the agency decides it.
          </p>
        ) : (<>
        <div className="space-y-1 text-xs">
          <label htmlFor={noteId} className="text-muted-foreground">Note for the team (needed to send it back)</label>
          <textarea
            id={noteId}
            value={notes}
            onChange={(e) => setNotes(e.target.value)}
            maxLength={500}
            rows={2}
            className="w-full resize-none rounded-md border border-input bg-background px-2.5 py-2 text-xs focus-visible:outline-hidden focus-visible:ring-2 focus-visible:ring-ring"
          />
        </div>
        <div className="mt-auto flex flex-wrap gap-2">
          <Button size="sm" disabled={busy !== null} onClick={() => void decide('APPROVED')}>
            <Check className="mr-1.5 h-3.5 w-3.5" aria-hidden /> {busy === 'APPROVED' ? 'Approving…' : 'Approve'}
          </Button>
          <Button size="sm" variant="outline" disabled={busy !== null} onClick={() => void decide('CHANGES_REQUESTED')}>
            <MessageSquare className="mr-1.5 h-3.5 w-3.5" aria-hidden /> Ask for changes
          </Button>
          <Button size="sm" variant="ghost" disabled={busy !== null} onClick={() => void decide('REJECTED')}>
            <X className="mr-1.5 h-3.5 w-3.5" aria-hidden /> Reject
          </Button>
        </div>
        </>)}
      </div>
    </article>
  );
}
