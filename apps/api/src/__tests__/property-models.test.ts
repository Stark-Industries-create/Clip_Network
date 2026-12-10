import { execFileSync } from 'node:child_process';
import { createRequire } from 'node:module';
import { mkdirSync, rmSync } from 'node:fs';
import { DatabaseSync } from 'node:sqlite';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import fc from 'fast-check';
import { PrismaClient } from '@prisma/client';
import { prismaClientFor } from '../db.js';
import { handleDodoEvent } from '../services/dodo-billing.js';
import type { DodoEvent } from '../integrations/dodo.js';
import { rechargeClipQuota, refundClipQuota } from '../billing-period.js';
import { buildServer } from '../server.js';
import { generateOpaqueToken, sha256Hex } from '../auth.js';

/**
 * Model-based properties against a real database: random sequences of operations, checked against a simple
 * model of what the outcome must be.
 */
const DB_PATH = join(process.cwd(), 'data', `test-property-models-${process.pid}.db`);
const DB_URL = `file:${DB_PATH.replace(/\\/g, '/')}`;

let prisma: PrismaClient;
let seq = 0;

beforeAll(async () => {
  for (const [key, value] of Object.entries({ DODO_PRODUCT_STARTER: 'pdt_starter', DODO_PRODUCT_PRO: 'pdt_pro', DODO_PRODUCT_ENTERPRISE: 'pdt_ent' })) process.env[key] = value;
  rmSync(DB_PATH, { force: true });
  const prismaCli = createRequire(import.meta.url).resolve('prisma/build/index.js');
  const schema = fileURLToPath(new URL('../../prisma/schema.prisma', import.meta.url));
  const sql = execFileSync(process.execPath, [prismaCli, 'migrate', 'diff', '--from-empty', '--to-schema', schema, '--script'],
    { encoding: 'utf8', env: { ...process.env, DATABASE_URL: DB_URL } });
  mkdirSync(dirname(DB_PATH), { recursive: true });
  const database = new DatabaseSync(DB_PATH);
  try { database.exec(sql); } finally { database.close(); }
  prisma = prismaClientFor(DB_URL);
  await prisma.$connect();
});

afterAll(async () => {
  await prisma?.$disconnect();
  rmSync(DB_PATH, { force: true });
});

async function freshWorkspace() {
  // Taken before the first await: calls made together must not share a number.
  const n = ++seq;
  const user = await prisma.user.create({ data: { email: `model-${n}@test.dev`, name: 'Model', passwordHash: 'x' } });
  const workspace = await prisma.workspace.create({ data: { name: `Model ${n}`, slug: `model-${n}-${Date.now()}` } });
  await prisma.workspaceMember.create({ data: { workspaceId: workspace.id, userId: user.id, role: 'OWNER' } });
  return { workspace, user };
}

// ----------------------------------------------------------------------------------------- Dodo Payments

type Step = { type: string; data: (workspaceId: string) => Record<string, unknown> };
const PRODUCTS = ['pdt_starter', 'pdt_pro', 'pdt_ent'] as const;

/** One subscription's life in the order Dodo produces it: active and paid, maybe plan changes and a failed renewal, maybe cancelled. */
const lifecycle = (sub: string) => fc.record({
  product: fc.constantFrom(...PRODUCTS),
  changes: fc.array(fc.constantFrom(...PRODUCTS), { maxLength: 2 }),
  failed: fc.boolean(),
  cancelled: fc.boolean(),
}).map(({ product, changes, failed, cancelled }) => {
  // Dodo IDs are unique across all accounts, so each workspace in the test gets its own.
  const subData = (p: string, status = 'active') => (workspaceId: string) => ({
    payload_type: 'Subscription', subscription_id: `${sub}_${workspaceId}`, status, product_id: p,
    customer: { customer_id: `cus_${workspaceId}` }, metadata: { workspaceId },
  });
  const pay = (id: string, p: string, status = 'succeeded') => (workspaceId: string) => ({
    payload_type: 'Payment', payment_id: `${id}_${workspaceId}`, status, customer: { customer_id: `cus_${workspaceId}` },
    subscription_id: `${sub}_${workspaceId}`, currency: 'USD', metadata: { workspaceId }, total_amount: 2900, product_cart: [{ product_id: p }],
  });
  const steps: Step[] = [
    { type: 'subscription.active', data: subData(product) },
    { type: 'payment.succeeded', data: pay(`pay_${sub}_1`, product) },
  ];
  let current: string = product;
  changes.forEach((p, i) => {
    current = p;
    steps.push({ type: 'subscription.plan_changed', data: subData(p) });
    steps.push({ type: 'payment.succeeded', data: pay(`pay_${sub}_c${i}`, p) });
  });
  if (failed) {
    steps.push({ type: 'payment.failed', data: pay(`pay_${sub}_f`, current, 'failed') });
    steps.push({ type: 'subscription.on_hold', data: subData(current, 'on_hold') });
  }
  if (cancelled) steps.push({ type: 'subscription.cancelled', data: subData(current, 'cancelled') });
  return { steps, cancelled };
});

