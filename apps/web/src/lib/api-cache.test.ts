import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { clearApiCache, invalidatesCache, isCacheablePath, TTL_MS } from './api-cache';
import { apiRequest } from './saas-types';

// The web tests run without the app's `@/` path alias, so saas-types' own imports are pointed at the real files.
// The cache is the same module instance the test imports, so clearApiCache here clears what apiRequest keeps.
vi.mock('@/lib/humanize', () => import('./humanize'));
vi.mock('@/lib/active-workspace', () => import('./active-workspace'));
vi.mock('@/lib/api-cache', () => import('./api-cache'));

/** A fetch stand-in that answers every call with a fresh body and counts the calls per method and path. */
function stubFetch() {
  const calls: string[] = [];
  let answer = 0;
  const fetchMock = vi.fn(async (url: string, init?: RequestInit) => {
    const path = url.replace(/^https?:\/\/[^/]+/, '');
    calls.push(`${init?.method ?? 'GET'} ${path}`);
    answer += 1;
    const body = { success: true, data: { answer } };
    return new Response(JSON.stringify(body), { status: 200, headers: { 'Content-Type': 'application/json' } });
  });
  vi.stubGlobal('fetch', fetchMock);
  return { calls, fetchMock };
}

const count = (calls: string[], call: string) => calls.filter((c) => c === call).length;

beforeEach(() => {
  clearApiCache();
  vi.useFakeTimers({ toFake: ['Date'] });
  vi.setSystemTime(new Date(2026, 11, 15, 12, 0, 0));
});

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
  clearApiCache();
});

describe('which paths may be cached', () => {
  it('allows only creators, social accounts and the automation settings', () => {
    expect(isCacheablePath('/api/v1/creators')).toBe(true);
    expect(isCacheablePath('/api/v1/social-accounts')).toBe(true);
    expect(isCacheablePath('/api/v1/workspace/automation')).toBe(true);
    expect(isCacheablePath('/api/v1/clips')).toBe(false);
    expect(isCacheablePath('/api/v1/clips/summary')).toBe(false);
    expect(isCacheablePath('/api/v1/publish-queue')).toBe(false);
    expect(isCacheablePath('/api/v1/monitor/videos')).toBe(false);
    expect(isCacheablePath('/api/v1/creators/abc')).toBe(false);
  });

  it('clears on any change under creators, social accounts, workspace or routes', () => {
    expect(invalidatesCache('POST', '/api/v1/creators')).toBe(true);
    expect(invalidatesCache('PATCH', '/api/v1/social-accounts/a1')).toBe(true);
    expect(invalidatesCache('PATCH', '/api/v1/workspace/automation')).toBe(true);
    expect(invalidatesCache('DELETE', '/api/v1/routes/r1')).toBe(true);
    expect(invalidatesCache('GET', '/api/v1/creators')).toBe(false);
    expect(invalidatesCache('POST', '/api/v1/clips/c1/decision')).toBe(false);
    expect(invalidatesCache('POST', '/api/v1/workspaces-elsewhere')).toBe(false);
  });
});

