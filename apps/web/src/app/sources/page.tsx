'use client';

import React, { useEffect, useRef, useState, type FormEvent } from 'react';
import Link from 'next/link';
import { AppShell } from '@/components/layout/AppShell';
import { useAuth } from '@/components/providers/AuthProvider';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { apiRequest } from '@/lib/saas-types';
import { usePolling } from '@/lib/use-polling';
import { Select } from '@/components/ui/select';
import { LibraryStatusBar, type LibraryCreator, type LibraryUsage } from '@/components/library/LibraryStatusBar';
import { ProjectCard, ProjectCardSkeleton, type LibraryRecording } from '@/components/library/ProjectCard';
import { UploadDropzone } from '@/components/library/UploadDropzone';
import { FolderOpen, Loader2, X } from 'lucide-react';
import { cn } from '@/lib/utils';

// Largest files the upload links accept.
const MAX_VIDEO_BYTES = 250 * 1024 * 1024;
const MAX_TRANSCRIPT_BYTES = 1024 * 1024;

/** Why a chosen video cannot be uploaded, or '' when it is fine. */
function videoProblem(file: File): string {
  if (!file.size) return 'This video file is empty. Choose another MP4.';
  if (file.size > MAX_VIDEO_BYTES) return `This video is ${(file.size / 1024 / 1024).toFixed(0)} MB. Videos can be up to 250 MB; trim or compress it and try again.`;
  return '';
}

/**
 * Sends a file to a signed upload link with PUT. Uses XMLHttpRequest rather than fetch because only it
 * reports how much has been sent, which drives the progress bar. Resolves true when the upload succeeded.
 */
function putWithProgress(url: string, body: File, onProgress?: (percent: number) => void): Promise<boolean> {
  return new Promise((resolve) => {
    const request = new XMLHttpRequest();
    request.open('PUT', url);
    if (onProgress) {
      request.upload.onprogress = (event) => {
        if (event.lengthComputable) onProgress(Math.round((event.loaded / event.total) * 100));
      };
    }
    request.onload = () => resolve(request.status >= 200 && request.status < 300);
    request.onerror = () => resolve(false);
    request.onabort = () => resolve(false);
    request.ontimeout = () => resolve(false);
    request.send(body);
  });
}

/** A recording in the library, as `GET /api/v1/monitor/videos` returns it. */
type SourceVideo = LibraryRecording;

