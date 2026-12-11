'use client';

import React, { useEffect, useRef, useState } from 'react';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { AppShell } from '@/components/layout/AppShell';
import { useAuth } from '@/components/providers/AuthProvider';
import { Button } from '@/components/ui/button';
import { apiRequest } from '@/lib/saas-types';
import { usePolling } from '@/lib/use-polling';
import { LibraryStatusBar, type LibraryCreator, type LibraryUsage } from '@/components/library/LibraryStatusBar';
import { ProjectCard, ProjectCardSkeleton, type LibraryRecording } from '@/components/library/ProjectCard';
import { UploadDropzone } from '@/components/library/UploadDropzone';
import { FolderOpen, Loader2, Radio, Upload } from 'lucide-react';
import { ProfilePhoto } from '@/components/ui/profile-photo';
import { EmptyState } from '@/components/ui/empty-state';
import { cn } from '@/lib/utils';
import { PageStack, Section } from '@/components/ui/section';
import { friendlyError } from '@/lib/humanize';
import { UPLOAD_ACCEPT, uploadRecording } from '@/lib/upload-recording';

/** A recording in the library, as `GET /api/v1/monitor/videos` returns it. */
type SourceVideo = LibraryRecording;

export default function SourcesPage() {
  const { token, workspace } = useAuth();
  const router = useRouter();
  // Null until the list loads, so the status bar shows nothing rather than "0 channels".
  const [creatorList, setCreatorList] = useState<LibraryCreator[] | null>(null);
  const [usage, setUsage] = useState<LibraryUsage | null>(null);
  const [videos, setVideos] = useState<SourceVideo[]>([]);
  const [videosLoaded, setVideosLoaded] = useState(false);
  const [notice, setNotice] = useState('');
  // Share of the video sent so far (0-100), or null when no upload is running.
  const [progress, setProgress] = useState<number | null>(null);
  const fileInputRef = useRef<HTMLInputElement>(null);
  const uploading = progress !== null;

  useEffect(() => {
    if (!token) return;
    let active = true;
    void apiRequest<SourceVideo[]>('/api/v1/monitor/videos', { token }).then((result) => {
      if (active && result.ok && result.json.data) setVideos(result.json.data);
    }).catch(() => {}).finally(() => { if (active) setVideosLoaded(true); });
    void apiRequest<LibraryCreator[]>('/api/v1/creators', { token }).then((result) => {
      // Channels only: the workspace's "Uploads" holder is not one.
      if (active && result.ok && result.json.data) setCreatorList(result.json.data.filter((creator) => creator.platform !== 'UPLOAD'));
    }).catch(() => {});
    // This month's analysed hours for the status bar; when it fails the figure is simply left out.
    void apiRequest<LibraryUsage>('/api/v1/workspace/automation', { token }).then((result) => {
      if (active && result.ok && result.json.data) setUsage(result.json.data);
    }).catch(() => {});
    return () => { active = false; };
  }, [token]);

  // Home's "Upload a video" links here with ?upload=1: open the file picker straight away.
  // (Read once from the address bar: useSearchParams would need a Suspense boundary on this static page.)
  useEffect(() => {
    if (new URLSearchParams(window.location.search).get('upload') === '1') fileInputRef.current?.click();
  }, []);

  // Refresh only while a replay is being processed, and never in a hidden tab.
  const processing = videos.some((video) => ['DETECTED', 'PROCESSING', 'LIVE', 'FINALIZING'].includes(video.detectionStatus));
  usePolling(() => token && apiRequest<SourceVideo[]>('/api/v1/monitor/videos', { token }).then((result) => {
    if (result.ok && result.json.data) setVideos(result.json.data);
  }), 5000, processing);

  /** Uploads the file and opens its progress page, where the clips appear as they are made. */
  async function upload(file: File) {
    if (!token || uploading) return;
    setNotice('');
    setProgress(0);
    try {
      const videoId = await uploadRecording(file, token, setProgress);
      router.push(`/replays/${videoId}`);
    } catch (error) {
      setNotice(friendlyError(error instanceof Error ? error.message : '', 'Could not upload this video. Try again.'));
      setProgress(null);
    }
  }

  function chooseFile() {
    if (!uploading) fileInputRef.current?.click();
  }

  const isEmpty = videosLoaded && videos.length === 0;
  // Broadcasts on air right now, from watched channels: shown first, since they are where new clips come from.
  const liveNow = videos.filter((video) => video.detectionStatus === 'LIVE');
  return (
    <AppShell
      title="Recordings"
      subtitle="Every recording you've brought in, and the clips made from it."
      actions={
        <>
        <Button variant="outline" asChild>
          <Link href="/livestreams"><Radio className="mr-1.5 h-4 w-4" aria-hidden="true" /> Broadcasts</Link>
        </Button>
        <Button onClick={chooseFile} disabled={uploading}>
          {uploading
            ? <><Loader2 className="mr-1.5 h-4 w-4 animate-spin motion-reduce:animate-none" aria-hidden="true" /> Uploading… {progress}%</>
            : <><Upload className="mr-1.5 h-4 w-4" aria-hidden="true" /> Upload a video</>}
        </Button>
        </>
      }
    >
      <input
        ref={fileInputRef} type="file" accept={UPLOAD_ACCEPT} className="sr-only" tabIndex={-1} aria-hidden="true"
        onChange={(event) => {
          const file = event.target.files?.[0];
          event.target.value = '';
          if (file) void upload(file);
        }}
      />
      <PageStack>
        {liveNow.length > 0 && (
          <Section title="Live now" count={liveNow.length}>
            <ul aria-label="Live now" className="flex gap-3 overflow-x-auto pb-1">
              {liveNow.map((video) => (
                <li key={video.id} className="shrink-0">
                  <Link href="/livestreams"
                    className="flex max-w-[320px] items-center gap-3 rounded-md border border-border bg-card px-3 py-2 transition-colors hover:bg-secondary focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring">
                    <ProfilePhoto src={video.creator?.avatarUrl} name={video.creator?.displayName ?? 'Channel'} size={28} />
                    <span className="min-w-0">
                      <span className="flex items-center gap-1.5 font-mono text-[11px] uppercase tracking-wide text-muted-foreground">
                        {/* The on-air marker: one of the two places lime is used. */}
                        <span aria-hidden className="h-2 w-2 rounded-full bg-primary" />
                        On air{video.creator?.displayName ? `, ${video.creator.displayName}` : ''}
                      </span>
                      <span className="block truncate text-sm font-medium">{video.title}</span>
                    </span>
                  </Link>
                </li>
              ))}
            </ul>
          </Section>
        )}
        <Section
          title="Library"
          count={videosLoaded ? `${videos.length} ${videos.length === 1 ? 'recording' : 'recordings'}` : undefined}
          action={
            <LibraryStatusBar
              usage={usage}
              clips={workspace ? { used: workspace.clipsUsedThisPeriod, limit: workspace.monthlyClipLimit } : null}
              creators={creatorList}
            />
          }
        >
          <p role="status" aria-live="polite" className={cn('text-sm', notice ? 'text-destructive' : 'sr-only')}>
            {notice || (uploading ? `Uploading, ${progress}% sent` : '')}
          </p>

          <p role="status" className="sr-only">{videosLoaded ? '' : 'Loading your recordings…'}</p>
          <ul aria-label="Your recordings" className="grid grid-cols-1 gap-4 sm:grid-cols-2 lg:grid-cols-3 2xl:grid-cols-4">
            <UploadDropzone onOpen={chooseFile} onFile={(file) => void upload(file)} progress={progress} />
            {!videosLoaded
              ? [0, 1, 2, 3, 4].map((i) => <ProjectCardSkeleton key={i} />)
              : videos.map((video) => <ProjectCard key={video.id} recording={video} />)}
            {isEmpty && (
              <li className={cn('min-w-0', 'sm:col-span-1 lg:col-span-2 2xl:col-span-3')}>
                <EmptyState
                  icon={FolderOpen}
                  className="h-full"
                  title="No recordings yet"
                  description="Upload a video, or paste a replay link on Home. Recordings from watched channels show up here on their own."
                  action={{ label: 'Upload a video', icon: Upload, onClick: chooseFile }}
                  secondary={{ label: 'Paste a replay link', href: '/dashboard' }}
                />
              </li>
            )}
          </ul>
        </Section>
      </PageStack>
    </AppShell>
  );
}
