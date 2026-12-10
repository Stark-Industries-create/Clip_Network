# Live clipping plan: clips while a YouTube broadcast is still live

Status: built behind `LIVE_CLIPPING=off|youtube` (default off), 2026-12-10. Rollout steps 1 to 7 are in the code; step 7's
"internal workspaces first" is left to whoever turns the switch on. Not done yet: timestamp mapping (`vodOffsetSec`,
see "Timestamp mapping" below), the optional summary alert when a stream ends, and the live wording on the
Livestreams page (the recording page and the pipeline status have it).

## What was built

| Piece | Where |
|---|---|
| `LiveWindow` table, live fields on `ChannelVideo`, `ClipJob.liveWindowIndex` | both Prisma schemas, migration `20270104000000_live_clipping` |
| Window grid, ownership, charging, settings (pure) | `apps/api/src/engines/editing/live-windows.ts` |
| Live playlist, DVR depth, paced segment download, live render sections | `apps/api/src/engines/editing/live-fetch.ts` |
| Live mode of the analyzer (`request.live`) | `recording-analysis.ts` |
| `analyzeLiveWindow`, window claim, plan holds | `apps/api/src/engines/editing/live-automation.ts` |
| Task kind `LIVE_ANALYZE`, live work filter and job counting | `services/worker-pool.ts` |
| A clip finishing on a live broadcast leaves it live | `render-clip.ts` `refreshSourceStatus` |
| Final pass charges only `durationSec - liveChargedSec`, never refused once live hours were paid | `source-automation.ts` `analyzeSource` |
| Monitor sets `liveClipping` when it first sees a stream live; the end-of-stream move no longer needs an empty `clipJobId` for a live row | `channel-monitor.ts` |
| Stage `CLIPPING_LIVE`, recording page wording, live alert wording | `pipeline.ts`, `PipelineStatus.tsx`, `humanize.ts`, `app/replays/[id]/page.tsx`, `notifications.ts` |
| Plan feature `liveClipping` (Starter, Pro, Enterprise) | `packages/shared` `SAAS_PLANS` |

Every request to YouTube, live or not, goes through the proxy: yt-dlp with `youTubeAccessArgs()`, and every playlist
and segment through `youTubeFetch`. Alongside this, the channel photo lookup for YouTube now goes through
`youTubeFetch`, and shared scan helpers no longer receive YouTube media URLs while a proxy is set (they would have
fetched them straight from the server).

## Goal

Today a broadcast waits as LIVE until it ends and the replay is processed, then the whole replay is analysed.
For long IRL streams that means first clips arrive hours after the moment happened. Live clipping analyses
the stream in rolling windows while it runs, so the first clips land about 25 to 30 minutes after a stream
starts. A final pass on the replay fills in what the windows missed.

## Traps found in the current code

1. **Render completion ends the live state.** `refreshSourceStatus` in `render-clip.ts` (about line 145-163)
   sets the recording to PROCESSING when a clip renders. The monitor's end-of-stream transition
   (`channel-monitor.ts`, about line 166) only matches LIVE / FINALIZING / DETECTED rows with `clipJobId: null`.
   The first live clip would stop the recording from ever being marked as ended. Guard this first.
2. **The analysis queue only takes finished recordings.** `readySources`, the `analyzeSource` claim and
   `readyWorkFilters` in `worker-pool.ts` (about line 90) all require `detectionStatus: 'DETECTED'`. Live work
   needs its own claim path.
3. **Live streams have no captions or heatmap.** Every window goes through Whisper, so live clipping always
   costs ASR time or money. Gate it to paid plans first.
4. **The final pass already exists.** First-pass mode keeps earlier clips and adds only moments that do not
   overlap them (`withoutMadeOverlaps` in `first-pass.ts`, `earlierClips` in `source-automation.ts`).
   Reconciliation reuses that instead of a new dedupe system.

## Step 0: spike (must come first)

Unknown: whether yt-dlp `2026.10.26` (pinned in `Dockerfile.api`) can reliably fetch a time range of an
in-progress YouTube live through the PO-token provider and the WARP route. Two candidate methods:

- `--live-from-start` with `--download-sections`: experimental DASH support, fetches by sequence from the
  stream start, may be slow many hours in.
- The live HLS playlist (`-g`): covers only the DVR window. `fast-section.ts` measures time from the
  playlist's first segment, so windows need an absolute anchor (`#EXT-X-MEDIA-SEQUENCE` times segment length,
  or `#EXT-X-PROGRAM-DATE-TIME` if sent).

Also measure: how to find the live edge (`%(duration)` is null while live), behaviour of streams without DVR
(only about the last minute), the 12-hour DVR cap, and how many YouTube requests one window costs.

Deliverable: a script under `apps/api/scripts/` run against three public live streams, its findings, and a
choice of method.

### Spike results (2026-12-10, run from a home connection, yt-dlp 2026.10.26)

Script: `apps/api/scripts/live-window-spike.ts`. Three live streams: one IRL stream about 50 minutes in, and two
24/7 NASA streams.

