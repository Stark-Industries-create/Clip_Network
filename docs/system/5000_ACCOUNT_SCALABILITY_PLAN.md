# Plan for 5,000 connected accounts

Status: describes the code on branch `feat/engine-sota` as read on 2026-12-19. Anything marked
**Planned** does not exist in code yet. This is a plan, not a claim that the system handles this load
today; we have not load-tested at this size.

## Purpose

Agencies and networks will connect many social accounts. This document plans how the system reaches
5,000 connected accounts across many workspaces while staying inside every platform's rules, keeping each
workspace's work fair, and never posting twice or posting without approval.

"5,000 accounts" means 5,000 `SocialAccount` rows in active use, each posting a few clips a day at most,
with metrics read on a schedule. It does not mean using many accounts to amplify one creator's content.
Account rotation, coordinated inauthentic posting and artificial engagement are out of scope and
forbidden.

## What exists today

### Workers and queues

- Work is stored in Postgres in production (apps/api/prisma/schema.postgresql.prisma:6; the default
  schema.prisma uses SQLite for local development) and claimed by polling workers. There is no external
  queue broker.
- Five queues: publish, render, analysis, metrics, upkeep (`WORKER_QUEUES`,
  apps/api/src/services/worker-pool.ts:29). A process takes the queues listed in its `WORKER_QUEUES`
  setting (`parseWorkerQueues`, worker-pool.ts:33). docker-compose.prod.yml runs a general worker, a
  render-only worker (`WORKER_QUEUES: render`, docker-compose.prod.yml:353), scalable job workers
  (`JOB_WORKER_REPLICAS`, :368) and an optional GPU worker (:376).
- Fair scheduling: workspaces take turns, least recently served first, paid plans with a 60 s head start
  (`orderByPlanTurn`, worker-pool.ts:238; `PLAN_TURN_HEADSTART_MS`, :235). Each workspace runs at most its
  plan's concurrency, with at most one analysis and a render cap (`hasRoomFor`, worker-pool.ts:223;
  `planKindCaps`, packages/shared/src/index.ts:252). Inside a workspace, publishing comes before
  rendering, which comes before new analysis (worker-pool.ts:249-252).
- Cross-process safety: each task has an atomic database claim (lease or compare-and-set)
  (worker-pool.ts:255-257); renders hold a 3-minute lease with heartbeat
  (apps/api/src/engines/editing/render-clip.ts:110-112).
- Queue health: `queueMetrics` and `suggestedReplicas` (apps/api/src/services/queue-metrics.ts:19, :100).

### Posting safety

- Idempotency: one post per clip and account, enforced by a unique key (`PublishPost.idempotencyKey`,
  apps/api/prisma/schema.prisma:446; key built in
  apps/api/src/engines/distribution/publish-clip.ts:95).
- Backoff: 5 attempts at 2, 4, 8, 16 minutes capped at one hour (publish-clip.ts:133-138). Unconfirmed
  uploads are not retried automatically (publish-clip.ts:394).
- Human approval by default (`SocialAccount.autoPublishApproved` false, schema.prisma:313); autopilot only
  under both workspace switches and campaign rules (apps/api/src/engines/distribution/pipeline.ts:200).
- Global kill switch: `PostingPause` (schema.prisma:644) stops all posting and autopilot approval
  (`postingPaused`, apps/api/src/services/posting-pause.ts:22).
- Campaign daily caps per creator (apps/api/src/engines/distribution/campaign-limits.ts:67).

### Shared work and limits

- One analysis per public recording shared across workspaces (`RecordingAnalysis`, schema.prisma:676).
- API rate limits shared across replicas (`SharedRateLimiter`, apps/api/src/services/rate-limit.ts:23;
  `RateLimitBucket`, schema.prisma:1035) for costly routes (`COSTLY_ROUTE_LIMITS`, rate-limit.ts:99).
- Audit log for sensitive actions (`AuditLog`, schema.prisma:564), for example `CLIPS_AUTO_APPROVED`,
  `CLIPS_ASKED_FOR`, `MEDIA_ASSET_ADDED`.

## Gaps against the 5,000-account target

1. **No per-app quota ledger.** Platform app quotas (for example YouTube Data API daily units) are shared
   by every account on our app. Nothing tracks spend, so one busy day can exhaust the quota for all.
