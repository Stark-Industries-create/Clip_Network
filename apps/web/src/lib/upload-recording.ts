import { apiRequest } from '@/lib/saas-types';

/** Largest file the upload link accepts (the API enforces the same limit). */
export const MAX_UPLOAD_BYTES = 250 * 1024 * 1024;

/** File types the file picker offers. FFmpeg reads all of them; the API stores the file as the recording's source. */
export const UPLOAD_ACCEPT = 'video/mp4,video/quicktime,video/webm,.mp4,.mov,.m4v,.webm';

/** Why a chosen file cannot be uploaded, or '' when it is fine. */
export function uploadProblem(file: File): string {
  const name = file.name.toLowerCase();
  const video = file.type.startsWith('video/') || /\.(mp4|mov|m4v|webm)$/.test(name);
  if (!video) return 'Choose a video file: MP4, MOV or WebM.';
  if (!file.size) return 'This video file is empty. Choose another one.';
  if (file.size > MAX_UPLOAD_BYTES) {
    return `This video is ${(file.size / 1024 / 1024).toFixed(0)} MB. Videos can be up to 250 MB; trim or compress it and try again.`;
  }
  return '';
}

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
 * has been sent (the progress bar). Resolves true when the upload succeeded.
 */
export function putWithProgress(url: string, body: File, onProgress?: (percent: number) => void): Promise<boolean> {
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

/**
 * Uploads one video and queues it for clipping: nothing else is asked. Resolves with the recording's id (its progress
 * and clips show on /replays/<id>), or throws an Error whose message can be shown as is.
 */
export async function uploadRecording(file: File, token: string, onProgress?: (percent: number) => void): Promise<string> {
  const problem = uploadProblem(file);
  if (problem) throw new Error(problem);
  const durationSec = await readDurationSec(file);
  const started = await apiRequest<{ videoId: string; uploadUrl: string }>('/api/v1/uploads', {
    method: 'POST', token, body: { fileName: file.name, bytes: file.size, durationSec },
  });
  if (!started.ok || !started.json.data) {
    throw new Error(typeof started.json.error === 'string' ? started.json.error : 'Uploads are not available right now. Try again later.');
  }
  const { videoId, uploadUrl } = started.json.data;
  onProgress?.(0);
  if (!(await putWithProgress(uploadUrl, file, onProgress))) throw new Error('Upload failed. Check your connection and try again.');
  const queued = await apiRequest(`/api/v1/uploads/${videoId}/complete`, { method: 'POST', token });
  if (!queued.ok) throw new Error(typeof queued.json.error === 'string' ? queued.json.error : 'Could not start making clips. Try again.');
  return videoId;
}
