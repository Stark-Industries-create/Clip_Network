'use client';

import React, { Suspense, useCallback, useEffect, useRef, useState } from 'react';
import Link from 'next/link';
import { useRouter, useSearchParams } from 'next/navigation';
import { Loader2, Upload } from 'lucide-react';
import { AppShell } from '@/components/layout/AppShell';
import { ClipsTabs } from '@/components/layout/PublishTabs';
import { useAuth } from '@/components/providers/AuthProvider';
import { LibraryStatusBar, type LibraryCreator, type LibraryUsage } from '@/components/library/LibraryStatusBar';
import { ProjectCard, ProjectCardSkeleton, type LibraryRecording } from '@/components/library/ProjectCard';
import { UploadSetup } from '@/components/library/UploadSetup';
import { PageDrop, UploadDropzone } from '@/components/library/UploadDropzone';
import { useRecordings } from '@/components/library/useRecordings';
import { Button } from '@/components/ui/button';
import { EmptyState, type EmptyAction } from '@/components/ui/empty-state';
import { Select } from '@/components/ui/select';
import { SkeletonRegion } from '@/components/ui/skeleton';
import { friendlyError } from '@/lib/humanize';
import { liveFirst, RECORDING_TABS, tabFrom, type Listed, type RecordingTab } from '@/lib/recording-progress';
import { apiRequest } from '@/lib/saas-types';
import { upgradeHref } from '@/lib/upgrade';
import { fileTitle, finishUpload, startUpload, UPLOAD_ACCEPT, UPLOAD_RIGHTS_NOTE, UploadError, type StartedUpload, type UploadChoices } from '@/lib/upload-recording';
import { rememberStarted } from '@/lib/just-started';

const TAB_NAME: Record<RecordingTab, string> = { pick: 'Ready to pick', working: 'In progress', done: 'Done' };
const EMPTY: Record<RecordingTab, { title: string; description: string }> = {
  pick: { title: 'No moments to pick', description: 'Checked recordings wait here.' },
  working: { title: 'Nothing in progress', description: 'Recordings being checked or clipped show here.' },
  done: { title: 'Nothing done yet', description: 'Recordings move here once they are clipped or left out.' },
};
const GRID = 'grid grid-cols-1 gap-4 sm:grid-cols-2 lg:grid-cols-3 2xl:grid-cols-4 min-[112.5rem]:grid-cols-5';

// useSearchParams needs a Suspense boundary for the static build.
export default function SourcesPage() {
  return <Suspense fallback={null}><Recordings /></Suspense>;
}

/**
 * Every recording, in the three places it can be for the person: it has moments to pick, it is being worked on, or
 * it is done. Opens on the first of those with something in it.
 */