2. **No per-account posting cap outside campaigns.**
3. **Publish and metrics work is polled per workspace.** `nextTask` walks workspaces in turn; with
   thousands of accounts the metrics queue will grow linearly. No partitioning by platform exists.
4. **One token key.** All tokens use one master key; no rotation procedure (see
   MULTI_PLATFORM_DISTRIBUTION.md).
5. **Audit log is not append-only.** `AuditLog` rows can be deleted with the workspace
   (`onDelete: SetNull` keeps rows but drops the link); there is no tamper evidence and no export.
6. **No load test at this size.** Measured figures exist for API throughput (docker-compose.prod.yml:79
   comment) but not for 5,000 accounts' publish and metrics load.

## Target design

| Concern | Design |
| --- | --- |
| Per-platform adapters | One adapter per platform with declared limits and quota cost per call (MULTI_PLATFORM_DISTRIBUTION.md). |
| Per-app quotas | A `QuotaLedger` table: app, platform, day, units used, units limit. Calls reserve units first; non-urgent work (metrics refresh) yields at 80%. |
| Per-account quotas | Posts per day per account per platform, a conservative default below platform guidance; workspaces may only lower it. |
| Idempotency | Keep the unique post key. Add a request id per upload attempt, stored before the call, so a crash mid-upload is detected and not re-sent. |
| Queue partitioning | Partition publish and metrics claims by platform (`WORKER_QUEUES=publish:youtube`), so a slow or rate-limited platform does not block others. |
| Backoff | Keep exponential backoff; honour platform `Retry-After` headers; open a per-platform circuit breaker after repeated 429s or 5xx. |
| Human in the loop | Approval stays the default. Autopilot requires explicit opt-in per account plus campaign rules, and is paused automatically on any platform warning or strike. |
| Audit | Append-only audit table for posting, approvals, credential changes and rights attestations; export per workspace. |

### Rough load at the target (assumptions, to be replaced by measurement)

If each of 5,000 accounts posts 3 clips a day:

- Publish: about 15,000 uploads a day, each with up to 5 attempts in the worst case.
- Metrics: 3 scheduled snapshots per post (`METRICS_CHECKPOINT_HOURS`,
  apps/api/src/engines/distribution/post-metrics.ts:16), about 45,000 metric reads a day, several API
  calls each.
- Renders: depend on clips made, not accounts; one clip posted to three accounts renders once.

These are arithmetic from the stated assumption, not measurements. Phase 1 replaces them.

## Phased plan

1. **Measure (Planned).** A synthetic load run with sandbox accounts (`integrationMode`
   `SANDBOX_SIMULATED`, schema.prisma:315) at 500, 2,000 and 5,000 accounts. Record queue wait, claim
   conflicts and database load.
2. **Per-account cap (Planned).** Small, safe, immediately useful.
3. **Quota ledger for YouTube (Planned),** then other platforms.
4. **Per-platform partitions for publish and metrics (Planned).**
5. **Circuit breakers on 429 and 5xx (Planned).**
6. **Append-only audit and export (Planned).**
7. **Key rotation and per-workspace data keys (Planned).**
8. **Re-run the load test** and only then claim support for 5,000 accounts.

## Risks and safeguards

- **Platform enforcement.** Too many posts from one app can get the app suspended, which harms every
  customer. Quotas and caps are set conservatively and reviewed against each platform's current terms.
- **Abuse by a customer.** Per-account caps, approval by default, the global pause, and the ability to
  suspend one workspace's posting. No feature may help a customer create, buy or rotate accounts.
- **Database as queue.** Polling scales to a point. If measurement shows claim contention, move publish
  and metrics claims to `SELECT ... FOR UPDATE SKIP LOCKED` first, and only then consider a broker.
- **Credentials.** Encrypted at rest, minimum scopes, secure refresh, revoke on disconnect. Workers never
  log tokens.

## How we will measure it

- p95 time from `scheduledFor` to platform confirmation, per platform.
- Publish success rate and 429 rate per platform per day.
- Quota headroom per app per day.
- Oldest waiting job per queue (`queueMetrics`).
- Posts per account per day distribution; no account above its cap.
- Audit coverage: share of posting and credential events with an audit row (target 100%).