describe('apiRequest with cache', () => {
  it('answers from the cache within 10 seconds and asks again after', async () => {
    const { calls } = stubFetch();
    const first = await apiRequest<{ answer: number }>('/api/v1/creators', { token: 't', cache: true });
    vi.setSystemTime(Date.now() + TTL_MS - 1);
    const second = await apiRequest<{ answer: number }>('/api/v1/creators', { token: 't', cache: true });
    expect(second.json.data).toEqual(first.json.data);
    expect(count(calls, 'GET /api/v1/creators')).toBe(1);

    vi.setSystemTime(Date.now() + 2);
    const third = await apiRequest<{ answer: number }>('/api/v1/creators', { token: 't', cache: true });
    expect(third.json.data?.answer).not.toBe(first.json.data?.answer);
    expect(count(calls, 'GET /api/v1/creators')).toBe(2);
  });

  it('is opt-in: a call without the flag always asks the server', async () => {
    const { calls } = stubFetch();
    await apiRequest('/api/v1/creators', { token: 't', cache: true });
    await apiRequest('/api/v1/creators', { token: 't' });
    expect(count(calls, 'GET /api/v1/creators')).toBe(2);
  });

  it('never caches clips, the publish queue or the monitor, even when asked', async () => {
    const { calls } = stubFetch();
    for (const path of ['/api/v1/clips?view=list', '/api/v1/publish-queue', '/api/v1/monitor/videos']) {
      await apiRequest(path, { token: 't', cache: true });
      await apiRequest(path, { token: 't', cache: true });
      expect(count(calls, `GET ${path}`)).toBe(2);
    }
  });

  it('keys by sign-in, so another token does not get the kept answer', async () => {
    const { calls } = stubFetch();
    await apiRequest('/api/v1/social-accounts', { token: 'a', cache: true });
    await apiRequest('/api/v1/social-accounts', { token: 'b', cache: true });
    expect(count(calls, 'GET /api/v1/social-accounts')).toBe(2);
  });

  it('shares one request between identical calls made at the same time', async () => {
    const { calls } = stubFetch();
    const [a, b, c] = await Promise.all([
      apiRequest<{ answer: number }>('/api/v1/workspace/automation', { token: 't', cache: true }),
      apiRequest<{ answer: number }>('/api/v1/workspace/automation', { token: 't', cache: true }),
      apiRequest<{ answer: number }>('/api/v1/workspace/automation', { token: 't', cache: true }),
    ]);
    expect(count(calls, 'GET /api/v1/workspace/automation')).toBe(1);
    expect(a.json.data).toEqual(b.json.data);
    expect(b.json.data).toEqual(c.json.data);
    // Each caller gets its own outer objects.
    expect(a.json).not.toBe(b.json);
  });

  it('clears kept answers after a change to a related path', async () => {
    const { calls } = stubFetch();
    await apiRequest('/api/v1/workspace/automation', { token: 't', cache: true });
    await apiRequest('/api/v1/social-accounts', { token: 't', cache: true });
    await apiRequest('/api/v1/workspace/automation', { method: 'PATCH', token: 't', body: { autoPublishEnabled: true } });
    await apiRequest('/api/v1/workspace/automation', { token: 't', cache: true });
    await apiRequest('/api/v1/social-accounts', { token: 't', cache: true });
    expect(count(calls, 'GET /api/v1/workspace/automation')).toBe(2);
    expect(count(calls, 'GET /api/v1/social-accounts')).toBe(2);
  });

  it('keeps answers after a change somewhere unrelated', async () => {
    const { calls } = stubFetch();
    await apiRequest('/api/v1/creators', { token: 't', cache: true });
    await apiRequest('/api/v1/clips/c1/decision', { method: 'POST', token: 't', body: { decision: 'APPROVED' } });
    await apiRequest('/api/v1/creators', { token: 't', cache: true });
    expect(count(calls, 'GET /api/v1/creators')).toBe(1);
  });

  it('does not keep an answer from a request that was on its way during a change', async () => {
    const { calls } = stubFetch();
    const pending = apiRequest('/api/v1/creators', { token: 't', cache: true });
    await apiRequest('/api/v1/creators', { method: 'POST', token: 't', body: { handle: 'x' } });
    await pending;
    await apiRequest('/api/v1/creators', { token: 't', cache: true });
    expect(count(calls, 'GET /api/v1/creators')).toBe(2);
  });

  it('does not keep failed answers', async () => {
    const calls: string[] = [];
    vi.stubGlobal('fetch', vi.fn(async (url: string) => {
      calls.push(url);
      return new Response(JSON.stringify({ success: false, error: 'Try again.' }), { status: 503 });
    }));
    await apiRequest('/api/v1/creators', { token: 't', cache: true });
    await apiRequest('/api/v1/creators', { token: 't', cache: true });
    expect(calls).toHaveLength(2);
  });

  it('forgets everything when cleared (sign-out, workspace switch)', async () => {
    const { calls } = stubFetch();
    await apiRequest('/api/v1/creators', { token: 't', cache: true });
    clearApiCache();
    await apiRequest('/api/v1/creators', { token: 't', cache: true });
    expect(count(calls, 'GET /api/v1/creators')).toBe(2);
  });
});