function Recordings() {
  const { token, workspace, permissions, notify } = useAuth();
  const router = useRouter();
  const params = useSearchParams();
  const tab = tabFrom(params.get('tab'));
  const creatorId = params.get('creator') ?? '';
  const [creators, setCreators] = useState<LibraryCreator[]>([]);
  const [usage, setUsage] = useState<LibraryUsage | null>(null);
  // Share of the video sent so far (0-100), or null when no upload is running.
  const [uploadStyle, setUploadStyle] = useState(params.get('style') ?? '');
  const [progress, setProgress] = useState<number | null>(null);
  const [confirming, setConfirming] = useState<string | null>(null);
  const [saving, setSaving] = useState<ReadonlySet<string>>(new Set());
  // What a screen reader hears after a card changed.
  const [said, setSaid] = useState('');
  const fileInput = useRef<HTMLInputElement>(null);
  const uploading = progress !== null;
  const canReview = permissions.includes('clip.review');
  // Uploading, starting and skipping recordings is for members and up, the only roles that can both review and edit.
  const canClip = canReview && permissions.includes('clip.edit');

  /** Changes the address without asking the server for the page again, so the tab answers at once. */
  const setParam = useCallback((name: string, value: string | null) => {
    const next = new URLSearchParams(window.location.search);
    if (value) next.set(name, value); else next.delete(name);
    const query = next.toString();
    window.history.replaceState(null, '', query ? `${window.location.pathname}?${query}` : window.location.pathname);
  }, []);
  const openTab = useCallback((next: RecordingTab) => setParam('tab', next), [setParam]);

  const { rows, counts, more, loadingMore, showMore, change, during, nothing, state, retry } = useRecordings({
    token, workspaceId: workspace?.id, creatorId, tab, onTab: openTab,
  });

  useEffect(() => {
    if (!token) return;
    let active = true;
    // Without these the select and the usage line are simply left out.
    void apiRequest<LibraryCreator[]>('/api/v1/creators', { token }).then((res) => {
      if (active && res.ok && Array.isArray(res.json.data)) setCreators(res.json.data);
    }).catch(() => undefined);
    void apiRequest<LibraryUsage>('/api/v1/workspace/automation', { token }).then((res) => {
      if (active && res.ok && res.json.data) setUsage(res.json.data);
    }).catch(() => undefined);
    return () => { active = false; };
  }, [token]);

  // A panel belongs to a card of the list it was opened in.
  useEffect(() => { setConfirming(null); setSaid(''); }, [tab, creatorId]);

  // Home's "Upload a video" links here with ?upload=1: open the file picker straight away, once.
  const wantsUpload = params.get('upload') === '1';
  useEffect(() => {
    if (!wantsUpload || !canClip) return;
    fileInput.current?.click();
    setParam('upload', null);
  }, [wantsUpload, canClip, setParam]);

  const onPage = useRef(false);
  useEffect(() => { onPage.current = true; return () => { onPage.current = false; }; }, []);
  // The chosen file, being set up while it uploads; null once clips were asked for or it was cancelled.
  const [setup, setSetup] = useState<{ file: File; upload: StartedUpload | null; error: string; overLimit: boolean; busy: boolean; choices?: UploadChoices } | null>(null);
  // An upload nobody asked clips from yet: leaving the page takes it back out of storage.
  const unasked = useRef<StartedUpload | null>(null);
  const turn = useRef(0);
  useEffect(() => {
    const drop = () => { unasked.current?.cancel(true); unasked.current = null; };
    window.addEventListener('pagehide', drop);
    return () => { window.removeEventListener('pagehide', drop); turn.current++; drop(); };
  }, []);
  useEffect(() => {
    if (!uploading) return;
    const ask = (event: BeforeUnloadEvent) => event.preventDefault();
    window.addEventListener('beforeunload', ask);
    return () => window.removeEventListener('beforeunload', ask);
  }, [uploading]);

  /** Starts sending the file at once and opens its setup, so choosing and uploading happen at the same time. */
  async function upload(file: File) {
    if (!token || uploading) return;
    const mine = ++turn.current;
    setProgress(0);
    setSetup({ file, upload: null, error: '', overLimit: false, busy: false });
    try {
      const started = await startUpload(file, token, (percent) => { if (turn.current === mine) setProgress(percent); });
      if (turn.current !== mine) { started.cancel(); return; }
      unasked.current = started;
      setSetup((now) => now && { ...now, upload: started });
      const arrived = await started.sent;
      // Once clips were asked for, startClips says what went wrong.
      if (!arrived && unasked.current === started) uploadFailed();
    } catch (error) {
      if (turn.current !== mine) return;
      setSetup(null);
      setProgress(null);
      notify(friendlyError(error instanceof Error ? error.message : '', 'Could not upload the video. Try again.'), 'error',
        error instanceof UploadError && error.overLimit ? { label: 'Upgrade', href: upgradeHref(workspace?.planTier) } : undefined);
    }
  }

  function uploadFailed() {
    cancelUpload();
    notify('Upload failed. Check your connection and choose the file again.', 'error');
  }

  function cancelUpload() {
    turn.current++;
    unasked.current?.cancel();
    unasked.current = null;
    setSetup(null);
    setProgress(null);
  }

  /** "Get clips": the setup closes at once; the recording's page opens when the last of the file has arrived. */
  async function startClips(choices: UploadChoices, thumbnailUrl: string | null) {
    if (!token || !setup?.upload || setup.busy) return;
    const { file, upload: started } = setup;
    unasked.current = null;
    // Still sending: nothing left to decide here, so the page is given back and the button shows how far it is.
    const waits = (progress ?? 0) < 100;
    setSetup(waits ? null : { ...setup, busy: true, error: '', overLimit: false });
    const href = `/replays/${started.videoId}`;
    try {
      await finishUpload(started, token, choices);
      rememberStarted({ id: started.videoId, title: fileTitle(file.name), thumbnailUrl, videoUrl: '', durationSec: started.durationSec, segment: choices.segment },
        { id: '', displayName: 'Uploads', platform: 'UPLOAD', channelUrl: '', watchNewRecordings: false });
      // Someone who went on to another page is told, not pulled away from it.
      if (onPage.current) router.push(href);
      else notify('Video uploaded.', 'success', { label: 'Open it', href });
    } catch (error) {
      const message = friendlyError(error instanceof Error ? error.message : '', 'Could not upload the video. Try again.');
      if (!onPage.current) { notify(message, 'error'); return; }
      // The file is kept, so the choice can be changed and sent again.
      unasked.current = started;
      if (!(await started.sent)) { uploadFailed(); return; }
      setSetup({ file, upload: started, choices, busy: false, error: message, overLimit: error instanceof UploadError && error.overLimit });
    }
  }
  const chooseFile = () => { if (!uploading) fileInput.current?.click(); };

  async function skip(row: Listed<LibraryRecording>) {
    if (!token || saving.has(row.id)) return;
    setSaving((now) => new Set(now).add(row.id));
    const undo = change(row, { detectionStatus: 'SKIPPED', automationError: 'Skipped.', planHold: null, analysisStartedAt: null }, 'Skipped. It is under Done now.');
    setSaid(`Skipped ${row.title}.`);
    await during(async () => {
      const res = await apiRequest(`/api/v1/monitor/videos/${encodeURIComponent(row.id)}/skip`, { method: 'POST', token }).catch(() => null);
      if (res?.ok) return;
      undo();
      setSaid('');
      notify(friendlyError(res?.json.error, 'Could not skip the recording. Try again.'), 'error');
    });
    setSaving((now) => { const next = new Set(now); next.delete(row.id); return next; });
  }

  /** The panel has queued it already: the card says so at once, then the server is asked again. */
  function started(row: Listed<LibraryRecording>) {
    setConfirming(null);
    change(row, { detectionStatus: 'DETECTED', automationError: null, planHold: null, analysisStartedAt: null, requestedAt: new Date().toISOString() },'Added. It is under In progress now.');
    void during(async () => undefined);
  }

  async function loadMore() {
    if (!await showMore()) notify('Could not load more recordings. Try again.', 'error');
  }

  const shown = tab === 'working' ? liveFirst(rows) : rows;
  const paused = new Set(creators.filter((c) => c.autoMonitorEnabled === false).map((c) => c.id));
  // One lime button at a time: the panel someone opened, else the first recording to pick from, else Upload.
  const asking = shown.some((row) => row.id === confirming);
  const lead = canClip && !asking ? shown.find((row) => row.momentsCount)?.id ?? null : null;
  // Uploads have a holder of their own in this list: worth a choice, but not a second creator.
  const severalCreators = creators.filter((c) => c.platform !== 'UPLOAD').length > 1 || Boolean(creatorId);
  // Where an empty tab points: to the tab that does have something, else to everyone's recordings.
  const other = counts && RECORDING_TABS.find((t) => t !== tab && counts[t] > 0);
  const wayOut: EmptyAction | undefined = other ? { label: `See ${TAB_NAME[other].toLowerCase()}`, onClick: () => openTab(other) }
    : creatorId ? { label: 'Show all creators', onClick: () => setParam('creator', null) } : undefined;

  return (
    <AppShell wide
      title="Recordings"
      subtitle="Your recordings and their best moments."
      actions={canClip && !nothing ? (
        <Button className="h-10" variant={state === 'loading' || lead || asking ? 'outline' : 'default'} onClick={chooseFile} disabled={uploading}>
          {uploading
            ? <><Loader2 aria-hidden className="h-4 w-4 animate-spin motion-reduce:animate-none" /> <span>Uploading <span className="font-mono tabular-nums">{progress}%</span></span></>
            : <><Upload aria-hidden className="h-4 w-4" /> Upload a video</>}
        </Button>
      ) : undefined}
    >
      <ClipsTabs />
      <input
        ref={fileInput} type="file" accept={UPLOAD_ACCEPT} className="sr-only" tabIndex={-1} aria-hidden="true"
        onChange={(event) => {
          const file = event.target.files?.[0];
          event.target.value = '';
          if (file) void upload(file);
        }}
      />
      {canClip && <PageDrop onFile={(file) => void upload(file)} disabled={uploading} />}
      {setup && (
        <UploadSetup key={setup.file.name + setup.file.size} file={setup.file} upload={setup.upload} initial={setup.choices} progress={progress ?? 0} styleId={uploadStyle} onStyle={setUploadStyle}
          error={setup.error} overLimit={setup.overLimit} upgradeTo={upgradeHref(workspace?.planTier)} busy={setup.busy}
          onStart={(choices, thumbnail) => void startClips(choices, thumbnail)} onCancel={cancelUpload} />
      )}
      <p role="status" className="sr-only">{uploading ? 'Uploading your video. Keep this tab open.' : said}</p>

      {nothing ? (
        canClip ? (
          <div className="space-y-4">
            <UploadDropzone onOpen={chooseFile} progress={progress} />
            <div className="flex flex-wrap items-center justify-center gap-2">
              <Button asChild variant="ghost" className="h-10"><Link href="/creators">Add a creator</Link></Button>
              <Button asChild variant="ghost" className="h-10"><Link href="/dashboard">Paste a link</Link></Button>
            </div>
          </div>
        ) : <EmptyState title="No recordings yet" description="Recordings your team brings in show here." />
      ) : (
        <div className="space-y-5">
          <div className="flex flex-wrap items-center justify-between gap-3">
            <div role="group" aria-label="Which recordings to show" className="flex flex-wrap gap-1">
              {RECORDING_TABS.map((t) => (
                <Button key={t} variant={tab === t ? 'selected' : 'ghost'} aria-pressed={tab === t} onClick={() => openTab(t)} className="h-10 gap-1.5 px-3">
                  {TAB_NAME[t]}
                  {counts && <span className="font-mono text-xs tabular-nums opacity-70">{counts[t]}</span>}
                </Button>
              ))}
            </div>
            {severalCreators && (
              <div className="w-full sm:w-56">
                <Select aria-label="Show recordings from" className="h-10" value={creatorId} onChange={(event) => setParam('creator', event.target.value)}>
                  <option value="">All creators</option>
                  {creators.map((c) => <option key={c.id} value={c.id}>{c.displayName}</option>)}
                </Select>
              </div>
            )}
          </div>

          {state === 'loading' && (
            <SkeletonRegion label="Loading recordings">
              <ul className={GRID}>{[0, 1, 2, 3, 4, 5].map((i) => <ProjectCardSkeleton key={i} />)}</ul>
            </SkeletonRegion>
          )}
          {state === 'error' && (
            <div role="alert" className="flex flex-wrap items-center gap-3 text-sm">
              <span>Could not load your recordings.</span>
              <Button variant="outline" className="h-10" onClick={() => void retry()}>Try again</Button>
            </div>
          )}
          {state === 'ready' && tab && shown.length === 0 && <EmptyState {...EMPTY[tab]} secondary={wayOut} />}
          {state === 'ready' && tab && shown.length > 0 && (
            <ul aria-label={TAB_NAME[tab]} className={GRID}>
              {shown.map((row) => (
                <ProjectCard key={row.id} recording={row} lead={row.id === lead} creatorPaused={paused.has(row.creator?.id ?? '')}
                  canClip={canClip} canReview={canReview} confirming={confirming === row.id} saving={saving.has(row.id)}
                  upgradeTo={upgradeHref(workspace?.planTier)}
                  onFind={() => setConfirming(row.id)} onSkip={() => void skip(row)} onCancel={() => setConfirming(null)} onStarted={() => started(row)} />
              ))}
            </ul>
          )}
          {more && (
            <div className="flex justify-center">
              <Button variant="outline" className="h-10 min-w-40" disabled={loadingMore} onClick={() => void loadMore()}>
                {loadingMore ? 'Loading…' : 'Show more'}
              </Button>
            </div>
          )}
          <LibraryStatusBar usage={usage} clips={workspace ? { used: workspace.clipsUsedThisPeriod, limit: workspace.monthlyClipLimit } : null} />
        </div>
      )}
      {canClip && (
        <p className="mt-10 max-w-2xl border-t border-border pt-5 text-xs text-muted-foreground">{UPLOAD_RIGHTS_NOTE}</p>
      )}
    </AppShell>
  );
}
