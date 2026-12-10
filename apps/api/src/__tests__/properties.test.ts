import { describe, expect, it } from 'vitest';
import fc from 'fast-check';
import { assertPublicUrl, assertSafeExternalUrl, isAllowedSourceUrl, isPrivateAddress, SOURCE_PLATFORM_HOSTS } from '../auth.js';
import { base32Decode, base32Encode, totp, verifyTotp } from '../totp.js';
import { signDodoWebhook, verifyDodoWebhook } from '../integrations/dodo.js';
import { dodoAmountCents } from '../services/dodo-billing.js';
import { analysisMaxFailures, analysisRetryDelayMs } from '../engines/editing/source-automation.js';
import { planByteRanges } from '../engines/editing/fast-audio.js';
import { pickFragments, sectionMuxArgs, type SidxReference } from '../engines/editing/fast-section.js';
import { mergeStageSummaries, suggestedReplicas } from '../services/queue-metrics.js';
import { percentile } from '../services/stage-stats.js';
import { poolSize, pgPoolConfig } from '../db.js';
import { applyBillingStanding, PAST_DUE_GRACE_MS } from '../billing-period.js';
import { whisperDeviceArgs } from '../engines/editing/speech-timing.js';

/**
 * Properties: each holds for every input fast-check generates (and shrinks to the smallest failing one).
 * Every block names the bug or rule it guards, so a regression points back to why the rule exists.
 */
const RUNS = { numRuns: 300 };

const octet = fc.integer({ min: 0, max: 255 });
/** An IPv4 address inside one of the private, reserved or special ranges. */
const privateV4 = fc.oneof(
  fc.tuple(fc.constant(10), octet, octet, octet),
  fc.tuple(fc.constant(127), octet, octet, octet),
  fc.tuple(fc.constant(0), octet, octet, octet),
  fc.tuple(fc.constant(169), fc.constant(254), octet, octet),
  fc.tuple(fc.constant(172), fc.integer({ min: 16, max: 31 }), octet, octet),
  fc.tuple(fc.constant(192), fc.constant(168), octet, octet),
  fc.tuple(fc.constant(100), fc.integer({ min: 64, max: 127 }), octet, octet),
  fc.tuple(fc.integer({ min: 224, max: 255 }), octet, octet, octet),
).map((parts) => parts.join('.'));

describe('SSRF guards (fixed: IPv4-mapped IPv6 forms, numeric hosts, DNS failures that passed)', () => {
  it('treats every private IPv4 address as private, in every notation that reaches it', () => {
    fc.assert(fc.property(privateV4, (ip) => {
      const [a, b, c, d] = ip.split('.').map(Number) as [number, number, number, number];
      const hex = `::ffff:${((a << 8) | b).toString(16)}:${((c << 8) | d).toString(16)}`;
      expect(isPrivateAddress(ip)).toBe(true);
      expect(isPrivateAddress(`::ffff:${ip}`)).toBe(true);
      expect(isPrivateAddress(hex)).toBe(true);
      expect(assertSafeExternalUrl(`http://${ip}/x`).safe).toBe(false);
      expect(assertSafeExternalUrl(`http://[${hex}]/x`).safe).toBe(false);
      // The same address written as one decimal number.
      expect(assertSafeExternalUrl(`http://${((a * 256 + b) * 256 + c) * 256 + d}/`).safe).toBe(false);
    }), RUNS);
  });

  it('refuses a public name when any of its addresses is private, or when it cannot be resolved', async () => {
    await fc.assert(fc.asyncProperty(fc.array(privateV4, { minLength: 1, maxLength: 3 }), fc.boolean(), async (privates, fails) => {
      const resolve = async () => {
        if (fails) throw new Error('ENOTFOUND');
        return [{ address: '93.184.216.34' }, ...privates.map((address) => ({ address }))];
      };
      expect((await assertPublicUrl('https://example.com/channel', resolve)).safe).toBe(false);
    }), { numRuns: 100 });
  });
});