/** A workspace's events: one subscription, and a second one bought after the first was cancelled. */
const history = fc.tuple(lifecycle('sub_a'), lifecycle('sub_b'), fc.boolean())
  .map(([first, second, rebuy]) => [...first.steps, ...(first.cancelled && rebuy ? second.steps : [])]);

async function deliver(workspaceId: string, steps: readonly Step[], order: readonly number[]) {
  const base = Date.parse('2026-12-01T00:00:00Z');
  const events: DodoEvent[] = steps.map((step, i) => ({
    event_id: `msg_${workspaceId}_${i}`, type: step.type, timestamp: new Date(base + i * 60_000).toISOString(),
    data: step.data(workspaceId) as DodoEvent['data'],
  }));
  for (const i of order) await handleDodoEvent(prisma, events[i]!, { sendEmail: () => undefined, publicAppUrl: 'https://app.test' });
  return prisma.workspace.findUniqueOrThrow({ where: { id: workspaceId } });
}

describe('Dodo Payments events in any order', () => {
  it('end in the same plan, status and subscription as when delivered in order, with every payment recorded once', async () => {
    await fc.assert(fc.asyncProperty(history.chain((steps) => fc.tuple(
      fc.constant(steps),
      // Dodo may deliver in any order and more than once.
      fc.shuffledSubarray([...steps.keys(), ...steps.keys()], { minLength: steps.length * 2, maxLength: steps.length * 2 }),
    )), async ([steps, shuffled]) => {
      const inOrder = await deliver((await freshWorkspace()).workspace.id, steps, [...steps.keys()]);
      const { workspace } = await freshWorkspace();
      const actual = await deliver(workspace.id, steps, shuffled);
      // Subscription IDs differ per workspace; compare which subscription (a or b) is linked.
      const which = (id: string | null) => id?.split('_')[1] ?? null;
      const story = `steps ${steps.map((s, i) => `${i}:${s.type}`).join(' ')} | delivered ${shuffled.join(',')}`;
      expect({ plan: actual.planTier, status: actual.subscriptionStatus, sub: which(actual.billingSubscriptionId) }, story)
        .toEqual({ plan: inOrder.planTier, status: inOrder.subscriptionStatus, sub: which(inOrder.billingSubscriptionId) });
      const money = await prisma.subscriptionInvoice.count({ where: { workspaceId: workspace.id, status: { in: ['PAID', 'FAILED'] } } });
      expect(money).toBe(steps.filter((step) => step.type.startsWith('payment.')).length);
    }), { numRuns: Number(process.env['MODEL_RUNS'] ?? 60) });
  }, 600_000);
});

// ------------------------------------------------------------------------------------------ clip quota

