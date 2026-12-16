import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

// The web tests run without the app's `@/` path alias, and the cache only needs apiRequest, so the whole
// client is replaced by a counter that answers each media-url request with a link named after the clip.
const apiRequest = vi.fn();
vi.mock('@/lib/saas-types', () => ({ apiRequest: (...args: unknown[]) => apiRequest(...args) }));

const { clearMediaUrls, dropMediaUrl, getMediaUrl, MEDIA_URL_FRESH_MS, peekMediaUrl, prefetchMediaUrls } = await import('./media-url-cache');

const answer = (signedUrl: string | null) => ({ ok: true, status: 200, json: { success: true, data: { signedUrl } } });
const linkFor = (path: string) => `https://media.test/${path.split('/')[4]}.mp4`;

beforeEach(() => {
  clearMediaUrls();
  apiRequest.mockReset();
  apiRequest.mockImplementation(async (path: string) => answer(linkFor(path)));
  vi.useFakeTimers({ toFake: ['Date'] });
});

afterEach(() => {
  vi.useRealTimers();
});

describe('Media link cache', () => {
  it('reuses a link within 10 minutes', async () => {
    expect(await getMediaUrl('t', 'c1')).toBe('https://media.test/c1.mp4');
    vi.setSystemTime(Date.now() + MEDIA_URL_FRESH_MS - 1000);
    expect(await getMediaUrl('t', 'c1')).toBe('https://media.test/c1.mp4');
    expect(peekMediaUrl('c1')).toBe('https://media.test/c1.mp4');
    expect(apiRequest).toHaveBeenCalledTimes(1);
    expect(apiRequest).toHaveBeenCalledWith('/api/v1/clips/c1/media-url', { token: 't' });
  });

  it('asks again once a link is 10 minutes old', async () => {
    await getMediaUrl('t', 'c1');
    vi.setSystemTime(Date.now() + MEDIA_URL_FRESH_MS);
    expect(peekMediaUrl('c1')).toBeNull();
    await getMediaUrl('t', 'c1');
    expect(apiRequest).toHaveBeenCalledTimes(2);
  });

  it('makes one request for two asks at the same moment', async () => {
    const [a, b] = await Promise.all([getMediaUrl('t', 'c1'), getMediaUrl('t', 'c1')]);
    expect(a).toBe('https://media.test/c1.mp4');
    expect(b).toBe(a);
    expect(apiRequest).toHaveBeenCalledTimes(1);
  });

  it('does not keep a missing link, so a clip that finishes rendering plays on the next ask', async () => {
    apiRequest.mockImplementationOnce(async () => answer(null));
    expect(await getMediaUrl('t', 'c1')).toBeNull();
    expect(peekMediaUrl('c1')).toBeNull();
    expect(await getMediaUrl('t', 'c1')).toBe('https://media.test/c1.mp4');
    expect(apiRequest).toHaveBeenCalledTimes(2);
  });

  it('does not keep a failed request', async () => {
    apiRequest.mockImplementationOnce(async () => ({ ok: false, status: 500, json: { error: 'Something went wrong' } }));
    expect(await getMediaUrl('t', 'c1')).toBeNull();
    apiRequest.mockImplementationOnce(async () => { throw new Error('offline'); });
    expect(await getMediaUrl('t', 'c1')).toBeNull();
    expect(await getMediaUrl('t', 'c1')).toBe('https://media.test/c1.mp4');
  });

  it('asks nothing without a sign-in', async () => {
    expect(await getMediaUrl(null, 'c1')).toBeNull();
    prefetchMediaUrls(null, ['c1']);
    expect(apiRequest).not.toHaveBeenCalled();
  });

  it('prefetch skips clips already kept or being fetched, and repeated ids', async () => {
    await getMediaUrl('t', 'c1');
    const pending = getMediaUrl('t', 'c2');
    prefetchMediaUrls('t', ['c1', 'c2', 'c3', 'c3']);
    await pending;
    await vi.waitFor(() => expect(peekMediaUrl('c3')).toBe('https://media.test/c3.mp4'));
    expect(apiRequest.mock.calls.map(([path]) => path)).toEqual([
      '/api/v1/clips/c1/media-url',
      '/api/v1/clips/c2/media-url',
      '/api/v1/clips/c3/media-url',
    ]);
  });

  it('does not keep an answer that lands after the cache was cleared', async () => {
    let release: (v: unknown) => void = () => {};
    apiRequest.mockImplementationOnce(() => new Promise((resolve) => { release = resolve; }));
    const late = getMediaUrl('t', 'c1');
    clearMediaUrls();
    release(answer('https://media.test/old-session.mp4'));
    expect(await late).toBe('https://media.test/old-session.mp4');
    expect(peekMediaUrl('c1')).toBeNull();
  });

  it('fetches a new link after one clip is dropped, and keeps the others', async () => {
    await getMediaUrl('t', 'c1');
    await getMediaUrl('t', 'c2');
    dropMediaUrl('c1');
    expect(peekMediaUrl('c1')).toBeNull();
    expect(peekMediaUrl('c2')).toBe('https://media.test/c2.mp4');
    await getMediaUrl('t', 'c1');
    expect(apiRequest).toHaveBeenCalledTimes(3);
  });
});
