import { describe, expect, it } from 'vitest';
import { FAST_MS, refreshEvery, SLOW_MS } from './calendar-refresh';

const now = Date.parse('2026-01-01T12:00:00Z');
const at = (offsetMs: number) => new Date(now + offsetMs).toISOString();

describe('refreshEvery', () => {
  it('rests when every post is settled', () => {
    expect(refreshEvery([], now)).toBeNull();
    expect(refreshEvery([{ status: 'PUBLISHED_LIVE', scheduledFor: at(-1000) }, { status: 'FAILED', scheduledFor: at(60_000) }], now)).toBeNull();
  });
  it('looks closely around the time a post goes out', () => {
    expect(refreshEvery([{ status: 'SCHEDULED', scheduledFor: at(60_000) }], now)).toBe(FAST_MS);
    expect(refreshEvery([{ status: 'SCHEDULED', scheduledFor: at(-60_000) }], now)).toBe(FAST_MS);
    expect(refreshEvery([{ status: 'PUBLISHING', scheduledFor: null }], now)).toBe(FAST_MS);
  });
  it('looks now and then at posts that are far off or held back', () => {
    expect(refreshEvery([{ status: 'SCHEDULED', scheduledFor: at(3_600_000) }], now)).toBe(SLOW_MS);
    expect(refreshEvery([{ status: 'SCHEDULED', scheduledFor: at(-3_600_000) }], now)).toBe(SLOW_MS);
  });
});
