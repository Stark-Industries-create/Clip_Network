# Clip Network: target architecture and build plan

Status: proposal, 2026-11-26. Written against the master product spec and the code in this repository
on that date. Every "today" statement below was checked in the code; file references are given so they
can be re-checked.

Clip Network is not a greenfield project. Most of the spec's Phase 1 (MVP) and a good part of Phase 3
(social distribution) already run in production shape. This document therefore does three things:

1. Describes the target architecture, organised as three independent engines.
2. Marks, for every area, what exists today, what is partial and what is missing.
3. Turns the gaps into milestones that can each be built, tested and shipped on their own.

Task list and current progress: [BUILD_PLAN.md](BUILD_PLAN.md).

Contents: [1 Architecture](#1-architecture) · [2 Components](#2-component-diagram) ·
[3 Data model](#3-data-model) · [4 API](#4-api) · [5 Workers](#5-background-workers) ·
[6 Social integrations](#6-social-platform-integrations) · [7 AI pipeline](#7-ai-processing-pipeline) ·
[8 UI](#8-ui-page-structure) · [9 Security](#9-security-architecture) · [10 Milestones](#10-milestones)

Legend: **Done** works end to end today · **Partial** exists but is missing the parts named alongside ·
**Missing** not built.

---

## 1. Architecture

### 1.1 Principles

- **Three engines, one platform.** The editing engine, the campaign engine and the distribution engine
  are separate modules with narrow interfaces. They share the database and auth, never each other's
  internals. Each can be changed, tested, scaled or replaced on its own.
- **The database is the source of truth and the queue.** Work items are rows claimed atomically with
  leases (already the case: `apps/api/src/services/worker-pool.ts`). No Redis or separate broker until
  measured load requires one; Postgres `SKIP LOCKED` claiming carries thousands of jobs per minute.
- **Nothing pretends.** A feature that needs third-party access shows its real state ("Not connected",
  "Waiting for TikTok review"). A post is "Published" only after the platform confirms it. Test-mode
  data is labelled as such and never mixed into real metrics.
- **Humans approve by default.** Automatic publishing needs both the workspace switch and the
  destination account switch (already enforced), plus the campaign's own approval policy (new).
- **Tenancy at the query.** Every workspace-owned row carries `workspaceId`, and every query filters on
  it. Shared, cross-tenant artefacts (one analysis of a public VOD) hold no tenant data.

### 1.2 The three engines

| Engine | Owns | Input | Output |
| --- | --- | --- | --- |
| **AI Editing Engine** | monitoring, acquisition, transcription, highlight detection, clip rendering, clip versions | a creator channel | `Clip` + `ClipVersion` (rendered media, transcript, captions, scores) |
| **Campaign Intelligence Engine** | campaigns, rules, compliance evaluation, exceptions, campaign reporting | a `ClipVersion` and the campaigns it belongs to | `ComplianceResult` per (clip version, campaign): PASSED / NEEDS_REVIEW / FAILED with a per-rule explanation |
| **Distribution Engine** | review queue, approvals, social accounts, scheduling, publishing, metrics sync | an approved `ClipVersion` | `PublishJob` per destination, `PublishAttempt` history, `MetricSnapshot`s |

The engines talk through **database state and a small event table**, not direct calls:

```
Editing      writes ClipVersion(status=READY)              -> emits clip.version_ready
Campaign     consumes clip.version_ready, writes ComplianceResult -> emits clip.compliance_evaluated
Distribution consumes clip.compliance_evaluated, creates a ReviewItem, or PublishJobs when auto rules allow
```

An `Event` row (`id, workspaceId, type, subjectId, payload, createdAt, consumedBy[]`) lets each engine
consume at its own pace and makes the flow replayable: re-evaluate compliance after a rule change without
re-rendering, re-publish without re-evaluating.

**Today:** all three still run in one Fastify process plus one worker, but the code is split by engine
under `apps/api/src/engines/`: `editing/` (creators, channel monitor, recordings, clip routes, renderer),
`campaign/` (rules, evaluation, reports) and `distribution/` (social accounts, routes, publish queue,
approvals, analytics, posting). `server.ts` keeps auth, billing, workspace and admin routes and wires the
engines together; `services/worker-pool.ts` is the shared job scheduler. The engines talk through the
`EngineEvent` table (`engines/events.ts`); the renderer still writes a legacy per-clip compliance result
that the campaign engine overwrites.

### 1.3 Runtime layout

| Process | Image | Scales by | Notes |
| --- | --- | --- | --- |
| `web` | Next.js standalone | replicas behind nginx | Stateless; talks only to `api`. |
| `api` | Node, Fastify | replicas | Stateless HTTP; hosts all three engines' routes. |
| `worker` | Node + FFmpeg, whisper.cpp, yt-dlp, OpenCV | replicas and `WORKER_CONCURRENCY` | Runs every job type; can be split per queue later (`WORKER_QUEUES=render,analyze`). |
| `postgres` | Postgres 16 | vertical; read replica for analytics later | State and queue. |
| Object storage | Cloudflare R2 | managed | Source media, renders, transcripts, thumbnails. Private; presigned URLs only. |
| Edge | Caddy (TLS) → nginx (rate limits, headers) | — | Already in place. |

---

## 2. Component diagram

```mermaid
flowchart LR
  subgraph Clients
    W[Web app - Next.js]
    K[API key clients]
  end

  subgraph API["api (Fastify)"]
    AUTH[Auth, workspaces, roles, billing]
    subgraph E1[AI Editing Engine]
      MON[Creator monitoring]
      CLIPS[Clips and versions]
    end
    subgraph E2[Campaign Intelligence Engine]
      CAMP[Campaigns and rules]
      COMP[Compliance evaluator]
    end
    subgraph E3[Distribution Engine]
      REV[Review queue]
      ACC[Social accounts]
      SCHED[Schedule and publish]
      MET[Metrics]
    end
  end

  subgraph Workers["worker processes"]
    J1[monitor / detect]
    J2[acquire media]
    J3[transcribe]
    J4[detect highlights]
    J5[render]
    J6[evaluate compliance]
    J7[publish]
    J8[sync metrics]
    J9[notify]
  end

  DB[(Postgres: state, job queue, events)]
  S3[(R2 object storage)]
  EXT1[YouTube / Twitch / Kick]
  EXT2[YouTube, TikTok, Instagram, Facebook, X APIs]
  EXT3[Transcription and LLM providers]
  EXT4[Dodo Payments, Resend]

  W --> API
  K --> API
  API <--> DB
  Workers <--> DB
  Workers <--> S3
  W -. presigned URLs .-> S3
  J1 --> EXT1
  J2 --> EXT1
  J3 --> EXT3
  J4 --> EXT3
  J7 --> EXT2
  J8 --> EXT2
  AUTH --> EXT4
  J9 --> EXT4
```

---

## 3. Data model

### 3.1 Today (`apps/api/prisma/schema.postgresql.prisma`)

User, Session, Workspace, WorkspaceMember, WorkspaceInvite, ApiKey, SubscriptionInvoice, SupportTicket,
ConversionEvent, AuditLog, CreatorAccount (channel, per-creator rules, render defaults), SocialAccount
(encrypted token), CreatorRouteRule (creator → account), ChannelVideo (one row for both a live stream and
its recording), RecordingAnalysis (shared analysis lock and S3 manifest pointer), ClipJob (clip,
transcript, captions, layout, compliance, render and approval state in one row), PublishPost (per
destination), PostMetricSnapshot, InstagramConnection, DirectSocialConnection, WorkerHeartbeat,
PlatformSetting.

Transcripts, speaker turns and highlight candidates live as JSON in S3 manifests or JSON columns. A clip
is overwritten in place when it is re-rendered.

### 3.2 Target entities

New tables are **bold**; changed tables are *italic*. Every workspace-owned table has `workspaceId` with
an index leading on it.

**Identity and tenancy**
- User, Session, Workspace, *WorkspaceMember* (`role` gains `OPERATOR` and `EDITOR`), WorkspaceInvite,
  ApiKey, SubscriptionInvoice, *AuditLog* (adds clip decisions, route, campaign and exception actions).
- **Notification** (`userId, workspaceId, type, title, body, link, readAt, emailedAt`).
- **NotificationPreference** replaces `notificationPrefsJson` (`userId, type, inApp, email`).

**Editing engine**
- *CreatorAccount* stays the monitored channel. Its rule fields move to campaigns (read-only for one
  release, then dropped). Adds `monitoringStatus` (ACTIVE / PAUSED / ERROR) and `lastCheckedAt`.
- **Livestream** (`creatorId, externalId, title, startedAt, endedAt, status LIVE|ENDED`).
- *ChannelVideo*, called **Recording** in code (table name kept to avoid a data migration): `livestreamId?`,
  `durationSec` filled at detection when the source reports it, `acquisitionStatus`, `rightsBasis`
  (CREATOR_CONNECTED | PUBLIC_VOD_WITH_PERMISSION | UPLOADED).
- **MediaAsset** (`kind SOURCE|PROXY|RENDER|THUMBNAIL|AUDIO|CAPTION_FILE, storageKey, bytes, durationSec,
  width, height, sha256, expiresAt?`). Replaces loose `*Key` string columns.
- **Transcript** (`recordingId | clipVersionId, language, provider, wordCount, storageKey`) and
  **Speaker** (`transcriptId, label, displayName?`). Word arrays stay in object storage; the rows make
  them queryable and let the UI show "transcript ready / failed".
- **Highlight** (`recordingId, startSec, endSec, category, scores{hook, entertainment, information,
  emotion, context, audience, topic, campaign, duration}, totalScore, source LLM|RULES|MANUAL, selected`).
- *ClipJob* splits into **Clip** (stable identity: creator, recording, highlight, title, status) and
  **ClipVersion** (`clipId, version, editSpec JSON, renderStatus, renderAssetId, thumbnailAssetId,
  captionsJson, durationSec, createdBy, createdAt`). Every edit (captions, trim, re-crop, style,
  regenerate) creates a new version. Approvals point at a version, so what was approved is exactly what
  is published.
- **EditingStyle** (`workspaceId?` (null = built-in)`, name, captionPreset, animationSet, sfxProfile,
  musicProfile, colorProfile, transitionProfile, instructions`).
- **ScoringProfile** (`workspaceId, weights{...}, durationPresets[], defaultDurationSec`).

**Campaign engine**
- **Campaign** (`name, description, brand, objective, startsAt, endsAt, status DRAFT|ACTIVE|PAUSED|ENDED,
  targetPlatforms[], approvalPolicy MANUAL|AUTO_IF_PASSED, maxPostsPerDay?, visualGuidelines,
  captionGuidelines`).
- **CampaignCreator** (`campaignId, creatorId`).
- **CampaignRule** (`campaignId, type, config JSON, severity BLOCK|REVIEW, enabled`). Types:
  REQUIRED_TOPIC, REQUIRED_KEYWORD, BANNED_KEYWORD, REQUIRED_HASHTAG, PROHIBITED_HASHTAG, BRAND_MENTION,
  LOGO_REQUIRED, LOGO_FORBIDDEN, CAPTION_GUIDELINE, DURATION_RANGE, ASPECT_RATIO, DUPLICATE_CONTENT,
  RESTRICTED_CONTENT.
- **ComplianceResult** (`clipVersionId, campaignId, status PASSED|NEEDS_REVIEW|FAILED, score,
  evaluatedAt, ruleSetVersion`) and **ComplianceCheck** (`resultId, ruleId, outcome PASS|REVIEW|FAIL|
  SKIPPED, explanation, evidence JSON` such as matched words with timestamps).
- **ComplianceException** (`ruleId | resultId, grantedBy, reason, expiresAt?`): a human override, always
  audited. AI checks are never presented as legal or factual verification.

**Distribution engine**
- **ReviewItem** (`clipVersionId, campaignId?, status PENDING|APPROVED|REJECTED|CHANGES_REQUESTED,
  assigneeId?`) and **ReviewEvent** (`reviewItemId, actorId, action, notes, fromVersion, toVersion`):
  the approval history.
- *SocialAccount* adds `displayName, username, avatarUrl, permissions[], status
  CONNECTED|EXPIRED|REVOKED|NEEDS_REVIEW, lastPublishedAt, isDefault`.
- *CreatorRouteRule* becomes **DistributionRule** (creator or campaign → account, caption template,
  hashtags, minimum score, schedule policy).
- *PublishPost* becomes **PublishJob** (`clipVersionId, socialAccountId, caption, hashtags[],
  thumbnailAssetId, scheduledFor?, status DRAFT|SCHEDULED|QUEUED|PUBLISHING|AWAITING_USER|SUBMITTED|
  PUBLISHED|FAILED|CANCELLED, externalPostId, permalink, idempotencyKey`) plus **PublishAttempt**
  (`jobId, startedAt, finishedAt, outcome, errorCode, errorDetail (internal only), retryAt`).
- *PostMetricSnapshot* becomes **MetricSnapshot** with nullable metric columns (null = the platform does
  not provide it, which is different from 0) and `source`.

**Jobs and events**
- **Job** (`type, workspaceId?, creatorId?, recordingId?, clipId?, status QUEUED|RUNNING|SUCCEEDED|FAILED|
  CANCELLED, progressPct, attempts, maxAttempts, runAfter, leaseUntil, lockedBy, startedAt, finishedAt,
  errorCode, errorDetail, idempotencyKey UNIQUE`). Today each table carries its own lease columns; one
  Job table gives the spec's job dashboard and uniform retries. The existing lease logic moves behind it.
- **Event** (see §1.2).

### 3.3 Relationships (core path)

```
Workspace 1-* CreatorAccount 1-* Livestream 1-* Recording 1-* Highlight 1-1 Clip 1-* ClipVersion
Campaign *-* CreatorAccount (CampaignCreator);  Campaign 1-* CampaignRule
ClipVersion 1-* ComplianceResult (one per campaign) 1-* ComplianceCheck
ClipVersion 1-* ReviewItem 1-* ReviewEvent
ClipVersion 1-* PublishJob *-1 SocialAccount;  PublishJob 1-* PublishAttempt;  PublishJob 1-* MetricSnapshot
```

### 3.4 Migration approach

Additive migrations only, so rollbacks stay safe (as `deploy/deploy.sh` requires): new tables first,
dual-write for one release, backfill, switch reads, then drop old columns in a later release.

---

## 4. API

REST under `/api/v1`, JSON, Zod-validated (`packages/shared`). The workspace comes from the session or
`X-Workspace-Id`. Errors are `{ success: false, errorCode, error }` with plain-English `error`. List
endpoints take `cursor`, `limit` (max 100) and filters. The role in brackets is the minimum.

**Existing and kept** (`apps/api/src/server.ts` and `integrations/*-routes.ts`): auth (`/auth/*`),
workspace, members and invites, API keys, billing (`/billing/*`, Dodo Payments webhook), creators, monitor
(`/monitor/*`), clips (`/clips`, `/clips/:id`, `decision`, `retry`, `cancel`, `media-url`,
`captions.vtt`), social accounts (including direct OAuth connect/complete), routes, publish queue,
analytics, notifications, support, admin (`/admin/*`).

**New, by engine**

Editing engine
- `GET /livestreams?creatorId&status` [VIEWER] · `GET /recordings?creatorId&status` [VIEWER] ·
  `POST /recordings/:id/process` [MEMBER]
- `GET /recordings/:id/highlights` [VIEWER] · `POST /recordings/:id/highlights` (manual range) [EDITOR]
- `GET /clips/:id/versions` [VIEWER]
- `POST /clips/:id/versions` `{ baseVersion, edits: { trim?, crop?, layout?, captions?, captionStyle?,
  editingStyleId?, title? } }` → new version and a render job [EDITOR]
- `POST /clips/:id/regenerate` `{ durationSec?, editingStyleId?, instructions? }` [EDITOR]
- `POST /clips/bulk` `{ ids[], action: approve|reject|archive|assign }` [OPERATOR]
- `GET|PUT /workspace/scoring-profile` [ADMIN] · `GET|POST|PATCH /editing-styles` [ADMIN]

Campaign engine
- `GET /campaigns` [VIEWER] · `POST /campaigns` [ADMIN] · `GET|PATCH|DELETE /campaigns/:id` [ADMIN]
- `PUT /campaigns/:id/creators` `{ creatorIds[] }` [ADMIN]
- `GET|POST /campaigns/:id/rules` · `PATCH|DELETE /campaigns/:id/rules/:ruleId` [ADMIN]
- `POST /campaigns/:id/evaluate` (re-run on all clips after a rule change) [ADMIN]
- `GET /clips/:id/compliance` [VIEWER] · `POST /compliance/exceptions` [ADMIN]
- `GET /campaigns/:id/report?from&to&format=json|csv` [VIEWER]

Distribution engine
- `GET /review-queue?campaignId&status&assignee` [OPERATOR]
- `POST /review-items/:id/decision` `{ action, notes, versionId }` [OPERATOR] ·
  `GET /review-items/:id/history` [VIEWER]
- `GET|POST /publish-jobs` · `PATCH /publish-jobs/:id` (caption, hashtags, thumbnail, scheduledFor)
  [OPERATOR] · `POST /publish-jobs/:id/cancel` · `POST /publish-jobs/:id/retry` [OPERATOR]
- `GET /calendar?from&to&accountId&campaignId` [VIEWER]
- `POST /social-accounts/:id/refresh` [ADMIN] · `PATCH /social-accounts/:id` (`isDefault`) [ADMIN]
- `GET /analytics?from&to&platform&campaignId&creatorId&accountId` [VIEWER] ·
  `GET /analytics/export?format=csv` [VIEWER]

Platform
- `GET /jobs?type&status` [ADMIN; super admin sees all] · `POST /jobs/:id/retry` · `POST /jobs/:id/cancel`
- `GET /notifications` · `POST /notifications/read` [VIEWER]
- `DELETE /workspace` (owner; 7-day grace period, then hard delete including media) · `DELETE /account`

---

## 5. Background workers

**Today:** one `worker` process with a fair scheduler (`services/worker-pool.ts`): PUBLISH > RENDER >
ANALYZE > METRICS, DB claiming with leases and heartbeats, per-plan concurrency, graceful shutdown, stable
clip IDs and publish idempotency keys. Discovery runs on an interval (`integrations/scheduler.ts`).

**Target:** the same model, generalised onto the `Job` table.

| Queue | Job | Triggered by | Idempotency key | Retries |
| --- | --- | --- | --- | --- |
| monitor | `monitor.creator` | per-creator schedule (5 min, backoff on errors) | `creatorId:window` | next tick |
| monitor | `detect.livestream` | monitor sees live / ended | `platform:externalId` | 3, backoff |
| acquire | `acquire.recording` | recording ended and rights basis allows it | `recordingId` | 5, backoff up to 6 h (VODs can lag) |
| analyze | `transcribe` | media acquired | `recordingId:provider` | 3 |
| analyze | `detect.scenes` | media acquired | `recordingId` | 3 |
| analyze | `detect.highlights` | transcript and scenes ready | `recordingId:scoringProfileVersion` | 3 |
| render | `render.clipVersion` | highlight selected or edit saved | `clipVersionId` | 3 (second with wide framing) |
| render | `render.thumbnail` | render done | `clipVersionId` | 3 |
| campaign | `evaluate.compliance` | `clip.version_ready`, rule change | `clipVersionId:campaignId:ruleSetVersion` | 3 |
| distribute | `review.route` | `clip.compliance_evaluated` | `clipVersionId` | 3 |
| distribute | `publish` | approved and due (`scheduledFor <= now`) | `publishJobId` | 5, exponential; never re-posts after `SUBMITTED` |
| distribute | `publish.reconcile` | SUBMITTED or AWAITING_USER | `publishJobId` | until confirmed or 48 h |
| metrics | `metrics.sync` | 1 h, 24 h, 72 h, 7 d after publishing | `publishJobId:bucket` | 3 |
| notify | `notify` | events | `eventId:userId` | 3 |

Rules: every job writes `progressPct` at meaningful steps; a failure stores a user-safe message and an
internal detail; no job performs an external side effect twice (publish checks `externalPostId` and status
before any call). The admin job dashboard lists, filters, retries and cancels jobs.

---

## 6. Social platform integrations

Official APIs only, OAuth per account, tokens encrypted with AES-256-GCM
(`packages/shared/src/crypto.ts`), refresh with compare-and-set. Every integration implements one adapter:
`connect · refresh · validate(media, caption) · publish(job) · reconcile(job) · metrics(job) · revoke`.

| Platform | Today | Target | Needs from you |
| --- | --- | --- | --- |
| YouTube Shorts | **Done**: resumable upload, privacy per account, token refresh, statistics | Thumbnail upload, scheduled `publishAt`, made-for-kids per account | Google Cloud OAuth client; `youtube.upload` scope verified by Google; quota increase for volume |
| TikTok | **Partial**: inbox upload only, sent by hand | Direct Post where approved; inbox flow kept as fallback with status AWAITING_USER until the user finishes in TikTok | TikTok developer app; Content Posting API audit for direct post |
| Instagram Reels | **Done**: container then publish, reconcile, insights | Scheduled publish (our scheduler), cover image | Meta app with `instagram_business_content_publish` through App Review; Business or Creator accounts |
| Facebook Reels | **Done**: start / upload / finish, insights | Native scheduled publish | Meta app with `pages_manage_posts`, `pages_read_engagement` through App Review |
| X | **Done**: chunked upload and post, public metrics | Scheduling via our scheduler | X developer project with write access (paid tier for volume) |

A post is never shown as "Published" before the platform confirms it. TikTok inbox posts show "Waiting
for you to post in TikTok". Platform rejections are stored as user-safe text; details go to the logs.

---

## 7. AI processing pipeline

```
Recording -> acquire -> transcribe (words + timestamps) -> diarize -> scene and audio analysis
          -> candidate windows -> LLM + rule scoring per dimension -> boundary snapping
          -> Highlight rows (ranked) -> select per duration preset and quota -> Clip + ClipVersion
          -> render (layout, captions, animation, SFX, audio, colour) -> thumbnail -> clip.version_ready
```

| Step | Today | Target |
| --- | --- | --- |
| Acquisition | **Done**: yt-dlp for public VODs, YouTube captions first, source connector, manual upload | Record `rightsBasis` and enforce it; prefer creator-connected sources |
| Transcription | **Done**: YouTube captions, then hosted Whisper, then local whisper.cpp; words snapped to pauses | Transcript rows; detected language shown. Fix: word highlight is off on the automatic final-caption path (`render-clip.ts:308`) |
| Diarization | **Partial**: MFCC clustering, up to 6 speakers, 10-minute windows | Neural diarizer (pyannote) behind the same interface, optional |
| Highlight detection | **Done**: LLM ranking with audio-spike and most-replayed hints, or rules; content type CONVERSATION / GAMEPLAY / COMMENTARY | The spec's categories as `category`; per-dimension scores stored; workspace `ScoringProfile` weights |
| Boundaries | **Done**: sentence snapping, pause padding | Unchanged |
| Durations | **Missing**: fixed at about 10–60 s | Presets 15/30/45/60/90/120 s and custom; "auto" picks the best fit per highlight |
| Layout | **Partial**: split facecam (YuNet) or centre crop, speaker push-ins | Smoothed face and speaker tracking, picture-in-picture, two-speaker split, per-platform safe zones |
| Captions | **Partial**: 4 ASS presets, karaoke highlight | Caption style editor (font, colours, position, background, outline), keyword highlight, emoji, animations (pop, bounce, word-by-word, typewriter, scale) via ASS transforms |
| Text and motion graphics | **Missing** | Headline, CTA and lower-third templates in M5. Charts and infographics wait until templates are proven |
| Transitions | **Missing** | Hard and jump cuts, zoom punch-ins, whip and flash between segments (`xfade`), set by style and capped per clip |
| Sound | **Partial**: 6 procedural SFX, one POP per automatic clip, loudness normalisation | Licensed SFX library placed on beats and cuts, music beds with sidechain ducking, denoise, EQ, compression; dialogue always on top |
| Colour | **Missing** | Automatic exposure, contrast, saturation, white balance; LUTs per style |
| B-roll | **Missing** | Only cutaways from the same recording, or a licensed stock provider with relevance search. Never unlicensed footage |
| Editing styles | **Missing** | `EditingStyle` bundles the above; 10 built-in styles; free-text instructions passed to an LLM edit planner |
| Logo detection | **Missing** (the flag is always false) | Vision model on sampled frames feeding LOGO_REQUIRED / LOGO_FORBIDDEN; NEEDS_REVIEW when confidence is low or no provider is set |

Cost control: per-plan recorded-hour and clip quotas already exist. Add per-workspace provider spend
limits; shared analyses of the same public VOD are already reused across workspaces.

---

## 8. UI page structure

| # | Page | Today | Work |
| --- | --- | --- | --- |
| 1 | Overview | Dashboard | Spec metrics; campaign and failed-publish tiles |
| 2 | Creators | Creators, creator detail | Monitoring status, latest recordings, pause/resume (exists), profile refresh |
| 3 | Livestreams | — (pipeline status only) | New: live now, recent streams, recordings and processing progress |
| 4 | Clips | Clip Library | Rendered-frame thumbnails, filters, search, bulk actions |
| 5 | Review Queue | Approval Queue | Large preview, transcript, compliance per rule, editor panel, approve / reject / request changes, history |
| 6 | Campaigns | Brand rules tester | New: list and detail (rules, creators, clips, compliance report) |
| 7 | Social Accounts | Social Accounts | Account details, permissions, default accounts, auto-publish (exists) |
| 8 | Publishing Calendar | Publishing (list) | New: month/week calendar, drag to reschedule, status per destination |
| 9 | Analytics | Analytics | Filters, export, "not available" distinct from 0 |
| 10 | Team | Settings → Team | Move to main navigation; add Operator and Editor roles |
| 11 | Settings | Settings | Scoring profile, editing styles, notifications, data deletion |
| 12 | Billing | Billing, Usage | Unchanged |

Clip editor (in the Review Queue and on clip detail): timeline with trim handles, crop and layout picker,
caption text and style editor, editing style selector, "Render new version". Each save creates a new
`ClipVersion`, shown next to the previous one.

---

## 9. Security architecture

| Control | Today | Target |
| --- | --- | --- |
| Authentication | **Done**: scrypt passwords, email verification, Google sign-in, sessions revoked on password change and reset | Two-factor (TOTP) for owners and admins |
| Authorisation | **Done**: OWNER / ADMIN / MEMBER / VIEWER checked on every route; API keys capped at MEMBER | Add OPERATOR and EDITOR; one permission matrix module |
| Tenant isolation | **Done**: every route scopes by `workspaceId` | Automated test that every route rejects other workspaces' IDs |
| Secrets | **Done**: AES-256-GCM for tokens and admin settings | Key rotation procedure (re-encrypt job) |
| Media | **Done**: private bucket, presigned URLs (15 min / 1 h), size-locked uploads | Signed thumbnail URLs; lifecycle rules for expired sources |
| Rate limiting | **Partial**: nginx per IP; in-memory per process for auth | Shared limiter (Postgres or Redis) for auth and expensive endpoints |
| Input validation | **Done**: Zod on every route, plain-English messages | Unchanged |
| Webhooks | **Done**: Dodo Payments (Standard Webhooks) signature verification, idempotent events | Verify platform webhooks where used |
| Audit log | **Partial**: most actions | Clip decisions, rule changes, exceptions, exports, deletions |
| Error monitoring | **Missing** | Sentry for api, worker and web, with PII scrubbing |
| Backups | **Done**: nightly verified dump, off-site option, restore script | Quarterly restore drill |
| Data deletion | **Missing** | Workspace and account deletion with a grace period, media purge, platform token revocation |
| Rights and privacy | Terms and privacy pages | Rights basis per recording; takedown flow; data export |

---

## 10. Milestones

The spec's phases 1–3 are largely built. The remaining work is ordered by user impact and dependency.
Each milestone ends with migrations applied in CI, tests, the end-to-end browser walk, and a deploy.

**M0 — Baseline (done).** Auth, workspaces, roles, billing, monitoring of YouTube, Twitch and Kick,
acquisition, transcription, LLM and rule highlights, vertical rendering with captions and SFX, review
queue, direct publishing to five platforms with the auto-publish double gate, metrics, admin console,
VPS deploy with rollback and backups.

**M1 — Engine boundaries and the Campaign Intelligence Engine** (spec Phase 2; biggest gap)
- Move code into `apps/api/src/engines/{editing,campaign,distribution}` with route modules; add `Event`.
- Campaign, CampaignCreator, CampaignRule, ComplianceResult, ComplianceCheck, ComplianceException.
- Evaluator v2: PASSED / NEEDS_REVIEW / FAILED, an explanation with evidence for every rule (matched words
  and timestamps), hashtag, duration, aspect-ratio and duplicate checks; re-evaluate on rule change.
- Move per-creator rules into one default campaign per creator.
- Campaigns UI: list, detail, rules editor, creators, clips, compliance report, CSV export.
- Logo rules return NEEDS_REVIEW until a vision provider is configured (no fake passes).

**M2 — Review and clip editing** (spec §5)
- Clip / ClipVersion split; ReviewItem / ReviewEvent with notes; clip decisions audited.
- Editor: caption text and style, trim, crop and layout, editing style, regenerate with duration and style.
- Bulk actions, drafts, rendered-frame thumbnails, OPERATOR and EDITOR roles.

**M3 — Distribution: scheduling and calendar** (rest of spec Phase 3)
- PublishJob / PublishAttempt, `scheduledFor`, scheduler queue, exponential retries without double posts.
- Publishing Calendar; caption, hashtags and thumbnail per destination; default accounts.
- TikTok Direct Post behind its approval; AWAITING_USER state for the inbox flow.
- Social account details (name, avatar, permissions, last published) and permission refresh.

**M4 — AI clip generation controls** (spec §2)
- Duration presets and custom durations; ScoringProfile with per-dimension scores and weights; Highlight
  and Transcript tables; the spec's highlight categories; Livestream / Recording split and Livestreams page.

**M5 — Editing engine v2** (spec §3, Phase 4)
- Fix the automatic-path word highlight; caption style editor and animations; licensed SFX library;
  music with ducking; denoise, EQ, compression; colour correction and LUTs; transitions;
  picture-in-picture and two-speaker layouts; smoothed tracking; 10 editing styles; free-text edit
  instructions.
- Later in M5, once providers are chosen: logo detection, licensed stock B-roll, motion-graphic templates.

**M6 — Operations and scale** (spec §8, §9, §12, Phase 5)
- Notifications (in-app and email, honouring preferences); Sentry; Job table and job dashboard with
  progress.
- Analytics filters, date ranges, export, null distinct from zero; campaign, creator and account
  performance.
- Data deletion and export; shared rate limiter; separate worker queues; distributed rendering.

### Decisions and inputs needed from the product owner

- **M1:** default campaign approval policy (manual or auto-if-passed); whether one clip may belong to
  several campaigns (the design allows it).
- **M3:** apply for TikTok Content Posting API audit (direct post) now; it takes weeks.
- **M5:** a licensed stock footage / music / SFX provider and a vision provider for logo detection; both
  are paid per use.
- **M6:** a Sentry (or similar) account.
- All platform credentials and reviews listed in §6.
