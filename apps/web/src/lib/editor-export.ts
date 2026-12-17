/**
 * The clip editor's export: which state it is in and what the page says about it. Pure (no React), so the rules are
 * tested on their own (editor-export.test.ts).
 *
 * The tools are locked from the press until the new version is open. Edits made meanwhile could not be carried over
 * safely: a new length or cut moves every time in the clip and its captions are timed again from the new audio.
 */

export type ExportState =
  | { state: 'idle' }
  | { state: 'starting'; startedAt: number }
  | {
    state: 'running'; version: number; stage: 'waiting' | 'making'; startedAt: number;
    /** Made from this page's edits, so the draft is used up once it is done. Otherwise the draft is kept. */
    mine: boolean;
  }
  | { state: 'failed'; message: string };

export interface VersionProgress { version: number; renderStatus: string; createdAt?: string; errorMessage?: string | null }

export const exportBusy = (exporting: ExportState) => exporting.state === 'starting' || exporting.state === 'running';

/** QUEUED is a version nobody has started on; everything after that counts as being made. */
export const stageOf = (renderStatus: string): 'waiting' | 'making' => (renderStatus === 'QUEUED' ? 'waiting' : 'making');

/** A version still on its way, or null. The first version is the clip itself, which is not an export. */
export const pendingVersion = (versions: readonly VersionProgress[]): VersionProgress | null =>
  versions.find((v) => v.version > 1 && ['QUEUED', 'RUNNING'].includes(v.renderStatus)) ?? null;

/** The export's state for a version found on its way, as when the page is opened again during an export. */
export function followVersion(row: VersionProgress, mine: boolean, now = Date.now()): ExportState {
  const created = row.createdAt ? Date.parse(row.createdAt) : NaN;
  // A clock a little behind the server's must not start the timer below zero.
  return { state: 'running', version: row.version, stage: stageOf(row.renderStatus), mine, startedAt: Number.isNaN(created) ? now : Math.min(now, created) };
}

/** The one line under the header while an export runs: where it is, and why the tools do not answer. */
export function exportLine(exporting: ExportState): string | null {
  switch (exporting.state) {
    case 'starting': return 'Sending your edits…';
    case 'running': return exporting.stage === 'waiting'
      ? `Version ${exporting.version} is waiting for its turn. You can edit again when it is done.`
      : `Version ${exporting.version} is being made. You can edit again when it is done.`;
    case 'failed': return exporting.message;
    default: return null;
  }
}