describe('Recording download allowlist (fixed: any URL reached yt-dlp)', () => {
  it('allows only https links without credentials or a port on the platform or storage hosts', () => {
    const host = fc.oneof(fc.constantFrom(...SOURCE_PLATFORM_HOSTS), fc.domain());
    fc.assert(fc.property(host, fc.boolean(), fc.boolean(), fc.boolean(), fc.webPath(), (h, http, creds, port, path) => {
      const url = `${http ? 'http' : 'https'}://${creds ? 'u:p@' : ''}${h}${port ? ':8443' : ''}${path}`;
      const allowed = !http && !creds && !port && SOURCE_PLATFORM_HOSTS.includes(h.toLowerCase());
      expect(isAllowedSourceUrl(url, [])).toBe(allowed);
    }), RUNS);
  });
});

describe('Two-step sign-in codes', () => {
  const secret = fc.uint8Array({ minLength: 10, maxLength: 32 }).map((bytes) => base32Encode(Buffer.from(bytes)));
  // Times well past the epoch, so the step before exists.
  const time = fc.integer({ min: 1_000_000_000_000, max: 4_000_000_000_000 });

  it('round-trips base32', () => {
    fc.assert(fc.property(fc.uint8Array({ maxLength: 64 }), (bytes) => {
      expect([...base32Decode(base32Encode(Buffer.from(bytes)))]).toEqual([...bytes]);
    }), RUNS);
  });

  it('accepts a code one step either side, never two steps away, and never the same step twice', () => {
    fc.assert(fc.property(secret, time, (s, t) => {
      const key = base32Decode(s);
      const code = totp(key, t);
      const step = verifyTotp(s, code, t);
      expect(step).not.toBeNull();
      expect(verifyTotp(s, code, t + 30_000)).not.toBeNull();
      expect(verifyTotp(s, code, t - 30_000)).not.toBeNull();
      // Replay: once a step is used, the same code is refused.
      expect(verifyTotp(s, code, t, { afterStep: step })).toBeNull();
      // Two steps away the code must not work, unless that step happens to produce the same digits.
      const later = t + 90_000;
      if (totp(key, later - 30_000) !== code && totp(key, later) !== code && totp(key, later + 30_000) !== code) {
        expect(verifyTotp(s, code, later)).toBeNull();
      }
    }), RUNS);
  });
});

describe('Dodo Payments webhooks (a forged or replayed webhook must never change a plan)', () => {
  // Standard Webhooks secrets are whsec_ + base64 of random bytes.
  const secret = fc.uint8Array({ minLength: 8, maxLength: 48 }).map((bytes) => `whsec_${Buffer.from(bytes).toString('base64')}`);
  const body = fc.record({ type: fc.string({ minLength: 1 }), timestamp: fc.string(), data: fc.record({ subscription_id: fc.string({ minLength: 1 }) }) })
    .map((event) => JSON.stringify(event));
  const id = fc.string({ minLength: 1, maxLength: 40 }).filter((value) => !/\s/.test(value));
  const now = 1_800_000_000_000;

  it('accepts exactly what was signed with the secret, recently', () => {
    fc.assert(fc.property(secret, body, id, fc.integer({ min: -299, max: 299 }), (s, b, eventId, skew) => {
      const ts = Math.floor(now / 1000) + skew;
      expect(verifyDodoWebhook(b, signDodoWebhook(b, s, eventId, ts), now, s)?.event_id).toBe(eventId);
    }), RUNS);
  });

  it('refuses any change to the body, another secret, or an old signature', () => {
    fc.assert(fc.property(secret, secret, body, id, fc.nat(), fc.integer({ min: 301, max: 10_000_000 }), (s, other, b, eventId, at, age) => {
      const ts = Math.floor(now / 1000);
      const headers = signDodoWebhook(b, s, eventId, ts);
      const i = at % b.length;
      const tampered = b.slice(0, i) + String.fromCharCode(b.charCodeAt(i) ^ 1) + b.slice(i + 1);
      expect(() => verifyDodoWebhook(tampered, headers, now, s)).toThrow();
      // The event ID is signed too: a valid body replayed under another ID is refused.
      expect(() => verifyDodoWebhook(b, { ...headers, id: `${eventId}x` }, now, s)).toThrow();
      if (other !== s) expect(() => verifyDodoWebhook(b, signDodoWebhook(b, other, eventId, ts), now, s)).toThrow();
      expect(() => verifyDodoWebhook(b, signDodoWebhook(b, s, eventId, ts - age), now, s)).toThrow(/Stale/);
      expect(() => verifyDodoWebhook(b, signDodoWebhook(b, s, eventId, ts + age), now, s)).toThrow(/Stale/);
    }), RUNS);
  });

  it('reads any amount as a whole, non-negative number of cents', () => {
    fc.assert(fc.property(fc.oneof(fc.string(), fc.integer().map(String), fc.double().map(String)), (value) => {
      const cents = dodoAmountCents(value);
      expect(Number.isInteger(cents) && cents >= 0).toBe(true);
    }), RUNS);
  });
});

