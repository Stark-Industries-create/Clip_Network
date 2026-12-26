import { beforeEach, describe, expect, it, vi } from 'vitest';

const apiRequest = vi.fn();
vi.mock('./saas-types', () => ({ apiRequest: (...args: unknown[]) => apiRequest(...args) }));
const { forgetReplay, limitSpent, readReplay } = await import('./replay-preview');

describe('Reading a pasted video ahead of time', () => {
  beforeEach(() => { forgetReplay(); apiRequest.mockReset(); });

  it('asks once for the paste box and the page that opens next', async () => {
    apiRequest.mockResolvedValue({ ok: true, status: 200, json: { data: {} } });
    const first = readReplay('https://youtu.be/aaaaaaaaaaa', 't');
    expect(readReplay(' https://youtu.be/aaaaaaaaaaa ', 't')).toBe(first);
    await first;
    void readReplay('https://youtu.be/aaaaaaaaaaa', 't');
    expect(apiRequest).toHaveBeenCalledTimes(1);
  });

  it('asks again after a refusal, for another video and once a run started', async () => {
    apiRequest.mockResolvedValueOnce({ ok: false, status: 503, json: {} }).mockResolvedValue({ ok: true, status: 200, json: { data: {} } });
    await readReplay('https://youtu.be/aaaaaaaaaaa', 't');
    await readReplay('https://youtu.be/aaaaaaaaaaa', 't');
    await readReplay('https://youtu.be/bbbbbbbbbbb', 't');
    forgetReplay();
    await readReplay('https://youtu.be/bbbbbbbbbbb', 't');
    expect(apiRequest).toHaveBeenCalledTimes(4);
  });
});

describe('limitSpent', () => {
  it('stops a run only when nothing of it fits, whatever the length of the video', () => {
    expect(limitSpent({ clipsLeft: 4, maxSegmentSec: 0 })).toBe('time');
    expect(limitSpent({ clipsLeft: 0, maxSegmentSec: 3600 })).toBe('clips');
    expect(limitSpent({ clipsLeft: 1, maxSegmentSec: 600 })).toBeNull();
  });
});
