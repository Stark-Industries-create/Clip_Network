# Content ingestion architecture

Status: describes the code on branch `feat/engine-sota` as read on 2026-12-19. Anything marked
**Planned** does not exist in code yet.

## Purpose

Ingestion is the first step of the flow: it turns "a video the creator wants clipped" into a
`ChannelVideo` row with stored or reachable media, a known length, and a run style (layout, captions,
what to find). Everything downstream (understanding, strategy, editing, posting) reads from that row.

Ingestion must answer three questions for every source before any work is spent on it:

1. Where does the media come from, and can the worker reach it reliably?
2. Does the workspace have the right to download and repurpose it?
3. Does the plan allow this much work (length, analysis hours, clip count)?

Today the code answers questions 1 and 3 carefully. Question 2 is answered only by help text. This
document records that honestly and plans the fix.

## What exists today

### Entry points (all in `apps/api/src/engines/editing/replays.ts`)

| Route | Line | What it does |
| --- | --- | --- |
| `POST /api/v1/replays/preview` | replays.ts:205 | Reads a pasted link and returns the plan estimate before anything is queued. |
| `POST /api/v1/replays` | replays.ts:224 | Pasted YouTube, Twitch or Kick link. Validates the run style with `RunStyleSchema`, resolves the "what to find" strategy once (replays.ts:234), checks plan limits, finds or creates the creator, and queues a `ChannelVideo`. Returns `NEEDS_SEGMENT` (422) when the recording is longer than the plan allows and `PLAN_LIMIT_REACHED` (402) when the month is used up. |
| `POST /api/v1/uploads` | replays.ts:384 | Direct browser upload up to 2 GB (`MAX_UPLOAD_BYTES`, render-clip.ts:78) through a presigned S3 URL. |
| `POST /api/v1/uploads/:videoId/complete` | replays.ts:417 | Marks an upload as stored and queues it. |
| `POST /api/v1/uploads/from-link` | replays.ts:449 | Google Drive, Dropbox or direct MP4 link. Only the host is written to the audit log because share links can carry access tokens (replays.ts:467). Concurrency is capped per workspace and in total (replays.ts:461). |
| `POST /api/v1/replays/:videoId/more` | replays.ts:515 | Re-queues a recording whose extra moments were held by the Free plan cap. |
| `POST /api/v1/replays/:videoId/ask` | replays.ts:538 | New clips from a finished recording for a new ask. Reuses the stored transcript, so no new analysis hours are charged. Described in CONTENT_GENERATION_MODES.md. |
| `POST /api/v1/creators/:creatorId/watch` | replays.ts:622 | Turns on channel watching for a creator first added through a pasted link. |

### Link parsing and lookups

- `parseRecordingLink` (recording-sources.ts:147) accepts YouTube, Twitch and Kick recording URLs.
- `lookupRecording` (recording-sources.ts:228) reads title, length, channel and live state through
  yt-dlp metadata (`RECORDING_FIELDS`, recording-sources.ts:190). Nothing is downloaded at this step.
- `discoverRecordings` (recording-sources.ts:119) lists a Twitch or Kick channel's recordings.
- `downloadUrlFor` (apps/api/src/integrations/link-import.ts:21) rewrites Drive and Dropbox share links
  to direct downloads. `publicOnlyLookup` (link-import.ts:42) refuses private network addresses, and
  `downloadPublicVideo` (link-import.ts:77) enforces a byte cap.

### Channel watching

- `scanWorkspaceChannels` (apps/api/src/engines/editing/channel-monitor.ts:115) is called from the
  upkeep queue in `apps/api/src/worker.ts:211`. YouTube uses the public Atom feed
  (`tryFetchYouTubeChannelVideos`, apps/api/src/integrations/scheduler.ts:46); Twitch and Kick use the
  listing in recording-sources.ts.
- Short-form uploads are skipped (`isShortForm`, channel-monitor.ts:15; minimum length
  `MIN_WATCHED_RECORDING_SEC` = 180 s, channel-monitor.ts:12).
- Recordings published before watching started are not back-filled (`publishedBeforeWatching`,
  channel-monitor.ts:67).

### Data model

`ChannelVideo` (apps/api/prisma/schema.prisma:479) holds the source: `videoUrl`, `durationSec`,
`detectionStatus` (DETECTED, PROCESSING, CLIPPED, SKIPPED, MOMENTS_READY), `kind` (VIDEO, STREAM, SHORT,
LIVE), `segmentStartSec`/`segmentEndSec` for a chosen part, `runStyleJson`, `planHold`, and failure
counters. It is unique per `(creatorId, externalVideoId)`.

`RecordingAnalysis` (schema.prisma:676) is one analysis of a public recording shared by every workspace
that tracks it, so the same stream is never transcribed twice.

### Reaching YouTube

`apps/api/src/engines/editing/yt-dlp-access.ts` (header comment, lines 6-31) documents how the worker
reaches YouTube when YouTube refuses data-centre addresses: an optional proxy list with rotation and
rest periods (`noteYouTubeBlocked`, yt-dlp-access.ts:76), an optional cookies file from "a spare YouTube
account", and a proof-of-origin token service. See Gaps: this is in tension with our own policy.

