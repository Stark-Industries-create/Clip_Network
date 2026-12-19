# Multi-platform distribution

Status: describes the code on branch `feat/engine-sota` as read on 2026-12-19. Anything marked
**Planned** does not exist in code yet.

## Purpose

Distribution takes an approved clip and posts it to the creator's own connected accounts, on time, once,
within each platform's rules, and reports what happened. It covers account connection, routing (which
clip goes to which account), captions, scheduling, approval, publishing, retries and the calendar.

## Policy

- Post only to accounts the workspace connected through the platform's official OAuth flow.
- Request the minimum scopes needed to post and read the post's own metrics.
- Respect platform API limits and anti-spam rules. No account rotation, no artificial engagement, no
  automation the platform does not allow, no evasion of rate limits or review.
- A person approves before anything posts, unless the workspace explicitly turned on autopilot for that
  account and every campaign rule allows it.
- Credentials are encrypted at rest, never logged, and revoked on disconnect where the platform supports it.

## What exists today

### Platforms and scopes

Defined in `providers` (apps/api/src/integrations/direct-social.ts:4-10):

| Provider | Posts as | Scopes requested |
| --- | --- | --- |
| youtube | YOUTUBE_SHORTS | youtube.readonly, youtube.upload, yt-analytics.readonly |
| instagram | INSTAGRAM_REELS | instagram_business_basic, content_publish, manage_insights |
| facebook | FACEBOOK_REELS | pages_show_list, pages_read_engagement, pages_manage_posts, read_insights |
| tiktok | TIKTOK | user.info.basic, video.upload, video.list |
| x | X | tweet.read, tweet.write, users.read, media.write, offline.access |

- PKCE is used for YouTube and X (direct-social.ts:27). Redirects must be HTTPS except on localhost
  (direct-social.ts:39-41). A provider without client id, secret and a valid 64-hex
  `ENCRYPTION_MASTER_KEY` is treated as not configured (`getDirectConfig`, direct-social.ts:31).
- TikTok direct posting is off until the platform admin records that TikTok approved the app's content
  posting audit (`TIKTOK_DIRECT_POST=yes`, `isTikTokDirectPostEnabled`, direct-social.ts:231). Until
  then, approved clips go to the creator's TikTok inbox to finish in the app (`TIKTOK_INBOX_NEXT_STEP`,
  apps/api/src/engines/distribution/publish-clip.ts:29).
- There is no LinkedIn integration.
- Per-platform limits on length and caption size (`PLATFORM_PUBLISHING_LIMITS`,
  apps/api/src/integrations/publishing.ts:14), checked by `validatePostForPlatform` (publishing.ts:31).

### Credentials

- Tokens are stored in `SocialAccount.encryptedToken` (apps/api/prisma/schema.prisma:309) encrypted with
  AES-256-GCM and a random IV (`encryptSecret`, packages/shared/src/crypto.ts:16).
- Refresh before use (`refreshDirectCredential`, direct-social.ts:85; `refreshAccount`,
  publish-clip.ts:117). A refused refresh marks the account `NEEDS_RECONNECT` (publish-clip.ts:359).
- Granted scopes are kept in `SocialAccount.permissionsJson`.
- Disconnect revokes the token where supported (`revokeDirectCredential`,
  apps/api/src/integrations/token-revoke.ts:27).

### Routing, captions and approval

- Routing rules link a creator to accounts (`/api/v1/routes`, apps/api/src/engines/distribution/routes.ts:296
  onward). New accounts and creators get a default rule (`linkNewAccount`, `linkNewCreator`,
  apps/api/src/engines/distribution/default-routes.ts:16 and :23).
- Posts are created per rule with an idempotency key `clip-{clipId}-acct-{accountId}`
  (`ensureRoutePosts`, publish-clip.ts:47 and :95). `PublishPost.idempotencyKey` is unique
  (schema.prisma:446), so a clip cannot be queued twice to the same account.
- Captions from the rule's template plus fitting search-trend terms (`assembleTrendCaption`,
  apps/api/src/engines/trends/trend-caption.ts:119).
- Every post starts `AWAITING_APPROVAL` (schema.prisma:449). `SocialAccount.autoPublishApproved` defaults
  to false (schema.prisma:313).
- Campaign rules restrict platforms and cap posts per day per creator (`allowedPlatforms`,
  `dailyLimitReached`, apps/api/src/engines/distribution/campaign-limits.ts:26 and :67).

### Autopilot

- `autoApproveClips` (apps/api/src/engines/distribution/pipeline.ts:200) approves a clip only when the
  workspace set `autoApproveAfterHours`, the render finished that long ago, compliance passed, and every
  campaign allows approval without a person. It does nothing while posting is paused and writes
  `CLIPS_AUTO_APPROVED` to the audit log.
