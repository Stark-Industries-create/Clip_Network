import { describe, expect, it } from 'vitest';
import {
  BULK_CHUNK, MAX_BULK_DOWNLOADS, archiveInChunks, archiveMessage, chunkIds, downloadInTurn, mergePending, toListItem,
} from './useBulkActions';

const ids = (n: number) => Array.from({ length: n }, (_, i) => `c${i}`);

describe('bulk archive', () => {
  it('sends 250 ids as 3 calls of at most 100', async () => {
    const calls: string[][] = [];
    const result = await archiveInChunks(ids(250), async (chunk) => {
      calls.push(chunk);
      return { ok: chunk, failed: [] };
    });
    expect(calls.map((c) => c.length)).toEqual([100, 100, 50]);
    expect(BULK_CHUNK).toBe(100);
    expect(result.succeeded).toHaveLength(250);
    expect(result.failed).toEqual([]);
  });

  it('reports the ids the server refused and every id of a call that failed outright', async () => {
    let call = 0;
    const result = await archiveInChunks(ids(250), async (chunk) => {
      call += 1;
      if (call === 2) return null; // the whole second call failed
      if (call === 3) return { ok: chunk.slice(2), failed: chunk.slice(0, 2) };
      return { ok: chunk, failed: [] };
    });
    expect(result.failed).toHaveLength(102);
    expect(result.failed).toContain('c100');
    expect(result.failed).toContain('c201');
    expect(result.succeeded).toHaveLength(148);
  });

  it('treats a thrown call as failed and sends each id once', async () => {
    const sent: string[] = [];
    const result = await archiveInChunks(['a', 'a', 'b'], async (chunk) => { sent.push(...chunk); throw new Error('offline'); });
    expect(sent).toEqual(['a', 'b']);
    expect(result.failed).toEqual(['a', 'b']);
  });

  it('splits in order', () => {
    expect(chunkIds([1, 2, 3, 4, 5], 2)).toEqual([[1, 2], [3, 4], [5]]);
  });

  it('words the toast for one, many and a partial failure', () => {
    expect(archiveMessage('ARCHIVE', 1, 0)).toEqual({ text: 'Clip archived.', tone: 'success' });
    expect(archiveMessage('ARCHIVE', 12, 0).text).toBe('12 clips archived.');
    expect(archiveMessage('ARCHIVE', 10, 2)).toEqual({ text: '10 archived. 2 could not be archived.', tone: 'error' });
    expect(archiveMessage('UNARCHIVE', 3, 0).text).toBe('3 clips unarchived.');
    expect(archiveMessage('ARCHIVE', 0, 1).tone).toBe('error');
  });

  it('says why the server refused, and only offers another try when there was no answer', () => {
    const waiting = 'This clip is waiting for a decision. Approve or reject it first.';
    expect(archiveMessage('ARCHIVE', 0, 1, [waiting]).text).toBe(`Could not archive this clip. ${waiting}`);
    expect(archiveMessage('ARCHIVE', 0, 3, [waiting, waiting, waiting]).text)
      .toBe('Could not archive these 3 clips. They are waiting for a decision. Approve or reject them first.');
    expect(archiveMessage('ARCHIVE', 2, 1, [waiting]).text).toBe(`2 archived. 1 could not be archived. ${waiting}`);
    expect(archiveMessage('ARCHIVE', 0, 2, [waiting, 'This clip is still being made.']).text)
      .toBe('Could not archive these 2 clips. Some are waiting for a decision, still being made or have posts waiting to go out.');
    expect(archiveMessage('ARCHIVE', 0, 2).text).toBe('Could not archive these 2 clips. Try again.');
    expect(archiveMessage('ARCHIVE', 0, 2, [waiting]).text).toBe('Could not archive these 2 clips. Try again.');
  });

  it('collects the reason for every refused clip across calls', async () => {
    const result = await archiveInChunks(ids(150), async (chunk) => ({ ok: chunk.slice(1), failed: chunk.slice(0, 1), reasons: ['why'] }));
    expect(result.failed).toEqual(['c0', 'c100']);
    expect(result.reasons).toEqual(['why', 'why']);
  });
});

describe('pending changes', () => {
  it('keeps a clip with a change on its way as it is on screen when the list is read again', () => {
    const onScreen = [{ id: 'a', archivedAt: '2026-12-16T10:00:00Z' }, { id: 'b', archivedAt: null }];
    const fresh = [{ id: 'a', archivedAt: null }, { id: 'b', archivedAt: '2026-12-16T09:00:00Z' }];
    const merged = mergePending(fresh, onScreen, new Set(['a']));
    expect(merged[0]!.archivedAt).toBe('2026-12-16T10:00:00Z');
    expect(merged[1]!.archivedAt).toBe('2026-12-16T09:00:00Z');
    expect(mergePending(fresh, onScreen, new Set())).toEqual(fresh);
  });
});

describe('one clip read back', () => {
  it('keeps only the list fields and the thumbnail already on screen', () => {
    const item = toListItem({
      id: 'a', title: 'Big save', executionStatus: 'COMPLETED', approvalStatus: 'APPROVED', renderScript: 'x'.repeat(50),
      creator: { id: 'cr', displayName: 'Sam', avatarUrl: null, email: 'kept out' },
      publishPosts: [{ id: 'p', platform: 'TIKTOK', status: 'SCHEDULED', scheduledFor: '2026-12-17T18:00:00Z', socialAccount: { id: 's' } }],
    }, { thumbnailUrl: 'https://thumb' } as never);
    expect(item.thumbnailUrl).toBe('https://thumb');
    expect('renderScript' in item).toBe(false);
    expect(item.creator).toEqual({ id: 'cr', displayName: 'Sam', avatarUrl: null });
    expect(item.publishPosts?.[0]).toEqual({ id: 'p', platform: 'TIKTOK', status: 'SCHEDULED', publishedAt: null, scheduledFor: '2026-12-17T18:00:00Z', errorMessage: null });
  });
});

describe('bulk download', () => {
  const clip = (id: string, executionStatus = 'COMPLETED') => ({ id, executionStatus });

  it('saves finished clips in turn with progress, skipping unfinished ones', async () => {
    const saved: number[] = [];
    const messages: string[] = [];
    const waits: number[] = [];
    const count = await downloadInTurn([clip('a'), clip('b', 'RUNNING'), clip('c')], async (i) => { saved.push(i); return true; },
      (m) => messages.push(m), async (ms) => { waits.push(ms); });
    expect(saved).toEqual([0, 2]);
    expect(count).toBe(2);
    expect(messages).toEqual(['Downloading 1 of 2', 'Downloading 2 of 2']);
    expect(waits).toEqual([400]);
  });

  it('stops at 20 and says so', async () => {
    const many = Array.from({ length: 25 }, (_, i) => clip(`c${i}`));
    const messages: string[] = [];
    let saves = 0;
    await downloadInTurn(many, async () => { saves += 1; return true; }, (m) => messages.push(m), async () => undefined);
    expect(saves).toBe(MAX_BULK_DOWNLOADS);
    expect(messages).toEqual(['Download up to 20 at a time. The first 20 are downloading.']);
  });
});