describe('Analysis retries (fixed: a broken recording retried every 10 minutes forever)', () => {
  it('waits at least 10 minutes, never longer than 6 hours, and never less than the time before', () => {
    fc.assert(fc.property(fc.integer({ min: 1, max: 10_000 }), (n) => {
      const delay = analysisRetryDelayMs(n);
      expect(delay).toBeGreaterThanOrEqual(10 * 60_000);
      expect(delay).toBeLessThanOrEqual(6 * 3_600_000);
      expect(analysisRetryDelayMs(n + 1)).toBeGreaterThanOrEqual(delay);
    }), RUNS);
  });

  it('always stops after a bounded number of failures, whatever the setting says', () => {
    fc.assert(fc.property(fc.string(), (value) => {
      const cap = analysisMaxFailures({ ANALYSIS_MAX_FAILURES: value });
      expect(Number.isInteger(cap) && cap >= 1 && cap <= 50).toBe(true);
    }), RUNS);
  });
});

describe('Parallel range downloads (audio and clip sections)', () => {
  it('cover every byte exactly once, in pieces no larger than asked', () => {
    // Pieces of at least 1/2000 of the file, so one run stays at a few thousand ranges.
    const sizeAndPiece = fc.integer({ min: 0, max: 50_000_000 }).chain((size) =>
      fc.tuple(fc.constant(size), fc.integer({ min: Math.max(1, Math.ceil(size / 2000)), max: Math.max(1, size + 10) })));
    fc.assert(fc.property(sizeAndPiece, ([size, piece]) => {
      const ranges = planByteRanges(size, piece);
      let next = 0;
      for (const { from, to } of ranges) {
        expect(from).toBe(next);
        expect(to).toBeGreaterThanOrEqual(from);
        expect(to - from + 1).toBeLessThanOrEqual(piece);
        next = to + 1;
      }
      expect(next).toBe(size);
    }), RUNS);
  });

  /** A fragment index: contiguous fragments from byte 1000 and time 0. */
  const fragments = fc.array(fc.record({ size: fc.integer({ min: 1, max: 5_000_000 }), dur: fc.double({ min: 0.5, max: 10, noNaN: true }) }), { minLength: 1, maxLength: 200 })
    .map((list) => {
      const refs: SidxReference[] = [];
      let offset = 1000;
      let time = 0;
      for (const { size, dur } of list) {
        refs.push({ offset, size, startSec: time, durationSec: dur });
        offset += size;
        time += dur;
      }
      return refs;
    });

  it('fetch fragments that cover the whole section and start no later than it', () => {
    fc.assert(fc.property(fragments, fc.double({ min: 0, max: 1, noNaN: true }), fc.double({ min: 0.01, max: 60, noNaN: true }), (refs, at, length) => {
      const end = refs.at(-1)!.startSec + refs.at(-1)!.durationSec;
      const from = at * end * 0.99;
      const to = Math.min(end, from + length);
      const span = pickFragments(refs, from, to)!;
      expect(span).not.toBeNull();
      expect(span.startSec).toBeLessThanOrEqual(from);
      const last = refs.find((ref) => ref.offset + ref.size - 1 === span.to)!;
      expect(last.startSec + last.durationSec).toBeGreaterThanOrEqual(to - 1e-9);
      expect(span.to).toBeGreaterThanOrEqual(span.from);
    }), RUNS);
  });

  it('cut each partial file from a non-negative offset for exactly the section length', () => {
    fc.assert(fc.property(fc.double({ min: 0, max: 50_000, noNaN: true }), fc.double({ min: 0, max: 20, noNaN: true }), fc.double({ min: 0, max: 20, noNaN: true }), fc.double({ min: 0.1, max: 120, noNaN: true }),
      (from, videoLead, audioLead, length) => {
        const args = sectionMuxArgs({ path: 'v', startSec: Math.max(0, from - videoLead) }, { path: 'a', startSec: Math.max(0, from - audioLead) }, from, from + length, 'o');
        const offsets = args.flatMap((arg, i) => (arg === '-ss' ? [Number(args[i + 1])] : []));
        expect(offsets.every((value) => value >= 0)).toBe(true);
        expect(Number(args[args.indexOf('-t') + 1])).toBeCloseTo(length, 3);
      }), RUNS);
  });
});