| Stream | Segment | Playlist lists | Server still serves | 20-min window |
|---|---|---|---|---|
| IRL stream, 53 min in | 2 s | last 15 min | from the start (sequence 0) | 600 segments, 0 failed, 29 s |
| NASA 24/7 A | 5 s | last 35 s | last 6 h | 240 segments, 0 failed, 12 s |
| NASA 24/7 B | 5 s | last 30 s | last 37 min | 240 segments, 0 failed, 11 s |

Findings:

- **Method chosen: the live HLS playlist, fetched by segment number.** The playlist lists only the last 30 s
  to 15 min, but every segment URL carries `/sq/N/`, and replacing `N` fetches older segments as far back as
  the stream's DVR reaches. One yt-dlp call per window gives the URL; the rest are plain media requests. The
  signed URL is valid for about 6 hours.
- **`--live-from-start` with `--download-sections` does not work**: yt-dlp aborts with "This format cannot be
  partially downloaded".
- **Anchor works.** On a normal broadcast the sequence starts at 0 with the stream, so stream time is
  `sequence x segment length`. Checked against `#EXT-X-PROGRAM-DATE-TIME` and the stream's start time: they
  agree within a few seconds. Segment length differs per stream (2 s and 5 s), so read it from
  `#EXT-X-TARGETDURATION`; never assume it.
- **Live edge**: the last listed segment, from the playlist. No need for yt-dlp's duration (null while live).
- **DVR depth varies a lot** (37 min to the whole stream). Find it per stream (the script binary-searches the
  oldest served segment) and mark stretches beyond it LOST.
- **Rate limit**: an unpaced burst of about 100 segment requests gets HTTP 401 for the rest for a while. 40
  requests a second for 600 segments passed; the script paces at 30 a second. Production must pace too.
- **Audio only is enough for analysis**: about 7 MB per 20 minutes. Joined with ffmpeg `concat` it gives a
  continuous file of the right length.

From the production VPS (2026-12-10, worker container, Node 22.23.5):

- **Through WARP, with the PO-token provider:** works. yt-dlp and every segment request went through
  `http://warp:1080`; a 20-minute window of the IRL stream (60 min in, DVR from the start) took 20.8 s with
  600 segments and 0 failed.
- **Direct from the server's own address:** yt-dlp is refused with "Sign in to confirm you're not a bot".
  Live clipping therefore depends on the WARP route staying usable; if Cloudflare's addresses get flagged
  too, live windows stop until the route is fixed (the same back-off as `noteYouTubeBlocked`).
- Node 22.23 honours `NODE_USE_ENV_PROXY=1` (it warns that `EnvHttpProxyAgent` is experimental). Production
  code should pass the proxy explicitly instead of relying on that flag.

Not yet checked:

