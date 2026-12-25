import type { RunPlan, Segment } from '@/lib/replay-preview';
import { apiRequest } from '@/lib/saas-types';

/** Largest file the upload link accepts (the API enforces the same limit). */
export const MAX_UPLOAD_BYTES = 2 * 1024 * 1024 * 1024;

/** File types the file picker offers. FFmpeg reads all of them; the API stores the file as the recording's source. */
export const UPLOAD_ACCEPT = 'video/mp4,video/quicktime,video/webm,.mp4,.mov,.m4v,.webm';

/** Why a chosen file cannot be uploaded, or '' when it is fine. */
export function uploadProblem(file: File): string {
  const name = file.name.toLowerCase();
  const video = file.type.startsWith('video/') || /\.(mp4|mov|m4v|webm)$/.test(name);
  if (!video) return 'Choose a video file: MP4, MOV or WebM.';
  if (!file.size) return 'This video file is empty. Choose another one.';
  if (file.size > MAX_UPLOAD_BYTES) {
    return `This video is ${(file.size / 1024 / 1024 / 1024).toFixed(1)} GB. Videos can be up to 2 GB; trim or compress it and try again.`;
  }
  return '';
}

/** The recording's title: the file's name without its extension, as the server writes it (uploadTitle in replays.ts). */
export const fileTitle = (name: string) => name.replace(/\.[a-z0-9]{2,4}$/i, '').replace(/_+/g, ' ').replace(/\s+/g, ' ').trim() || 'Uploaded video';

/** The video's length in seconds, read by the browser from the file itself; 0 when it cannot tell. */
export function readDurationSec(file: File): Promise<number> {
  return new Promise((resolve) => {
    const url = URL.createObjectURL(file);
    const video = document.createElement('video');
    const done = (seconds: number) => { URL.revokeObjectURL(url); resolve(Number.isFinite(seconds) && seconds > 0 ? seconds : 0); };
    const timer = window.setTimeout(() => done(0), 10_000);
    video.preload = 'metadata';
    video.onloadedmetadata = () => { window.clearTimeout(timer); done(video.duration); };
    video.onerror = () => { window.clearTimeout(timer); done(0); };
    video.src = url;
  });
}

/**
 * Sends a file to a signed upload link with PUT. XMLHttpRequest rather than fetch, because only it reports how much
 * has been sent (the progress bar). Resolves true when the upload succeeded, false when it failed or was stopped.
 */
export function putWithProgress(url: string, body: File, onProgress?: (percent: number) => void, signal?: AbortSignal): Promise<boolean> {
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
    signal?.addEventListener('abort', () => request.abort(), { once: true });
    request.send(body);
  });
}

/** A link to a video file rather than a platform replay: Google Drive, Dropbox, or a direct video file. */
export function isFileLink(text: string) {
  let url: URL;
  try { url = new URL(text.trim()); } catch { return false; }
  const host = url.hostname.toLowerCase();
  return host === 'drive.google.com' || host === 'docs.google.com' || host === 'dropbox.com' || host === 'www.dropbox.com'
    || /\.(mp4|mov|m4v|webm|mkv)$/i.test(url.pathname);
}

/**
 * Imports a video from a public link (Google Drive, Dropbox or a direct file) and queues it for clipping. The server
 * downloads it in the background; resolves with the recording's id, or throws an Error whose message can be shown.
 */
export async function importFromLink(link: string, token: string, style?: import('./run-style').RunStyle | null): Promise<string> {
  const res = await apiRequest<{ videoId: string }>('/api/v1/uploads/from-link', { method: 'POST', token, body: { url: link.trim(), rightsConfirmed: true, ...(style ? { style } : {}) } });
  if (!res.ok || !res.json.data) throw new Error(typeof res.json.error === 'string' ? res.json.error : 'That link could not be imported. Try again.');
  return res.json.data.videoId;
}

/** Shown beside every upload control: uploading confirms it (the server logs RIGHTS_CONFIRMED). */
export const UPLOAD_RIGHTS_NOTE = 'By uploading, you confirm you own the video or have permission to clip and repost it. The original is removed 30 days after you last work on its clips.';

/** Shown where a channel is added: its new recordings are clipped without another question. */
export const CHANNEL_RIGHTS_NOTE = 'By adding a channel, you confirm it is yours or you have permission to clip and repost its videos.';

/** What is picked while the file uploads. */
export interface UploadChoices { segment: Segment | null; wanted: string; language: string; styleId: string }

