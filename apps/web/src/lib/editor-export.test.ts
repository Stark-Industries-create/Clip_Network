import { describe, expect, it } from 'vitest';
import { exportBusy, exportLine, followVersion, pendingVersion } from './editor-export';

describe('pendingVersion', () => {
  it('finds the version on its way, and never the clip itself', () => {
    expect(pendingVersion([{ version: 1, renderStatus: 'RUNNING' }, { version: 2, renderStatus: 'COMPLETED' }])).toBeNull();
    expect(pendingVersion([{ version: 2, renderStatus: 'COMPLETED' }, { version: 3, renderStatus: 'QUEUED' }])?.version).toBe(3);
    expect(pendingVersion([{ version: 2, renderStatus: 'FAILED' }])).toBeNull();
  });
});

describe('followVersion', () => {
  it('counts from when the version was asked for', () => {
    const state = followVersion({ version: 2, renderStatus: 'RUNNING', createdAt: new Date(5_000).toISOString() }, true, 9_000);
    expect(state).toEqual({ state: 'running', version: 2, stage: 'making', mine: true, startedAt: 5_000 });
  });
  it('never starts in the future or on a missing time', () => {
    expect(followVersion({ version: 2, renderStatus: 'QUEUED', createdAt: new Date(20_000).toISOString() }, false, 9_000)).toMatchObject({ startedAt: 9_000, stage: 'waiting' });
    expect(followVersion({ version: 2, renderStatus: 'QUEUED' }, false, 9_000)).toMatchObject({ startedAt: 9_000 });
  });
});

describe('exportLine', () => {
  it('says where the export is, with no promise about time', () => {
    const base = { state: 'running', version: 4, startedAt: 0, mine: true } as const;
    expect(exportLine({ ...base, stage: 'waiting' })).toContain('waiting for its turn');
    expect(exportLine({ ...base, stage: 'making' })).toContain('being made');
    expect(exportLine({ state: 'idle' })).toBeNull();
    expect(exportLine({ state: 'failed', message: 'No.' })).toBe('No.');
  });
});

describe('exportBusy', () => {
  it('is busy from the press, before the server answers', () => {
    expect(exportBusy({ state: 'starting', startedAt: 0 })).toBe(true);
    expect(exportBusy({ state: 'failed', message: '' })).toBe(false);
  });
});