- Whether replay timestamps match live sequence time once the stream ends (rerun on this stream's replay).
- Streams past 12 hours, and a stream with DVR turned off.

## Data model

A new table, so each window has its own lease, status and charge, and retries across worker replicas stay
idempotent:

```prisma
model LiveWindow {
  id          String    @id @default(uuid())
  sourceId    String    // ChannelVideo.id
  index       Int
  startSec    Float     // seconds since the stream started
  endSec      Float
  status      String    @default("PENDING") // PENDING, RUNNING, DONE, FAILED, LOST (fell out of DVR)
  leaseUntil  DateTime?
  manifestKey String?
  chargedSec  Float     @default(0)
  attempts    Int       @default(0)
  error       String?
  createdAt   DateTime  @default(now())
  @@unique([sourceId, index])
  @@index([status, leaseUntil])
}
```

New `ChannelVideo` fields: `liveStartedAt`, `liveCoveredSec`, `liveChargedSec`, `vodOffsetSec`, `liveClipping`.
New `ClipJob` field: `liveWindowIndex`. Migrate both the SQLite and the Postgres schema. Clip ids keep
`stableClipId(sourceId, start, end)` on the stream-start timeline.

## Engine changes

1. **`live-windows.ts` (new, pure).** `planLiveWindows` returns the next window (default 20 min, 2 min
   overlap, 90 s behind the live edge, at least 10 min of new material) and marks stretches that left the DVR
   as LOST. `momentsOwnedBy` gives each moment exactly one owning window (by its start, inside the window minus
   half the overlap at each inner edge). `chargeForWindow` charges only seconds not covered before.
2. **`recording-analysis.ts`.** A `live: { edgeSec }` request option accepts `is_live`, uses the edge as the
   length, uses the method chosen in step 0, and skips captions and heatmap. The window is the existing
   `segment`.
3. **Shared analysis.** Reuse `sharedAnalysis` with a separate cache id (`externalVideoId + '~live'`), so
   workspaces watching the same channel share each window and the live cache never collides with the replay.
4. **`analyzeLiveWindow` (new).** Claim the next window with the same create-or-`updateMany` lease pattern;
   analyse; pick per workspace; keep owned moments not overlapping earlier clips; then in one transaction,
   with the lease still held, charge hours with the existing guarded increment, reserve clip quota, create
   clips and advance `liveCoveredSec`. It never writes `detectionStatus`.
5. **`render-clip.ts`.** `refreshSourceStatus` leaves LIVE / FINALIZING sources alone (only sets
   `firstClipReadyAt`). Section downloads use the live fetch path while the source is LIVE.
6. **Final pass.** When the monitor moves LIVE to DETECTED, the normal `analyzeSource` runs; live clips are
   already in `earlierClips`, so overlapping moments are dropped. Charge only `durationSec - liveChargedSec`,
   and never refuse the final pass for lack of hours once live hours were paid.
7. **Timestamp mapping.** Cross-correlate about 20 s of audio around one live clip between the live window
   and the replay to find `vodOffsetSec`; shift earlier clips by it before dedupe. On a weak match assume 0
   and log it. Rendered live clips are never re-cut.
   **TODO (not built):** the column exists and stays 0; the final pass compares live clips with replay moments
   as if both used the same timeline. The spike found the live sequence time and the stream's start time agree
   within a few seconds, which `withoutMadeOverlaps` tolerates for moments that overlap; a moment that only
   touches a live clip across a larger shift could be clipped twice. Measure on a real replay (see "Not yet
   checked" above) before building the cross-correlation.
8. **Plan limits.** Stop planning windows at `maxRecordingHours` or when hours run out; set `planHold` and
   keep the status LIVE.

## Worker loop

- New task kind `LIVE_ANALYZE` in the analysis queue of `worker-pool.ts`, tried before ordinary recordings
  because it is time-sensitive.
- `readyWorkFilters` gains LIVE sources with `liveClipping` and monitoring on.
- Running live windows count toward the plan's `workerConcurrency`.
- No new timer: the channel monitor already runs every 5 minutes, and planning happens at claim time.
- Document the live lease under "Scaling workers" in `PRODUCTION_DEPLOYMENT_GUIDE.md`.

## Flags

- Env `LIVE_CLIPPING=off|youtube` (default off), plus `LIVE_WINDOW_SEC`, `LIVE_OVERLAP_SEC`, `LIVE_EDGE_LAG_SEC`.
- Plan feature `liveClipping` in `SAAS_PLANS` (`packages/shared`), paid plans first.
- The monitor sets `ChannelVideo.liveClipping` when it first sees the stream live, fixing the choice for that
  stream.

## Notifications and UI

- Keep one alert per recording (`recording-ready:${id}`, fired by `firstClipReadyAt`) with live wording; no
  alert per window. Optionally one summary when the stream ends.
- New pipeline stage `CLIPPING_LIVE` (`pipeline.ts`), shown in `PipelineStatus.tsx`, `humanize.ts`, the
  recording page and the livestreams page: "Clipping live: covered up to 1:40:00, 4 clips", with LOST
  stretches marked.

## Tests

- `live-windows.test.ts`: property test over random edge growth: windows cover `[0, edge - lag]` with no
  gaps, overlap never exceeds the setting, total charge equals covered seconds, every moment has one owner.
- `live-automation.test.ts`: two concurrent claims give one RUNNING and one BUSY; a lost lease writes
  nothing; repeating a window creates no new clips.
- Final pass charges only the remainder, skips overlapping moments, applies `vodOffsetSec`.
- Regression: a clip rendering on a LIVE source leaves it LIVE, and the end-of-stream transition still fires.
- Recording analysis in live mode no longer returns NOT_READY for `is_live`.

## Rollout, one PR each

0. Spike script and findings (no product code).
1. Schema migration and `live-windows.ts` with property tests.
2. `refreshSourceStatus` guard and its regression test (safe on its own).
3. Live mode in `recording-analysis.ts` and the live section fetch, behind the env flag.
4. `analyzeLiveWindow`, the worker task kind and concurrency counting.
5. Final-pass charging, timestamp mapping and earlier-clip shifting.
6. Pipeline stage, notification wording and web UI.
7. Plan feature flag: internal workspaces first, then paid plans.

## Risks

| Risk | Mitigation |
|---|---|
| More YouTube bot checks | One shared fetch per window across workspaces; 30-minute back-off on a block without counting a failure; cap live streams per worker |
| Ranking sees only 20 minutes | Top 2-3 per window above a quality floor; the final pass adds the rest; record the stage for offline comparison |
| Moments cut at window edges | Overlap at least the maximum clip length; ownership rule removes duplicates |
| No DVR, or stretches leave the DVR | Mark LOST; the final pass covers them |
| Replay differs from the live DVR | Live clips stay valid; the offset only affects dedupe |
| Whisper cost and latency | Paid plans only; watch the real-time factor per window |
| Monitor and live task touch the same row | The live task never writes `detectionStatus`; a running window simply finishes |

## Effort

About one to two weeks after the spike, which itself is about a day. The spike decides whether this is
feasible on the current yt-dlp and network setup at all.