/** A file on its way to storage. Clips are only made once `finishUpload` asks for them. */
export interface StartedUpload {
  videoId: string;
  /** Read by the browser from the file; 0 when it cannot tell. */
  durationSec: number;
  plan: RunPlan;
  /** Whether the whole file arrived. */
  sent: Promise<boolean>;
  /** Stops sending and takes the file back out of storage. `leaving`: the page is closing. */
  cancel: (leaving?: boolean) => void;
}

/** Why an upload was refused: `overLimit` when an upgrade would change it. */
export class UploadError extends Error {
  constructor(message: string, readonly overLimit = false) { super(message); }
}

const refused = (res: { status: number; json: { error?: unknown } }, fallback: string) =>
  new UploadError(typeof res.json.error === 'string' ? res.json.error : fallback, res.status === 402);

/**
 * Starts sending a file the moment it is chosen, while its part and style are still being picked. Resolves as soon as
 * the server took it (not when the file has arrived), or throws an UploadError whose message can be shown as is.
 */
export async function startUpload(file: File, token: string, onProgress: (percent: number) => void): Promise<StartedUpload> {
  const problem = uploadProblem(file);
  if (problem) throw new UploadError(problem);
  const durationSec = await readDurationSec(file);
  const res = await apiRequest<{ videoId: string; uploadUrl: string; plan: RunPlan }>('/api/v1/uploads', {
    method: 'POST', token, body: { fileName: file.name, bytes: file.size, durationSec, rightsConfirmed: true, partLater: true },
  });
  if (!res.ok || !res.json.data?.plan) throw refused(res, 'Uploads are not available right now. Try again later.');
  const { videoId, uploadUrl, plan } = res.json.data;
  const stop = new AbortController();
  return {
    videoId, durationSec: Math.round(durationSec), plan,
    sent: putWithProgress(uploadUrl, file, onProgress, stop.signal),
    cancel: (leaving = false) => {
      stop.abort();
      void apiRequest(`/api/v1/uploads/${videoId}`, { method: 'DELETE', token, keepalive: leaving }).catch(() => undefined);
    },
  };
}

/** Waits for the file to arrive, then asks for its clips. This is the step that uses the month's time. */
export async function finishUpload(upload: StartedUpload, token: string, { segment, wanted, language, styleId }: UploadChoices): Promise<void> {
  if (!(await upload.sent)) throw new UploadError('Upload failed. Check your connection and try again.');
  const ask = wanted.trim();
  const style = {
    ...(styleId ? { editingStyleId: styleId, layout: 'CENTER_CROP_9_16' } : {}),
    ...(ask ? { strategy: { mode: 'BEST', ask } } : {}),
  };
  const res = await apiRequest(`/api/v1/uploads/${upload.videoId}/complete`, {
    method: 'POST', token,
    body: { segment, ...(Object.keys(style).length ? { style } : {}), ...(language !== 'auto' ? { spokenLanguage: language } : {}) },
  });
  if (!res.ok) throw refused(res, 'Could not start making clips. Try again.');
}

/** Small pictures from the file itself, evenly spread, one by one as they are read. Stops when `wanted` says so. */
export async function videoFrames(file: File, count: number, onFrame: (dataUrl: string) => void, wanted: () => boolean): Promise<void> {
  const url = URL.createObjectURL(file);
  const video = document.createElement('video');
  const arrives = (name: string) => new Promise<boolean>((resolve) => {
    const timer = window.setTimeout(() => resolve(false), 5_000);
    video.addEventListener(name, () => { window.clearTimeout(timer); resolve(true); }, { once: true });
  });
  try {
    video.muted = true;
    video.preload = 'auto';
    const ready = arrives('loadeddata');
    video.src = url;
    if (!(await ready) || !Number.isFinite(video.duration) || !video.videoWidth) return;
    const canvas = document.createElement('canvas');
    canvas.height = 128;
    canvas.width = Math.round((128 * video.videoWidth) / video.videoHeight);
    const draw = canvas.getContext('2d');
    for (let i = 0; i < count && wanted(); i++) {
      const seeked = arrives('seeked');
      video.currentTime = (video.duration * (i + 0.5)) / count;
      if (!(await seeked) || !wanted()) return;
      draw?.drawImage(video, 0, 0, canvas.width, canvas.height);
      onFrame(canvas.toDataURL('image/jpeg', 0.7));
    }
  } catch { /* Pictures only: the choice works without them. */ } finally {
    video.removeAttribute('src');
    video.load();
    URL.revokeObjectURL(url);
  }
}
