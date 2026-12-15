import { beforeEach, describe, expect, it } from 'vitest';
import { recordRoute, resetRouteStats, routeKey, routeSummary } from '../services/route-stats.js';

describe('Route timings', () => {
  beforeEach(() => resetRouteStats());

  it('keys by route template and puts every 404 under one key', () => {
    expect(routeKey('GET', '/api/v1/clips/:id', 200)).toBe('GET /api/v1/clips/:id');
    expect(routeKey('GET', undefined, 404)).toBe('GET (not found)');
    expect(routeKey('GET', '/api/v1/clips/:id', 404)).toBe('GET (not found)');
  });

  it('gives typical and slowest-5% times, response size and server error share, slowest route first', () => {
    for (let i = 1; i <= 100; i++) recordRoute('GET /fast', i, 1000, 200);
    recordRoute('GET /slow', 900, 50, 500);
    recordRoute('GET /slow', 100, 50, 200);
    const [slow, fast] = routeSummary();
    expect(slow).toMatchObject({ route: 'GET /slow', count: 2, p95Ms: 900, errorPct: 50 });
    expect(fast).toMatchObject({ route: 'GET /fast', count: 100, p50Ms: 50, p95Ms: 95, p95Bytes: 1000, errorPct: 0 });
  });

  it('keeps the last 200 samples per route and ignores bad durations', () => {
    for (let i = 0; i < 300; i++) recordRoute('GET /a', i < 100 ? 10_000 : 1, 0, 200);
    recordRoute('GET /a', Number.NaN, 0, 200);
    const [a] = routeSummary();
    expect(a).toMatchObject({ count: 300, p95Ms: 1 });
  });
});
