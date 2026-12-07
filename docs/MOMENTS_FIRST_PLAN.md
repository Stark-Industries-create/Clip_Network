# Moments-first channel flow

Status: proposal, not built. Written 2026-12-07.

## Why

Today adding a channel starts a brute-force run:

1. The worker scans the channel.
2. It analyses the newest long video.
3. It renders every chosen highlight up to the plan cap. Each render uses up monthly clips and worker time.
4. It queues posts for approval.

The user sees nothing useful until renders finish. They never chose which moments were worth rendering. Shorts, uploads and streams look the same.

Proposed flow:

1. **Paste channel**
2. **See the videos** in three tabs: Long videos, Streams, Shorts.
3. **See the best moments** of each analysed video, as previews. Nothing is rendered yet.
4. The user clicks **Clip** or **Clip & post** on a moment. Only that moment renders.

Autopilot stays as an opt-in that keeps today's automatic behaviour.

## What exists already (reuse, don't rebuild)

- `Highlight` (schema.prisma, model Highlight) already stores a moment with start, end, scores, reason and a nullable `clipId`. A moment with no `clipId` is exactly a moment that has not been rendered.
- `draftMomentsJson` already shows caption-only moments while analysis runs (replays/[id] page). It is read-only.
- yt-dlp discovery (`youtube-source.ts`) already reads `live_status` and duration in one flat call.
- Approve and post endpoints exist: `POST /clips/:id/decision` and `POST /clips/:id/posts`.
- Autopilot settings exist:
  - `Workspace.autoApproveAfterHours`
  - `Workspace.autoPublishEnabled`
  - `CreatorAccount.watchNewRecordings`
  - `SocialAccount.autoPublishApproved`
- Missing: a way to turn one moment into a rendered clip on demand. Today every ClipJob is created inside `analyzeSource`.

## Phase 1: videos grouped by kind

**Data.** Add `ChannelVideo.kind String @default("VIDEO")`, with values VIDEO, STREAM, SHORT and LIVE. It is an additive migration, mirrored in `schema.prisma` and `schema.postgresql.prisma`.

**Discovery** (`youtube-source.ts`):

- Read three tabs with flat playlist calls: `/videos` (15), `/streams` (15) and `/shorts` (10). Each call is a few seconds and fetches no media.
- Each tab sets the kind:
  - `/shorts` sets SHORT;
  - `/streams` with `was_live` sets STREAM, and `is_live` sets LIVE;
  - `/videos` sets VIDEO, or SHORT if under 180 s.
- Twitch and Kick: archives set STREAM and live sets LIVE.
- The Atom-feed fallback has no kind. It falls back to length, and analysis fills `durationSec`.
- Backfill existing rows by length only: under 180 s is SHORT, everything else VIDEO.

**API.**

- `GET /monitor/videos?creatorId=&kind=` returns a count per kind, so the tabs can show numbers.
- Add-channel (`POST /creators`, then `/monitor/scan`) runs the scan right away. It returns once the list is stored, so the next screen is not empty.

**Web.** A channel page at `/creators/[id]` (or `clips/new/creator/[id]`, whichever we keep) with:

- tabs **Long videos · Streams · Shorts · Live now**;
- a grid of cards with thumbnail, length, publish date and a status chip (Not analysed, Finding moments 40%, 6 moments, Clipped 2).

Onboarding and HeroPasteBar route to this page after adding a channel. The "newest broadcast is being clipped" toast goes away.

Shorts tab: Shorts are already short-form, so their action is **Repost** (post as-is to the other apps), not "find moments". Repost can ship later; for now the tab is listed with "Clip anyway".

## Phase 2: moments without rendering

**Analysis stops at moments.** In `analyzeSource` (source-automation.ts), behaviour depends on the setting:

- **Moments-first (new default):** write every chosen highlight as a `Highlight` row with `clipId = null`. Create no ClipJob, no PublishPost and no render. Set the video to a new status, `MOMENTS_READY`. Only analysis hours are charged; monthly clips are not.
- **Autopilot on** (a new workspace setting `clipMode: 'MOMENTS' | 'AUTOPILOT'`): run today's path unchanged.