### Rights confirmation today

- Pasted links, uploads and from-link imports have **no** ownership or permission attestation in the
  API. A search for attestation fields across `apps/api/src` finds none on these routes.
- The web copy tells creators to use recordings they have permission to clip
  (apps/web/src/lib/seo-content.ts:209 and :1278), but nothing records that they agreed.
- The media library does require it: `rightsConfirmed: z.literal(true)` in
  packages/shared/src/index.ts:571 (see ASSET_AND_AUDIO_SYSTEM.md).

## Gaps

1. **No rights attestation on ingestion.** A public URL is treated as enough to download and repurpose.
   This contradicts the policy below.
2. **Access workarounds.** Proxy rotation, spare-account cookies and bot-check tokens in
   yt-dlp-access.ts are evasion of a platform's access controls. They should not be the primary path.
3. **No owner-verified sources.** We do not use the YouTube Data API or Twitch API with the creator's own
   OAuth to prove channel ownership before clipping that channel.
4. **Uploads do not resolve the "what to find" ask.** `/uploads` (replays.ts:397) and
   `/uploads/from-link` (replays.ts:458) store the run style without `resolveStrategy`, unlike
   `/replays` (replays.ts:234), so an ask sent with an upload does not steer picking. The web app only
   shows the field for pasted links today (see CONTENT_GENERATION_MODES.md).
5. **No content fingerprinting.** Two workspaces can clip the same third-party recording; nothing detects
   it beyond the shared analysis row.

## Target design

Every source gets a **provenance record** before it is analysed:

- `sourceKind`: OWN_UPLOAD, OWN_CHANNEL (OAuth verified), AUTHORISED_CHANNEL (written permission on
  file), CAMPAIGN (a creator's clipping programme the workspace joined), OTHER.
- `attestation`: who confirmed, when, the exact wording shown, and the IP-free user id. Stored on the
  `ChannelVideo` and in `AuditLog` (schema.prisma:564).
- `evidence`: optional link or file (permission email, campaign id).

Rules:

- OTHER is refused. A public URL never grants permission by itself.
- OWN_CHANNEL is preferred for watched channels: the creator connects the channel with read-only OAuth,
  and the monitor only watches channels proven this way or covered by a CAMPAIGN record.
- Media access uses official APIs or the creator's own upload first. Proxy rotation and spare-account
  cookies are removed from the default path; if any fallback remains it is documented, opt-in per
  deployment, and never used to defeat a block on content we lack rights to.

## Phased plan

1. **Attestation checkbox (Planned).** Add a required `rightsAttested: true` and `sourceKind` to the
   request bodies of `/replays`, `/uploads`, `/uploads/from-link` and `/creators/:id/watch`. Reject
   without it. Log `SOURCE_RIGHTS_ATTESTED` to `AuditLog`. Copy follows the calm-dialog tone.
2. **Store provenance (Planned).** Additive migration: `ChannelVideo.sourceKind`,
   `rightsAttestedAt`, `rightsAttestedById`, `rightsEvidence`. Backfill existing rows as `UNKNOWN` and
   ask on next use.
3. **Fix strategy on uploads (Planned).** Call `resolveStrategy` in both upload routes, same as
   replays.ts:234. Add a test next to `apps/api/src/__tests__/content-strategy.test.ts`.
4. **Owner-verified channels (Planned).** Read-only YouTube and Twitch OAuth to prove channel
   ownership; mark verified creators. Watching unverified channels requires a CAMPAIGN or
   AUTHORISED_CHANNEL record.
5. **Retire access workarounds (Planned).** Turn spare-account cookies and proxy rotation off by
   default; review whether any fallback is acceptable under platform terms. Prefer official APIs and
   uploads.
6. **Takedown path (Planned).** A route and admin action to stop all work on a source, archive its clips
   and cancel scheduled posts, with an audit entry.

## Risks and safeguards

Policy (applies to every ingestion path):

- Never assume a public URL grants permission to download or repurpose. Require an ownership or
  permission attestation for third-party content and keep it on record.
- Do not evade platform access controls (bot checks, rate limits, account bans). No account rotation.
- Keep only the host of share links in logs (already done, replays.ts:467); never log tokens.
- Keep SSRF guards on user-supplied URLs (`publicOnlyLookup`, link-import.ts:42; `assertPublicUrl` in
  replays.ts:455).

Risks:

- Friction from the checkbox lowers paste-to-clip conversion. Mitigation: one sentence, remembered per
  creator once attested, never per clip.
- Retiring the YouTube workarounds may raise analysis failures on data-centre hosts. Mitigation: push
  uploads and OAuth-verified sources; show a clear message (`YOUTUBE_BLOCKED_REASON`,
  yt-dlp-access.ts:208) instead of silently retrying through proxies.

## How we will measure it

- Share of new `ChannelVideo` rows with a stored attestation: target 100% after phase 2.
- Share of watched channels that are OAuth-verified or covered by a campaign record.
- Ingestion failure rate by platform and reason (from `automationError` and `analysisCostJson`).
- Time from submit to first clip (`firstClipReadyAt` minus `detectedAt`, schema.prisma:479 model).
- Count of takedown requests and median time to fully stop work on a source.