- Posting without a person also needs the workspace switch (`autoPublishAllowed`, publish-clip.ts:31) and
  can be turned off for the whole deployment with `AUTO_PUBLISH_DISABLED=true`.
- `autopilotOn` (default-routes.ts:52) is true only when both switches are set.

### Scheduling and publishing

- `PublishPost.scheduledFor` (schema.prisma:461). YouTube and Facebook scheduled posts are uploaded early
  with the platform's own publish time (`NATIVE_SCHEDULE_PLATFORMS`, publish-clip.ts:154), so they post on
  time even if our worker is down.
- `publishClipPost` (publish-clip.ts:206) checks the global pause (publish-clip.ts:218,
  `PostingPause` row, schema.prisma:644), the campaign daily limit (publish-clip.ts:242), then uploads
  through `submitDirectVideo` (apps/api/src/integrations/direct-video.ts:87).
- Retries: at most 5 attempts (`MAX_PUBLISH_ATTEMPTS`, publish-clip.ts:133) with backoff of 2, 4, 8, 16
  minutes capped at an hour (`retryDelayMs`, publish-clip.ts:136). Each attempt is a `PublishAttempt` row
  (schema.prisma:910). An upload the platform did not confirm is marked failed with a message asking the
  user to check the account before retrying, so it is never re-sent blindly (`UNCONFIRMED_MESSAGE`,
  publish-clip.ts:22 and :394).
- When campaign slots are scarce, `rankPostsForPublishing` (publish-clip.ts:619) orders posts by predicted
  engagement and logs the decision.

### Calendar and queue

- `GET /api/v1/calendar` (routes.ts:759), publish queue (routes.ts:415), post now (routes.ts:470), edit
  time or caption (routes.ts:487), cancel (routes.ts:729), "Clip and post" with chosen accounts and time
  (routes.ts:607). Scheduling routes require the `post.schedule` permission (routes.ts:488).
- Per-clip destination state for the UI (`destinationFor`,
  apps/api/src/engines/distribution/destinations.ts:51).

## Gaps

1. **No per-app quota accounting.** YouTube Data API units and other per-app daily quotas are not tracked;
   quota errors surface only as failed attempts.
2. **No per-account rate cap outside campaigns.** Daily caps exist per creator per campaign. A workspace
   without a campaign has no cap per connected account.
3. **One master key for all tokens.** All workspaces' tokens share `ENCRYPTION_MASTER_KEY`. There is no
   key rotation procedure or per-tenant key.
4. **Series ordering.** Nothing enforces that Part 2 posts after Part 1 (series is in progress elsewhere).
5. **No LinkedIn.** Not planned until there is a clear creator need and an approved API use case.

## Target design

- A per-platform adapter interface: `connect`, `refresh`, `upload`, `status`, `schedule`, `metrics`,
  `revoke`, and a declared `limits` object (length, caption, posts per day per account, app quota cost per
  call).
- A quota ledger per app and per account, consulted before each call, with platform headers recorded.
- Envelope encryption: a data key per workspace wrapped by a master key held outside the database, with a
  documented rotation.

## Phased plan

1. **Account daily cap (Planned).** A conservative per-account posts-per-day default per platform, set
   below each platform's published guidance, editable downward only by workspaces.
2. **Quota ledger (Planned).** Record units spent per app per day for YouTube first; pause non-urgent
   calls when 80% is used.
3. **Adapter interface (Planned).** Move each provider behind the interface without behaviour change.
4. **Key rotation (Planned).** Re-encrypt tokens under a new master key with a dual-read window; then
   per-workspace data keys.
5. **Ordered series posting (Planned).** Scheduling refuses Part n before Part n-1 is posted.

## Risks and safeguards

- **Spam and platform bans.** Daily caps, human approval by default, the global posting pause, and no
  account rotation. Never create or use accounts that the creator does not own.
- **Duplicate posts.** Unique idempotency key per clip and account; unconfirmed uploads are not retried
  automatically.
- **Token exposure.** Encrypted at rest, never logged, revoked on disconnect, minimum scopes. Share links
  and tokens never appear in audit details.
- **Misleading captions.** Templates avoid bait and claims about the people shown (trend-caption.ts:20-24).

## How we will measure it

- Publish success rate on first attempt, by platform and error code (`PublishAttempt.errorCode`).
- Share of posts that went out within 5 minutes of `scheduledFor`.
- Accounts moved to `NEEDS_RECONNECT` per week, and time to reconnect.
- Share of posts approved by a person versus autopilot, per workspace.
- Quota headroom per app per day once the ledger exists.