**What gets analysed automatically.** On channel add, the newest 1 long video or stream is analysed, as now. Other videos are analysed only when the user clicks **Find moments**. That reuses `POST /monitor/videos/:id/clip`, renamed in the UI.

**Cheap first.** Captions plus the replay heatmap give draft moments within seconds (this already exists, as `draftMomentsJson`). Show them at once and mark them "draft". The full analysis then replaces them with ranked moments. The free queue stays one analysis at a time, but each analysis is shorter because nothing renders.

**Preview without rendering.** A moment card shows:

- a YouTube embed starting at `startSec` (`youtube-nocookie.com/embed/<id>?start=&end=`), or the thumbnail plus timestamp for Twitch and Kick;
- the transcript lines of the moment;
- the score and reason (from `Highlight.reason`);
- its length.

No storage and no ffmpeg.

## Phase 3: render on click

New endpoint: `POST /api/v1/highlights/:id/clip` with body `{ post?: boolean, scheduledFor?, accountIds? }`.

- Checks the monthly clip quota at this point. This is where the clip is charged.
- Creates the ClipJob from the Highlight. This is the same code `analyzeSource` uses today, moved into a shared function `createClipFromHighlight()` so Autopilot and on-demand share it. It sets `Highlight.clipId` and queues the render.
- With `post: true`, the clip is created already APPROVED with PublishPosts to the chosen accounts. `readyPosts` posts it once the render completes.
- Idempotent: a second click on the same moment returns the existing clip.

Moment card buttons:

- **Clip** renders it and goes to Approvals.
- **Clip & post** renders and posts. A small sheet lets the user pick the apps and a time, defaulting to all connected apps and now.
- **Edit first** renders, then opens the editor.

Render time per clip is about 30–90 s, so the card shows progress in place.

## Phase 4: Autopilot as opt-in

- Settings page and onboarding last step: "Autopilot: clip and post new videos without asking". Off by default for new workspaces.
- Existing workspaces that already have `autoApproveAfterHours` or `autoPublishEnabled` set are migrated to AUTOPILOT, so their behaviour does not change.

## Order of work and size

| # | Piece | Touches | Size |
|---|---|---|---|
| 1 | `kind` column, discovery from 3 tabs, backfill | schema ×2, migration, youtube-source, recording-sources, channel-monitor | M |
| 2 | Channel page with tabs and status chips; onboarding redirect | web: new page, onboarding, HeroPasteBar | M |
| 3 | `createClipFromHighlight()` extracted, no behaviour change | source-automation | S |
| 4 | Moments-first branch in analyzeSource, `MOMENTS_READY`, `clipMode` setting | source-automation, schema, pipeline status mapping | M |
| 5 | `POST /highlights/:id/clip` with quota at render | routes, quota | S |
| 6 | Moment cards with embed preview and Clip / Clip & post | web: video page | M |
| 7 | Autopilot toggle and migration of existing workspaces | settings, onboarding | S |

Steps 1–2 ship value alone: clear tabs and no wasted analysis of Shorts. Steps 3–6 are the core change and should ship together. Step 7 last.

## Tests

- Unit tests:
  - kind mapping from `live_status`, tab and duration;
  - `createClipFromHighlight` idempotency;
  - quota charged at render, not at analysis.
- API tests:
  - moments-first analysis creates Highlights and no ClipJobs;
  - Autopilot analysis still creates and renders;
  - `/highlights/:id/clip` with `post: true` reaches PublishPost APPROVED.
- Local e2e with the IShowSpeed channel:
  - tabs show the right counts;
  - one long video shows moments with no renders;
  - clicking Clip & post on one moment renders exactly one clip.

## Open questions

1. Should moments-first be the default for everyone, with Autopilot opt-in (proposed), or should the user choose at onboarding?
2. Should Shorts **Repost** (post the Short as-is to TikTok and Reels) be part of this, or later?
3. Should a moment be clippable on a phone straight from a notification ("6 moments found in your new stream")?