describe('Queue metrics', () => {
  it('percentile always returns one of the values, rising with p', () => {
    fc.assert(fc.property(fc.array(fc.integer(), { minLength: 1 }), fc.integer({ min: 0, max: 100 }), fc.integer({ min: 0, max: 100 }), (values, p, q) => {
      const sorted = [...values].sort((a, b) => a - b);
      expect(sorted).toContain(percentile(sorted, p));
      if (p <= q) expect(percentile(sorted, p)!).toBeLessThanOrEqual(percentile(sorted, q)!);
    }), RUNS);
  });

  it('merging workers keeps every run, takes the slowest p95 and a p50 within the workers\' p50s', () => {
    const summary = fc.dictionary(fc.constantFrom('render.download', 'analysis.audio', 'task.RENDER'),
      fc.record({ n: fc.integer({ min: 1, max: 200 }), p50: fc.integer({ min: 0, max: 100_000 }), p95: fc.integer({ min: 0, max: 100_000 }) }));
    fc.assert(fc.property(fc.array(summary, { maxLength: 8 }), (summaries) => {
      const merged = mergeStageSummaries(summaries);
      for (const [stage, row] of Object.entries(merged)) {
        const rows = summaries.map((s) => s[stage]).filter((r): r is NonNullable<typeof r> => !!r);
        expect(row.n).toBe(rows.reduce((sum, r) => sum + r.n, 0));
        expect(row.p95).toBe(Math.max(...rows.map((r) => r.p95)));
        expect(row.p50!).toBeGreaterThanOrEqual(Math.min(...rows.map((r) => r.p50)) - 1);
        expect(row.p50!).toBeLessThanOrEqual(Math.max(...rows.map((r) => r.p50)) + 1);
      }
    }), RUNS);
  });
});

describe('Database pools (fixed: Prisma\'s per-CPU default ran Postgres out of connections)', () => {
  it('always gives a bounded pool and keeps every other URL parameter', () => {
    fc.assert(fc.property(fc.constantFrom('api', 'worker') as fc.Arbitrary<'api' | 'worker'>, fc.string(), fc.string(), (role, size, concurrency) => {
      const pool = poolSize(role, { DATABASE_POOL_SIZE: size, WORKER_CONCURRENCY: concurrency });
      expect(Number.isInteger(pool) && pool >= 1 && pool <= 200).toBe(true);
    }), RUNS);
    fc.assert(fc.property(fc.dictionary(fc.stringMatching(/^[a-z_]{1,12}$/), fc.stringMatching(/^[a-z0-9]{1,12}$/)), fc.integer({ min: 1, max: 200 }), (params, size) => {
      const base = new URL('postgresql://u:p@db:5432/app');
      for (const [key, value] of Object.entries(params)) base.searchParams.set(key, value);
      const pool = pgPoolConfig(base.href, size);
      // Every other parameter reaches PostgreSQL unchanged; the pool settings do not.
      const out = new URL(pool.connectionString);
      for (const [key, value] of Object.entries(params)) {
        if (key !== 'connection_limit' && key !== 'pool_timeout') expect(out.searchParams.get(key)).toBe(value);
      }
      expect(out.searchParams.has('connection_limit') || out.searchParams.has('pool_timeout')).toBe(false);
      expect(Number.isInteger(pool.max) && pool.max >= 1).toBe(true);
      expect(pool.connectionTimeoutMillis).toBeGreaterThan(0);
    }), RUNS);
  });
});