export default function SourcesPage() {
  const { token, workspace } = useAuth();
  // Null until the list loads, so the status bar shows nothing rather than "0 channels".
  const [creatorList, setCreatorList] = useState<LibraryCreator[] | null>(null);
  const creators = creatorList ?? [];
  const [usage, setUsage] = useState<LibraryUsage | null>(null);
  const [videos, setVideos] = useState<SourceVideo[]>([]);
  const [videosLoaded, setVideosLoaded] = useState(false);
  const [busy, setBusy] = useState(false);
  const [notice, setNotice] = useState('');
  // Share of the video sent so far (0-100), or null when no upload is running.
  const [progress, setProgress] = useState<number | null>(null);
  // The full upload form folds away under the library; the dropzone tile opens it.
  const [uploadOpen, setUploadOpen] = useState(false);
  const formRef = useRef<HTMLFormElement>(null);
  const videoInputRef = useRef<HTMLInputElement>(null);

  useEffect(() => {
    if (!token) return;
    let active = true;
    const loadVideos = () => void apiRequest<SourceVideo[]>('/api/v1/monitor/videos', { token }).then((result) => {
      if (active && result.ok && result.json.data) setVideos(result.json.data);
    }).catch(() => {}).finally(() => { if (active) setVideosLoaded(true); });
    void apiRequest<LibraryCreator[]>('/api/v1/creators', { token }).then((result) => {
      if (active && result.ok && result.json.data) setCreatorList(result.json.data);
    }).catch(() => { if (active) setNotice('Could not load tagged creators.'); });
    // This month's analysed hours for the status bar; when it fails the figure is simply left out.
    void apiRequest<LibraryUsage>('/api/v1/workspace/automation', { token }).then((result) => {
      if (active && result.ok && result.json.data) setUsage(result.json.data);
    }).catch(() => {});
    loadVideos();
    return () => { active = false; };
  }, [token]);

  // Refresh only while a replay is being processed, and never in a hidden tab.
  const processing = videos.some((video) => ['DETECTED', 'PROCESSING', 'LIVE', 'FINALIZING'].includes(video.detectionStatus));
  usePolling(() => token && apiRequest<SourceVideo[]>('/api/v1/monitor/videos', { token }).then((result) => {
    if (result.ok && result.json.data) setVideos(result.json.data);
  }), 5000, processing);

  async function generate(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!token || busy) return;
    setBusy(true);
    setNotice('');
    const fields = new FormData(event.currentTarget);
    try {
      // Check the files first, so a too-large video never leaves a half-registered replay behind.
      const media = fields.get('video');
      const transcript = fields.get('transcript');
      if (!(media instanceof File) || !media.size) throw new Error('Choose an MP4 video up to 250 MB.');
      const tooBig = videoProblem(media);
      if (tooBig) throw new Error(tooBig);
      if (!(transcript instanceof File) || !transcript.size || transcript.size > MAX_TRANSCRIPT_BYTES) {
        throw new Error('Choose a transcript file up to 1 MB.');
      }
      const sourceId = fields.get('sourceId');
      let id = typeof sourceId === 'string' ? sourceId : '';
      if (!id) {
        const videoUrl = String(fields.get('videoUrl'));
        const url = new URL(videoUrl);
        const externalVideoId = url.searchParams.get('v') ??
          (url.hostname === 'youtu.be' || url.pathname.startsWith('/live/') ? url.pathname.split('/').at(-1) : null);
        if (!externalVideoId || !/^[\w-]{11}$/.test(externalVideoId)) throw new Error('Enter a YouTube replay URL.');
        const registered = await apiRequest<SourceVideo>('/api/v1/monitor/videos', {
          method: 'POST', token,
          body: { creatorId: fields.get('creatorId'), title: fields.get('title'), videoUrl, externalVideoId,
            publishedAt: new Date(String(fields.get('publishedAt'))).toISOString() },
        });
        if (!registered.ok || !registered.json.data) throw new Error(typeof registered.json.error === 'string' ? registered.json.error : 'Could not add this replay for the creator.');
        id = registered.json.data.id;
      }
      const sourcePath = `/api/v1/monitor/videos/${id}`;
      const upload = await apiRequest<{ videoUploadUrl: string; transcriptUploadUrl: string }>(
        `${sourcePath}/source-upload`, { method: 'POST', token, body: { videoBytes: media.size, transcriptBytes: transcript.size } },
      );
      if (!upload.ok || !upload.json.data) throw new Error(typeof upload.json.error === 'string' ? upload.json.error : 'Uploads are not available right now. Try again later.');
      const uploadFailed = 'Upload failed. Check your connection and try again.';
      setProgress(0);
      if (!(await putWithProgress(upload.json.data.videoUploadUrl, media, setProgress))) throw new Error(uploadFailed);
      if (!(await putWithProgress(upload.json.data.transcriptUploadUrl, transcript))) throw new Error(uploadFailed);
      const queued = await apiRequest(`${sourcePath}/queue`, { method: 'POST', token });
      if (!queued.ok) throw new Error(typeof queued.json.error === 'string' ? queued.json.error : 'Could not queue the clip.');
      setNotice("Uploaded. We're making your clip; open it below when it's ready to review.");
    } catch (error) {
      setNotice(error instanceof TypeError ? 'Enter a valid YouTube replay URL.'
        : error instanceof Error && error.message ? error.message : 'Could not start the clip. Try again.');
    } finally {
      setBusy(false);
      setProgress(null);
    }
  }

  const [detected, setDetected] = useState('');

  /** Opens the upload form and moves focus to its first field. */
  function openUpload() {
    setUploadOpen(true);
    requestAnimationFrame(() => formRef.current?.querySelector<HTMLElement>('select, input')?.focus());
  }

  /**
   * A video dropped on the dropzone: the same 250 MB check as the form, then it goes into the form's video
   * field. When the rest of the form is already filled in, the upload starts straight away; otherwise the
   * form opens on the first field still needed.
   */
  function dropVideo(file: File) {
    if (busy) return;
    setUploadOpen(true);
    const isMp4 = file.type === 'video/mp4' || file.name.toLowerCase().endsWith('.mp4');
    const problem = isMp4 ? videoProblem(file) : 'Only MP4 videos can be uploaded. Choose an MP4 file.';
    if (problem) { setNotice(problem); return; }
    const input = videoInputRef.current;
    if (!input) return;
    const files = new DataTransfer();
    files.items.add(file);
    input.files = files.files;
    setNotice(`${file.name} is ready. Add the details below, then press Make clips.`);
    // Wait a frame so the form is showing; hidden fields cannot be checked or focused.
    requestAnimationFrame(() => {
      const form = formRef.current;
      if (!form) return;
      if (form.checkValidity()) form.requestSubmit();
      else form.querySelector<HTMLElement>(':invalid')?.focus();
    });
  }

  const isEmpty = videosLoaded && videos.length === 0;
  return (
    <AppShell title="Projects" subtitle="Every recording you've brought in, and the clips made from it." breadcrumb="OPERATIONS / PROJECTS">
      <div className="flex min-w-0 flex-col gap-4 lg:flex-row lg:items-end lg:justify-between">
        <div className="min-w-0">
          <h2 className="font-display text-lg font-semibold tracking-tight">Library</h2>
          <p className="text-sm text-muted-foreground">
            {videosLoaded ? `${videos.length} ${videos.length === 1 ? 'recording' : 'recordings'}` : 'Loading your recordings…'}
          </p>
        </div>
        <LibraryStatusBar
          usage={usage}
          clips={workspace ? { used: workspace.clipsUsedThisPeriod, limit: workspace.monthlyClipLimit } : null}
          creators={creatorList}
        />
      </div>

      <section
        id="upload-panel"
        aria-labelledby="upload-panel-title"
        hidden={!uploadOpen}
        className="mt-6 rounded-xl border border-border bg-card p-5 sm:p-6"
      >
        <div className="mb-5 flex items-start justify-between gap-3">
          <div className="min-w-0">
            <h2 id="upload-panel-title" className="font-display text-base font-semibold">Upload a recording</h2>
            <p className="text-sm text-muted-foreground">Upload a stream replay and its transcript, and we&apos;ll make clips from it.</p>
          </div>
          <Button type="button" variant="ghost" size="icon" aria-label="Close the upload form" onClick={() => setUploadOpen(false)}>
            <X className="h-4 w-4" aria-hidden />
          </Button>
        </div>
        <form ref={formRef} onSubmit={generate} className="grid max-w-2xl gap-5">
          <Field label="Detected replay" hint="Pick a replay we already found, or register a new one below.">
            <Select name="sourceId" value={detected} onChange={(event) => setDetected(event.target.value)}>
              <option value="">Register a YouTube replay</option>
              {videos.filter((video) => !video.clipJobId).map((video) => <option key={video.id} value={video.id}>{video.title}</option>)}
            </Select>
          </Field>
          {!detected && (
            <div className="grid gap-5 sm:grid-cols-2">
              <Field label="Tagged creator">
                <Select required name="creatorId">
                  <option value="">Select a creator</option>
                  {creators.map((creator) => <option key={creator.id} value={creator.id}>{creator.displayName}</option>)}
                </Select>
              </Field>
              <Field label="Replay date"><Input required name="publishedAt" type="date" /></Field>
              <Field label="YouTube replay URL" className="sm:col-span-2"><Input required name="videoUrl" type="url" placeholder="https://www.youtube.com/watch?v=…" /></Field>
              <Field label="Replay title" className="sm:col-span-2"><Input required name="title" /></Field>
            </div>
          )}
          <div className="grid gap-5 sm:grid-cols-2">
            <Field label="Video file" hint="MP4, up to 250 MB."><input ref={videoInputRef} required name="video" type="file" accept="video/mp4,.mp4" className="w-full min-w-0 rounded-lg border border-input bg-background text-sm text-muted-foreground file:mr-3 file:h-9 file:cursor-pointer file:border-0 file:border-r file:border-input file:bg-secondary file:px-3 file:text-sm file:font-medium file:text-foreground hover:file:bg-secondary/80 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
              onChange={(event) => { const file = event.target.files?.[0]; setNotice(file ? videoProblem(file) : ''); }} /></Field>
            <Field label="Transcript file" hint="JSON, up to 1 MB."><input required name="transcript" type="file" accept="application/json,.json" className="w-full min-w-0 rounded-lg border border-input bg-background text-sm text-muted-foreground file:mr-3 file:h-9 file:cursor-pointer file:border-0 file:border-r file:border-input file:bg-secondary file:px-3 file:text-sm file:font-medium file:text-foreground hover:file:bg-secondary/80 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring" /></Field>
          </div>
          <p className="rounded-lg bg-secondary/60 px-3 py-2 text-xs leading-relaxed text-muted-foreground">
            The transcript tells us what&apos;s said and when, so captions line up with your video. Times should match the video you upload.
            To pick exact moments, add a highlight start and end time to the file.
          </p>
          <div className="flex flex-wrap items-center gap-3">
            <Button disabled={busy} type="submit">
              {busy ? <><Loader2 className="mr-1.5 h-4 w-4 animate-spin" aria-hidden /> {progress === null ? 'Working…' : 'Uploading…'}</> : 'Make clips'}
            </Button>
            <p role="status" className="min-w-0 text-sm text-muted-foreground">{notice}</p>
          </div>
          {progress !== null && (
            <div className="space-y-1.5">
              <div className="flex items-center justify-between text-xs text-muted-foreground">
                <span id="upload-progress-label">Uploading video</span>
                <span className="tabular-nums text-foreground">{progress}%</span>
              </div>
              <div
                role="progressbar" aria-labelledby="upload-progress-label"
                aria-valuemin={0} aria-valuemax={100} aria-valuenow={progress} aria-valuetext={`${progress}%`}
                className="h-2 w-full overflow-hidden rounded-full bg-secondary"
              >
                <div className="h-full rounded-full bg-primary transition-[width] duration-200 ease-out" style={{ width: `${progress}%` }} />
              </div>
            </div>
          )}
        </form>
      </section>

      {/* A collapsed form still shows what happened to the last upload or drop. */}
      {!uploadOpen && notice && <p role="status" className="mt-4 text-sm text-muted-foreground">{notice}</p>}

      <p role="status" className="sr-only">{videosLoaded ? '' : 'Loading your projects…'}</p>
      <ul aria-label="Your projects" className="mt-6 grid grid-cols-1 gap-4 sm:grid-cols-2 lg:grid-cols-3 2xl:grid-cols-4">
        <UploadDropzone onOpen={() => (uploadOpen ? setUploadOpen(false) : openUpload())} onFile={dropVideo}
          expanded={uploadOpen} controls="upload-panel" progress={progress} />
        {!videosLoaded
          ? [0, 1, 2, 3, 4].map((i) => <ProjectCardSkeleton key={i} />)
          : videos.map((video) => <ProjectCard key={video.id} recording={video} />)}
        {isEmpty && (
          <li className={cn('flex min-h-60 min-w-0 flex-col items-center justify-center gap-2 rounded-xl border border-border bg-card/50 p-6 text-center',
            'sm:col-span-1 lg:col-span-2 2xl:col-span-3')}>
            <FolderOpen className="h-8 w-8 text-muted-foreground" aria-hidden />
            <p className="font-display text-base font-semibold">No projects yet</p>
            <p className="max-w-sm text-sm text-muted-foreground">
              Upload a recording with the tile, or <Link href="/dashboard" className="font-medium text-primary underline underline-offset-2">paste a replay link</Link> on Home.
              Recordings from watched channels show up here on their own.
            </p>
          </li>
        )}
      </ul>
    </AppShell>
  );
}

/** A labelled form field: label above, control, optional hint below. */
function Field({ label, hint, className, children }: { label: string; hint?: string; className?: string; children: React.ReactNode }) {
  return (
    <label className={cn('grid gap-1.5 text-sm', className)}>
      <span className="font-medium">{label}</span>
      {children}
      {hint && <span className="text-xs text-muted-foreground">{hint}</span>}
    </label>
  );
}