describe('Monthly clip quota', () => {
  it('always equals the clips charged this period, never below zero or above the limit', async () => {
    const op = fc.oneof(
      fc.record({ kind: fc.constant('charge' as const), clip: fc.integer({ min: 0, max: 5 }) }),
      fc.record({ kind: fc.constant('refund' as const), clip: fc.integer({ min: 0, max: 5 }) }),
      fc.record({ kind: fc.constant('newMonth' as const), clip: fc.constant(0) }),
    );
    await fc.assert(fc.asyncProperty(fc.integer({ min: 1, max: 4 }), fc.array(op, { maxLength: 25 }), async (limit, ops) => {
      // Charges are stamped with the clock: each month is lived at its 15th.
      vi.useFakeTimers({ toFake: ['Date'] });
      vi.setSystemTime(new Date('2026-11-15T12:00:00Z'));
      const { workspace } = await freshWorkspace();
      await prisma.workspace.update({ where: { id: workspace.id }, data: { monthlyClipLimit: limit, periodResetAt: new Date('2026-11-01T00:00:00Z') } });
      const n = ++seq;
      const creator = await prisma.creatorAccount.create({ data: { workspaceId: workspace.id, handle: `c${n}`, displayName: 'C', platform: 'TWITCH', channelUrl: `https://www.twitch.tv/c${n}` } });
      const clips = await Promise.all(Array.from({ length: 6 }, (_, i) => prisma.clipJob.create({ data: {
        workspaceId: workspace.id, creatorId: creator.id, sourceUrl: 'https://www.twitch.tv/videos/1', title: `c${i}`, startSec: 0, endSec: 20,
        durationSec: 20, transcript: 'x', layout: 'CENTER_CROP_9_16', captionStyle: 'CLEAN_MINIMAL', assScript: '', compliancePassed: true, complianceScore: 90, complianceReportJson: '{}',
      } })));
      let month = 11;
      for (const { kind, clip } of ops) {
        const target = { id: clips[clip]!.id, workspaceId: workspace.id };
        if (kind === 'charge') await prisma.$transaction((tx) => rechargeClipQuota(tx, target));
        if (kind === 'refund') await prisma.$transaction((tx) => refundClipQuota(tx, target));
        if (kind === 'newMonth') {
          month += 1;
          vi.setSystemTime(new Date(Date.UTC(2026, month - 1, 15, 12)));
          // What ensureCurrentBillingPeriod does at a new month.
          await prisma.workspace.update({ where: { id: workspace.id }, data: { clipsUsedThisPeriod: 0, analysisSecondsUsed: 0, periodResetAt: new Date(Date.UTC(2026, month - 1, 1)) } });
        }
        const ws = await prisma.workspace.findUniqueOrThrow({ where: { id: workspace.id } });
        const charged = await prisma.clipJob.count({ where: { workspaceId: workspace.id, quotaChargedAt: { gte: ws.periodResetAt } } });
        expect(ws.clipsUsedThisPeriod).toBeGreaterThanOrEqual(0);
        expect(ws.clipsUsedThisPeriod).toBeLessThanOrEqual(limit);
        expect(ws.clipsUsedThisPeriod).toBe(charged);
      }
      vi.useRealTimers();
    }).afterEach(() => vi.useRealTimers()), { numRuns: 40 });
  }, 180_000);
});

// ----------------------------------------------------------------------------------------- session cache

describe('Session cache against the database', () => {
  it('answers every request exactly as a fresh database check would, through sign-outs, suspensions and role changes', async () => {
    const app = buildServer(prisma);
    await app.ready();
    try {
      await fc.assert(fc.asyncProperty(fc.array(fc.record({
        kind: fc.constantFrom('request', 'request', 'signOut', 'suspend', 'restore', 'role', 'dropMembership'),
        user: fc.integer({ min: 0, max: 1 }),
        role: fc.constantFrom('OWNER', 'ADMIN', 'MEMBER', 'VIEWER'),
      }), { minLength: 1, maxLength: 20 }), async (ops) => {
        // Made directly (sign-up has a rate limit): a user, a workspace they own and one session.
        const people = await Promise.all([0, 1].map(async () => {
          const { user } = await freshWorkspace();
          const token = generateOpaqueToken(32);
          await prisma.session.create({ data: { userId: user.id, tokenHash: sha256Hex(token), expiresAt: new Date(Date.now() + 3_600_000) } });
          return { headers: { authorization: `Bearer ${token}` }, userId: user.id };
        }));
        for (const { kind, user, role } of ops) {
          const person = people[user]!;
          if (kind === 'signOut') await prisma.session.deleteMany({ where: { userId: person.userId } });
          if (kind === 'suspend') await prisma.user.update({ where: { id: person.userId }, data: { status: 'SUSPENDED' } });
          if (kind === 'restore') await prisma.user.update({ where: { id: person.userId }, data: { status: 'ACTIVE' } });
          if (kind === 'role') await prisma.workspaceMember.updateMany({ where: { userId: person.userId }, data: { role } });
          if (kind === 'dropMembership') await prisma.workspaceMember.deleteMany({ where: { userId: person.userId } });
          for (const other of people) {
            const res = await app.inject({ method: 'GET', url: '/api/v1/auth/me', headers: other.headers });
            const userRow = await prisma.user.findUniqueOrThrow({ where: { id: other.userId }, include: { memberships: { orderBy: { createdAt: 'asc' } }, sessions: true } });
            const allowed = userRow.status === 'ACTIVE' && userRow.sessions.length > 0 && userRow.memberships.length > 0;
            expect(res.statusCode).toBe(allowed ? 200 : 401);
            if (allowed) expect(res.json().data.workspaceRole).toBe(userRow.memberships[0]!.role);
          }
        }
      }), { numRuns: 25 });
    } finally {
      await app.close();
    }
  }, 180_000);
});