describe('Billing standing (fixed: an overdue workspace kept paid limits forever)', () => {
  const tiers = fc.constantFrom('FREE', 'STARTER', 'PRO', 'ENTERPRISE');
  const statuses = fc.constantFrom('ACTIVE', 'PAST_DUE', 'CANCELLED');
  it('never raises a limit, holds cancelled and long-overdue workspaces to Free, and leaves the rest alone', () => {
    fc.assert(fc.property(tiers, statuses, fc.integer({ min: 0, max: 100_000 }), fc.option(fc.integer({ min: 0, max: 60 * 86_400_000 })), (planTier, subscriptionStatus, limit, overdueFor) => {
      const now = new Date('2026-12-01T00:00:00Z');
      const since = overdueFor === null ? null : new Date(now.getTime() - overdueFor);
      const result = applyBillingStanding({ planTier, subscriptionStatus, monthlyClipLimit: limit }, since, now);
      expect(result.monthlyClipLimit).toBeLessThanOrEqual(limit);
      const lapsed = subscriptionStatus === 'CANCELLED' || (subscriptionStatus === 'PAST_DUE' && overdueFor !== null && overdueFor > PAST_DUE_GRACE_MS);
      if (lapsed) expect(result.planTier).toBe('FREE');
      else expect(result).toEqual({ planTier, subscriptionStatus, monthlyClipLimit: limit });
    }), RUNS);
  });
});

describe('Whisper device', () => {
  it('passes exactly one device flag for any setting', () => {
    fc.assert(fc.property(fc.string(), (value) => {
      const args = whisperDeviceArgs({ WHISPER_GPU: value });
      expect(args).toHaveLength(1);
      expect(['-ng', '-nfa']).toContain(args[0]);
    }), RUNS);
  });
});

describe('worker autoscaling (queue-depth replica suggestion)', () => {
  const queue = fc.record({
    waitingAnalyses: fc.nat(500), waitingRenders: fc.nat(5000),
    analysisP50Ms: fc.option(fc.integer({ min: 1000, max: 3_600_000 }), { nil: null }),
    renderP50Ms: fc.option(fc.integer({ min: 1000, max: 600_000 }), { nil: null }),
    replicas: fc.nat(50), activeTasks: fc.nat(400), concurrency: fc.integer({ min: 1, max: 32 }),
    targetDrainSec: fc.integer({ min: 0, max: 7200 }),
  });

  it('is at least one, clears the backlog in time when capacity is the limit, and never drops for more work', () => {
    fc.assert(fc.property(queue, fc.nat(1000), (input, more) => {
      const out = suggestedReplicas(input);
      expect(out.replicas).toBeGreaterThanOrEqual(1);
      expect(Number.isInteger(out.replicas)).toBe(true);
      const limitedByPlans = input.waitingAnalyses + input.waitingRenders > 0 && input.replicas > 0
        && input.activeTasks < input.replicas * input.concurrency;
      if (!limitedByPlans) {
        // Enough slots to finish the waiting work within the target, and to keep the tasks already running.
        expect(out.replicas * input.concurrency * Math.max(60, input.targetDrainSec)).toBeGreaterThanOrEqual(out.workSec - 1);
        expect(out.replicas * input.concurrency).toBeGreaterThanOrEqual(input.activeTasks);
      } else {
        expect(out.replicas).toBe(input.replicas);
      }
      expect(suggestedReplicas({ ...input, waitingRenders: input.waitingRenders + more }).replicas).toBeGreaterThanOrEqual(out.replicas);
    }), RUNS);
  });
});
