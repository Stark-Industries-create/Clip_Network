# Clip Network build plan (handoff document)

This file is the working task list for building the platform described in
[ARCHITECTURE.md](ARCHITECTURE.md). It is written so that any engineer or AI agent can pick up the next
unchecked task without the conversation that produced it. Update the checkboxes and the "Current state"
section in the same commit as the work.

## How to work in this repository

- **Web app look and workflow:** [FRONTEND_REFERENCE.md](FRONTEND_REFERENCE.md) (premium patterns, our theme
  tokens, navigation, core workflow, next UI steps). Read it before changing `apps/web`.
- **Read first:** [ARCHITECTURE.md](ARCHITECTURE.md) (design, three engines, target data model),
  [../STATUS.md](../STATUS.md) (what runs today), [../PRODUCTION_DEPLOYMENT_GUIDE.md](../PRODUCTION_DEPLOYMENT_GUIDE.md).
- **Tooling:** pnpm via Corepack (`corepack pnpm …`; plain `pnpm` may not be on PATH on Windows).
  - Build everything: `corepack pnpm -r run build`
  - Typecheck: `corepack pnpm -r run typecheck`
  - Tests: `corepack pnpm -r run test` (API tests use throwaway SQLite files under `apps/api/data/`)
  - One API test file: `cd apps/api && corepack pnpm exec vitest run src/__tests__/<file>.test.ts`
- **Database schema:** edit `apps/api/prisma/schema.postgresql.prisma`, then copy it to
  `schema.prisma` changing only `provider = "postgresql"` to `provider = "sqlite"` (CI fails on any other
  difference). Generate the migration without a database:
  `cd apps/api && node node_modules/prisma/build/index.js migrate diff --from-schema-datamodel <old copy> --to-schema-datamodel prisma/schema.postgresql.prisma --script > prisma/migrations/<timestamp>_<name>/migration.sql`
  then `node node_modules/prisma/build/index.js generate --schema=prisma/schema.prisma`.
  Migrations must be additive (deploys roll back images, not schemas).
- **Shared package:** `packages/shared` must be rebuilt (`corepack pnpm --filter @clip-network/shared build`)
  before the API sees changes to it.
- **Local end-to-end stack** (production images, MinIO instead of R2):
  `docker compose -p clip-network-e2e -f docker-compose.prod.yml -f docker-compose.e2e.yml --env-file <env file> up -d --build`,
  app at http://127.0.0.1:8080. The env file needs the variables listed at the top of `docker-compose.e2e.yml`.
- **Conventions that are enforced in review:**
  - User-facing text is plain English: no env var names, enum values, HTTP codes or words like
    sandbox, worker, ingest, execution, pipeline, telemetry, webhook. API `error` strings are shown to
    users verbatim. Zod default messages are already replaced globally (`packages/shared/src/index.ts`).
  - Every workspace-owned query filters on `workspaceId`; return 404 (not 403) for other workspaces' IDs.
  - Every mutation that matters writes `logAudit(...)`.
  - Nothing pretends: features that need a provider show "not set up" and never fake a result.
  - Web pages: loading state, error state with Retry, empty state, buttons disabled while busy.
  - Do not commit secrets; `.env*` files are ignored.

## How the clipping backend works (read before changing the pipeline)

Three engines share one database; a separate worker process (`apps/api/src/worker.ts`,
`services/worker-pool.ts`) does the heavy work, the API serves the web app. Queues: `analysis`, `render`,
`publish`, `metrics`, `upkeep` (`WORKER_QUEUES`; empty = all).

1. **Discovery** (upkeep, about every 60 s): each tagged creator's channel is listed with `yt-dlp`
   (`engines/editing/recording-sources.ts`, `channel-monitor.ts`). New recordings become `ChannelVideo` rows.
   On the first scan of a channel only the newest is queued; older ones are `SKIPPED` ("Not clipped" in the
   UI, "Clip this recording" re-queues via `POST /monitor/videos/:id/clip`). Twitch listings carry no date:
   it is read from the VOD thumbnail URL (`thumbnailEpoch`).
2. **Analysis** (`engines/editing/source-automation.ts` then `recording-analysis.ts`): plan limits (longest
   recording, analysis hours, clips per month) checked first. Transcript from platform captions when there
   are any; otherwise audio in 2-minute windows through local whisper (`speech-timing.ts`, hosted ASR when
   configured). Energy, chat and heatmap signals per 10-minute window. Candidates scored on hook,
   entertainment, information, emotion, context, audience (model, when `HIGHLIGHT_LLM_*` is set) plus topic,
   campaign and length; best 20-50 trimmed to pauses and saved as `ClipJob` + `Highlight` (score, category,
   reason). The analysis is shared across workspaces per recording (`RecordingAnalysis`, 3-minute lease
   renewed by the running worker; others see "Analysis in progress" and check again every 2 minutes).
   Progress is saved per window, so a restarted worker continues.
3. **Render** (`render-clip.ts` `produceClipMedia`): downloads only the clip's section, frames it (face
   tracking with follow paths, facecam/PiP/two-speaker layouts, or a person's crop box), re-times captions
   word by word from the clip's own audio, applies the editing style (captions, colour and LUT grade, zooms,
   pause removal and transitions, music with ducking, effects, cutaways, template graphics, voice clean-up,
   -14 LUFS) and encodes 1080x1920 with FFmpeg (or 1080x1350, 1080x1080 or 1920x1080 for a version exported
   in another shape from the editor); verifies, stores MP4 and thumbnail, runs the optional logo
   check, emits `clip.ready`.
4. **Campaign engine** (`engines/campaign/service.ts`, every 5 s): checks each ready clip against its
   campaigns: Passed / Needs review / Failed with reasons; failed clips are disqualified unless allowed.
5. **Approval**: people approve or reject (single or bulk, or Autopilot for passed clips); editors make new
   versions that render without touching the approved one.
6. **Posting** (`engines/distribution/publish-clip.ts`): one post per posting rule, so one approval posts to
   every routed account at once; now or scheduled (YouTube and Facebook get it early and publish it
   themselves). Every attempt recorded; safe failures retried with backoff; uncertain ones never resent.
   TikTok goes to the creator's inbox until `TIKTOK_DIRECT_POST=yes`.
7. **After posting**: metrics sync into Analytics; upkeep sends notifications, resumes plan holds, runs
   deletions; crashes go to error monitoring.

**Speed, learned 2026-11-26 on Lacy's Twitch channel (no platform captions, so every minute goes through
whisper):** a 26-minute recording took over an hour. Causes and fixes:
- The precise mode decodes every speech interval as its own file, one full 30-second whisper pass each
  (about 30 passes per 2-minute window, roughly 15x real time of work). The recording scan now uses whisper's
  single voice-detected pass (`transcribeSpeech(..., precise=false)`, timestamps mapped back to the original
  audio; checked by adding 5 s of silence: every word moved by exactly 5 s). Precise mode stays for refining
  candidates and for clip captions, which are re-timed from each clip's audio anyway.
- A fixed 150 s whisper time limit killed long windows ("time limit reached"); limits now scale with audio
  length and with the number of speech intervals (`whisperTimeoutMs`).
- Whisper threads now follow the cores the process may use divided by `WORKER_CONCURRENCY`
  (`whisperThreads`, override `WHISPER_THREADS`). The worker container defaults to `WORKER_CPUS=2`, too few
  for whisper on caption-less platforms (Twitch, Kick): use at least 4, better 8, or hosted transcription.
- Tool failures in logs now say why they stopped (time limit, exit code, last error line; `logSafeError`).

## Current state (update this section when you stop)

- **Last updated:** 2026-11-28.
- **M11 end-to-end UX audit (2026-11-28, latest):** sign-up to first clip is now register, two onboarding
  screens (paste a channel; where clips post and who approves) and the dashboard. Posting rules are made
  automatically when there is only one answer, Autopilot chosen in onboarding really turns on, and false
  claims, internal jargon and decorative "AI" styling were removed. The page merges followed on 2026-11-30
  (Livestreams merge held). Details in M11.
- **M10 review surface (2026-11-28):** from the OpusClip UI audit. The Approval Queue says "2 clips
  ready · making 3 more" per recording with "Review 2" (filters the queue to it); each clip card plays in place
  in its shape and shows its place in the recording, why it was picked, its highlight score, brand and rules
  checks, and three states (plays, file ready, can post to N of M accounts, with each blocked account's reason);
  transcript, grades and timeline open on demand; typical step times for the last 30 days sit under the queue.
  "Clip this recording" first shows what it uses from the plan. Details in M10.
- **M9.6 export, part 2 (2026-11-28):** the editor exports 1:1 (1080x1080), 4:5 (1080x1350) and 16:9
  (1920x1080) as well as 9:16, chosen under Crop > Format. The frame size runs from the version spec through
  `produceClipMedia` to the renderer, with captions, graphics, stickers, zooms and layouts placed for each shape;
  the preview, the compare view, the clip grids, the clip page's player, the version player and the calendar take
  each version's shape (`ClipJob.outputFormat`, new migration). Frame-diff tests per format pass, and a version
  exported in each shape renders at that size (`renderClipVersion` test); not yet exported from the browser, as
  the local stub storage cannot list. Details in M9.
- **M9.6 export, part 1 (2026-11-28):** a finished export opens beside the version it replaced, played together;
  "Compare versions" any time. Details in M9.
- **M9.5 timeline (2026-11-28):** split, cut and restore parts, trim the ends, move and resize text boxes
  in time, zoom, keyboard shortcuts; every edit round-trips through the draft and the export. Details in M9.
- **M9.4 tool rail, part 2 (2026-11-28):** framing by hand and layouts, free text boxes dragged into place
  (also the layers list) and library music, previewed and exported alike. Details in M9 below.
- **M9.4 tool rail, part 1 (2026-11-28):** the editor's look tools (caption presets and type, graphics,
  zooms and cuts, colour, sound, save as style), previewed live and in exact frames, exported as tuned. Details in M9.
- **M9.2 Full source tab (2026-11-28):** clips can be extended up to a minute either side from the
  recording's lines in the editor, previewed and exported. M9.2 is complete. Details in M9 below.
- **M9.2 transcript editing (2026-11-28):** cut words, fix or hide words, undo/redo, autosaved draft and
  "Export clip" in the editor; the export matches the preview (same captions file and length on the Lacy test clip).
  Two export bugs in caption timing after removed parts were fixed on the way. Details in M9 below.
- **M9.3 cuts and colour (2026-11-28):** the live preview skips the pauses the export removes (with every
  layer on the export's timeline) and shows the style's colour through a lookup table made by FFmpeg. M9.3 is done
  apart from drawing transitions while playing. Details in M9 below.
- **M9.3 overlays, bar and zooms (2026-11-28):** the live preview also draws the style's template graphics
  (by libass), the progress bar and the punch-in zooms like the export.
- **M9.3 stickers and frame fixes (2026-11-27):** the live preview now draws the export's emoji stickers
  (the API has the same images as the worker), and exact frames stay right with zoom punch-ins. Details in M9 below.
- **M9.3 exact paused frame (2026-11-27):** pausing the editor shows the frame the export would show,
  made by the worker with the export's own pipeline (`GET /clips/:id/editor/frame?t=`); on the Lacy test clip it
  matches the exported video at 42 to 45 dB PSNR and takes about 2.4 s. Details in M9 below.
- **M9.3 editor caption preview (2026-11-27):** captions in `/clips/[id]/edit` are drawn by libass in the
  browser (JASSUB) from the export's own ASS (`GET /clips/:id/editor/captions`); on the Lacy test clip the ASS is
  identical to the exported version's and the preview matched the export frames by eye. Details in M9 below.
- **Phase 6, home page (2026-11-27):** the hero's drawn mock-up is replaced by a real clip made by our
  own engine (`components/home/HeroClip.tsx`): a NASA Voyager 1 mission update (public domain; the page says
  NASA does not endorse Clip Network), High energy style with emoji, punchy sound and the progress bar,
  "Follow the speaker" layout, 12 s, 720p, 1.5 MB, in a phone frame, muted and looping with a sound toggle; with
  reduced motion it shows the still and a play button instead (code path only: the browser here cannot
  emulate the setting). A paste box in the hero keeps a pasted channel for after sign-up or sign-in
  (`sessionStorage cn.pendingChannel`) and the dashboard's box arrives filled with it. A style gallery
  (`components/home/StyleGallery.tsx`, section `#styles`) shows the same 6 seconds in six built-in styles,
  playing while pointed at, focused or tapped. Stale claims fixed ("4 Presets" is 10 styles; sound is
  placed between words, not "on every cut"). Clips live in `apps/web/public/media` (3.3 MB with stills);
  `Dockerfile.web` now copies `public` (it never did). Made with `bench-pipeline.js --render <id> --style
  <spec> --layout CENTER_CROP_9_16 --keep` (new `--layout`). **Seen in the browser:** desktop (1366 px): the clip
  plays beside the copy; gallery card plays on hover, others stay still; pasting a channel led to sign-up with
  the link kept, and after signing in the dashboard box held it; phone (375 px): fits the width, plays; no
  console errors.
- **Phase 5, part 3: camera switching (2026-11-27):** `scripts/speaker-framing.py`. Switching by voice
  already existed (each diarized voice matched to the face whose mouth moves with it; cuts on sustained turns,
  interjections keep the shot, crosstalk goes wide). Added:
  - **Reaction shots** (`reaction_shots`): in a close-up of 8 s or more, a 1.2 s cut to the listener when their
    face motion rises 1.5 standard deviations above their own usual level (a laugh, a nod, starting to answer),
    only while they are on screen, not in the shot's first or last 2 s, at most one per 8 s.
  - **Recordings edited from several cameras** (`follow_paths`): when the followed face is gone for 0.5 s while
    other faces are visible, the source cut to another angle; the frame jumps (within one sample) to the face
    that moves most, and smoothing stays within each angle. Before, the crop stayed where the person had been
    in the two-shot and showed the wall.
  - **Seen on real footage** (a 60 s section of a two-person studio podcast, used locally only and deleted
    afterwards): two voices matched to two faces, 12 shots including two reaction cuts (one to the host smiling
    during the guest's answer); before the angle fix most frames of the guest's turns showed the wall beside
    her, after it nearly all frames are on the speaker; a few short shots (about 13 s, 22 s, 31 s) still miss,
    likely angle changes the face detector did not catch. Tests: 3 more in `test_speaker_scripts.py` (8 pass).
  - **Not done:** speaker roles (host, guest) as a visible setting, and an automatic layout per clip.
- **Phase 5, part 2: bundled emoji and effects (2026-11-27):** with the owner's go-ahead the worker
  image downloads, checks (SHA-256) and bundles third-party media, listed in `THIRD_PARTY_NOTICES.md`:
  - **Colour emoji stickers:** 16 Twemoji 17.0.3 SVGs (CC-BY 4.0, credited on the `/docs` page under Credits)
    turned into 180 px PNGs in `/opt/clip-emoji` at build time (the worker's FFmpeg has librsvg). With a
    style's emoji on, `chooseStickers` picks words that have one (fire, money, love, crazy, dead, ...), as
    they are said, 1.2 s each, 2.5 s apart, at most four; they pop up (slide 40 px over 0.15 s) above
    bottom captions, below top ones; the black-and-white caption symbol is then left out. Without
    `CLIP_EMOJI_DIR` the old symbols stay.
  - **Recorded effects:** Kenney (CC0) drop, heavy punch and confirmation sounds as the pop, boom and chime
    (`/opt/clip-sfx`), used when the workspace's media library has none of its own; whoosh, riser and glitch
    stay synthesized (no good match in the packs; Kenney's glitch is 0.02 s).
  - **Music not bundled:** the CC0 music found is game chiptune, and better-suited free music is CC-BY
    (a credit on every posted clip). Music stays the workspace's own library.
  - **Seen on real footage:** Lacy's 22.9 s clip with emoji, Punchy sound and the bar: a 🤯 sticker popped up
    above the captions as "crazy" was said; the bar ran along the bottom; loudness -13.7 LUFS. The bundled
    effects decode through the renderer's own `amovie` chain; this clip planned only whooshes, so they were
    not heard in it. Tests: 3 more in `sound-and-overlays.test.ts` (including a real render of a sticker).
- **Phase 5, part 1: sound design and progress bar (2026-11-27):**
  - **Sound design** (`planSoundDesign`, `packages/clip-engine/src/sfx-engine.ts`): styled clips now plan their
    effects from the finished clip's speech instead of a fixed pop and a boom at 78 % of the clip (which could
    land on a word): a pop before the first word, a boom on the loud moment the analysis found, a whoosh into
    each zoom, a chime after a sentence ending on a number or key word, a quiet riser into a closing line after
    a pause. Pops, booms and chimes go only in pauses; whooshes go under speech at -22 dB when there is no
    pause (fast talkers); effects are 3 s apart, at most 5 (Punchy) or 2 of the strongest kinds (Subtle).
    Planned effects are logged with `RENDER_STEPS` (`sfx`). The effects themselves are still the built-in
    synthesized ones (or the workspace's recorded ones from the media library).
  - **Progress bar** (style `templates.progressBar`: top or bottom, in the caption highlight colour; style
    editor > Graphics). Drawn with `overlay` sliding a bar in (`progressBarFilterParts`): `drawbox` on FFmpeg
    5.1 does not re-evaluate its width per frame, so the bar stayed full (checked in the worker image).
  - `bench-pipeline.js --render <id> --style <spec.json> --keep` renders with another style and keeps the MP4.
  - Tests: `sound-and-overlays.test.ts` (7, including a real FFmpeg render of the bar); 263 API tests pass.
  - **Seen on real footage:** Lacy's 30.5 s clip rendered with High energy plus Punchy sound and a bottom bar:
    the bar covered 23 % at 7 s and 75 % at 23 s (expected 23 % and 75 %); the first plan gave only a pop
    (Lacy barely pauses), after the change two whooshes into the two zooms. The style editor shows the new
    control. Not judged by ear: how the effects sound (no listening here).
  - **Not done yet in Phase 5:** speaker roles and camera switching with reaction shots (no two-person
    recording in the local data to test against), colour emoji stickers and a bundled music and effects pack
    (both need third-party files downloaded: Twemoji is CC-BY 4.0, Kenney and OpenGameArt packs are CC0),
    keyword pop-up text, and plain-language style changes for graphics.
- **Phase 4, clip quality (2026-11-26):** `engines/editing/clip-context.ts`.
  - **Context-safe cuts** (`extendForContext`): a moment that opens mid-thought (connectives and pronouns
    pointing back) or on an answer whose question was cut reaches back to its setup (whole sentences, at most
    20 s, never across a pause of 1.5 s or into a neighbouring clip); one that ends mid-sentence or on a
    question runs on to the sentence end or the answer (at most 12 s); a short reaction right after ("no
    way", "haha") is kept. Used for model picks in the analyzer and for rule picks in `selectHighlights`.
  - **Flow grade** (`flowCheck`, `withFlow`): every moment with speech gets "makes sense alone" (the
    existing `context` score; averaged with the model's view when it gave one) and a reason ("It opens on an
    answer whose question is cut off."); poor flow lowers the rank. Idempotent, and also applied when a
    workspace chooses from an analysis made before this change.
  - **Near-duplicates** (`dropNearDuplicates`): shared candidates overlapping more than 40 % or sharing more
    than 70 % of their words with a better one are dropped before choosing.
  - **Model titles and reasons:** the prompt asks for a plain title (at most 60 characters, no bait) and one
    sentence per headline grade; `usableModelTitle` refuses bait, all caps and links, else `clipTitle` as before.
    Migration `20261209000000_highlight_reasons` (additive: `Highlight.reasonsJson`).
  - **Clip list:** Hook, Flow, Value (entertainment, information, emotion) and Trend (audience, topic,
    campaign) grades, each with what it measures and its reason on hover; a grade with nothing scored behind
    it is not shown (without a ranking model only Flow, plus Trend when topics or campaigns apply).
  - Tests: `clip-context.test.ts` (9); 256 API tests pass. On Lacy's 20.8-minute recording (rule picks) the same
    9 moments came out; 2 now carry a weak Flow grade with the reason (one opens with "Because…" right after
    the clip before it, which it may not reach into). The extension matters most for model picks, which are
    bare line ranges; not run here (no ranking model locally). **Seen in the browser (2026-11-27):** the e2e
    workspace's used analysis hours were reset to 0 for the test (plan unchanged), "STREAMER OF THE YEAR" was
    queued and made 3 clips in 3 minutes; the clip list shows "A+ Flow" on each, and its hover card reads
    "Makes sense without the rest of the recording. It opens with its own setup and ends on a finished
    thought."; no console errors. Only Flow shows (no ranking model locally). Found on the way: after Docker
    restarted overnight, the e2e MinIO container stayed stopped (exit 255) while the rest came back, and every
    analysis failed with "fetch failed" until it was started again.
- **Clip settings while the first broadcast is scanned (2026-11-26):** after a channel link is pasted
  on the dashboard (`QuickStart`), the scan of its newest broadcast runs in the background and a panel
  (`components/CreatorSetupPanel.tsx`) shows its progress ("Finding the best moments ... 42%", "Making clips:
  1 of 3 ready", "3 clips are ready") while the person picks the style (live previews of the built-in and
  workspace styles, or the workspace default), layout, clip length and sound effects. **Product goal kept:**
  choices are saved to the creator, not to one video, so they apply to this broadcast's clips that are not made
  yet and to every later broadcast; clipping stays automatic and channel-based. Migration
  `20261208000000_creator_clip_settings` (additive: `CreatorAccount.clipLengthPreset`, which wins over the
  workspace's Clip choice length in `loadChoiceProfile`, and `ChannelVideo.analysisProgress`, written by the
  analyzer at most every 5 s). Creator PATCH takes `defaultLayout` and `clipLengthPreset` (checked, audited).
  Left out on purpose: a "moments to look for" prompt (the scan and the model ranking are shared across
  workspaces per recording, so a per-workspace prompt cannot steer them without giving up that sharing) and
  a processing timeframe (it fits one-off videos, not channels clipped automatically). Test:
  `creator-setup.test.ts` (3); 247 API tests pass. **Walked on the rebuilt stack:** pasted twitch.tv/lacy into
  the e2e workspace, picked Clean minimal, Follow the speaker and 30 s while it ran; the 3 clips came out with
  that layout and style, 23-31 s long, about 2 minutes after pasting (the recording's scan and its sections,
  framing and captions were already cached from another workspace: renders about 24 s each); the panel ended on
  "3 clips are ready"; no console errors; fits a phone width. Not seen: the percentage on a fresh scan (this one
  came from the cache, so it showed no percentage).
- **End to end on the rebuilt stack (2026-11-26):** api, worker and web images rebuilt (Postgres
  Prisma client: build with `--build-arg PRISMA_SCHEMA=prisma/schema.postgresql.prisma`, as Compose does;
  without it the API stops on start). Migration `20261207000000_pipeline_timings` applied. Lacy's 25.7-minute
  Twitch recording, which had failed for hours with "Invalid timed speech cue", is now CLIPPED with 3 clips:
  its saved scan windows came from an earlier build and held overlapping lines; the analyzer now keeps
  transcript lines in order and inside the recording before using them (`orderedCues`, test in
  `fast-scan.test.ts`). Recorded on the recording: first clip 75 s after the scan finished, all 3 clips after
  2 min 12 s (the scan itself reused saved windows, 21 s, so it is not a scan-speed measurement). Two renders
  ran at once and each one's caption decoding took every core (captions 23-38 s, encode 16-40 s), so caption
  decoding now uses the job's share of the cores (`whisperThreads()`); not re-measured after that change.
  Admin > Jobs now also says "first clip N min after the scan" (minutes after the recording was found counts
  hours of earlier failures). Not seen in the browser: the Admin > Jobs line (the local test account is not a
  platform admin); its data was checked through `listJobs` in the worker container.
- **M8 Phase 3 (2026-11-26):** render speed, see "Render faster" under M8: a 30 s clip 76 s to 49 s,
  a new version with the same cut 16 s. 243 API tests pass. Worker image not rebuilt (measured with the new
  build copied into the running worker). Open: hardware encoding, cache cleanup, first-render captions
  (12-17 s) could reuse the analysis words.
- **M8 Phase 2 (2026-11-26):** recording scan 9.3x to 16.7x real time on the local stack (details
  under M8). The API test config now allows 60 s for each file's database setup (`apps/api/vitest.config.ts`):
  the full suite passes, 240 tests, where setup used to time out when every file started at once. Not
  rebuilt yet: the worker image (the numbers come from the new build copied into the running worker). Open
  in Phase 2: clips while the stream is live, a condensed transcript for the ranking model, and a baseline
  on three fixed public-domain recordings (only Lacy's recording measured so far). A resumed scan is covered
  by tests, not yet seen on the stack.
- **M8 plan agreed (2026-11-26):** local transcription only (no paid speech service); "roles" means
  speaker roles (camera switching) and clip formats; order speed, then clip quality, then editing, then the
  front end. M1-M6 committed on branch `feat/m8-fast-pipeline` (`a34b22f`). Phase 1 (measurement) done, see
  M8. 231 API tests; one render test in `editing-v3.test.ts` timed out under full-suite load and passes
  alone (the known saturation issue). Next: record a baseline with the bench script, then Phase 2.
- **End-to-end on a real channel + workflow and UI pass (2026-11-26, latest):** Twitch channel "lacy" added to
  the local stack's throwaway workspace "Gap Walk Studio" (plan set to PRO there for the test; three test-mode
  accounts TikTok, YouTube Shorts and Instagram routed to the creator, posting is simulated). Its two newest
  recordings (21 and 26 min) went through the faster scan. **Seen end to end:** the 21-minute recording
  produced 3 clips (scores 98, 90, 78; first render 1 min 58 s, 37 s of it downloading the section); "Approve
  and post" in the clip list posted the clip to TikTok, YouTube Shorts and Instagram in the same second
  (test-mode accounts, `PUBLISHED_SANDBOX`). The 26-minute one failed once with "Invalid timed speech cue"
  (overlapping words from the single pass, now cleaned; worker image rebuilt, not yet re-run). Seen
  weaknesses: titles are the first spoken sentence ("Would you like to change your flight or dismiss?"),
  and without a ranking model only "Right length" is graded; both improve with `HIGHLIGHT_LLM_*`. Backend fixes
  from this run are under "How the clipping backend works". UI work (see `docs/FRONTEND_REFERENCE.md`):
  dashboard paste box (`QuickStart`: paste a channel link, it is tagged, scanned and clipped), setup
  checklist, Livestreams as cards with real dates, reasons and "Clip this recording", clip list per recording
  with score, A-D quality grades, inline preview and "Approve and post", short sidebar (ten items plus a
  closed More), no breadcrumbs, bigger titles, deeper dark palette, larger radii, sticky style preview.
  Typecheck green; API tests pass when the machine is not saturated (4 files timed out in setup while whisper
  used every core; they pass alone).
- **Last gaps (2026-11-26, latest):** the items left open for a release, an audit or paid providers are now
  built: legacy compliance writes removed from the renderer; TikTok Direct Post behind an "approved by
  TikTok" switch; jump cuts with transitions; a workspace media library (music bed with ducking, recorded
  sound effects, cutaway footage) plus Pexels stock footage; animated template graphics; logo detection
  with any vision model; a crop box in the clip editor. Migration `20261206000000_media_library` (additive:
  `MediaAsset`, `ClipJob.cropJson`, `detectedLogosJson`, `logosCheckedAt`). 227 API tests and 2 clip-engine
  tests pass (new: `editing-v3.test.ts` 7 with real FFmpeg renders, `media-library.test.ts` 3,
  `tiktok-direct.test.ts` 2); typecheck green. Providers are optional and say "not set up" without keys:
  nothing here has run against real TikTok, Pexels or a vision model.
- **Gap pass (2026-11-26, later):** closed every gap that needs no outside account or decision: notification
  catch-up after worker downtime, clip archive, error monitoring, colour grade LUTs, Facebook native
  scheduling and a moving-face follow in speaker close-ups (details under M2, M3, M5, M6). Migration
  `20261205000000_archive_and_cursors` (additive: `ClipJob.archivedAt`, `UpkeepCursor`). 216 API tests and
  2 clip-engine tests pass (new: `error-monitor.test.ts` 5, `facebook-scheduling.test.ts` 2, one more each in
  `notifications.test.ts`, `clip-review.test.ts`, `editing-styles.test.ts` and `layouts.test.ts`); typecheck
  green. `follow_paths` in `speaker-framing.py` checked with synthetic samples in the worker image's Python.
  **Walked on the rebuilt Docker stack (api and web images; Postgres):** migration applies; on a throwaway
  workspace a rejected clip showed Archive, archiving showed the notice and the toast, wrote
  `CLIP_ARCHIVED`, hid it from All and listed it under Archived; a clip waiting for review offered no
  Archive. The style editor shows the Colour grade picker and Grade strength (enabled once a grade is
  picked); no console errors. Not seen in the browser: the calendar's "On Facebook" label (needs a live
  Page), a graded render on the stack, or a real Sentry event. The worker image was not rebuilt. Still open,
  and why: M1 legacy compliance removal (waits one production release), M3 TikTok Direct Post (TikTok app
  audit), M5 transitions (no clip has more than one segment yet; needs a jump-cut feature first), M5 music
  bed, SFX library, logo detection, stock B-roll and motion templates (licensed providers), M2 crop box
  (left out on purpose; layouts cover it).
- **M6 (2026-11-26):** notifications, analytics filters, the shared rate limiter and the admin job
  dashboard and the worker queue split done (see M6). 193 API tests pass (4 new in `notifications.test.ts`,
  3 in `analytics.test.ts`, 4 in `rate-limit.test.ts`, 4 in `admin-jobs.test.ts`, 1 in
  `worker-pool.test.ts`), plus data deletion (7 in `data-deletion.test.ts`): 200 API tests; typecheck green.
  Open in M6: error monitoring (needs an account).
- **Milestone in progress:** M5 (editing engine v2) — styles, captions, sound, colour, zooms, layouts and
  the edit planner done; music, transitions, LUTs and provider-gated items open.
- **Layouts (2026-11-26):** picture-in-picture, two-speaker split and gliding speaker close-ups added (see
  M5). 177 API tests pass (8 new in `layouts.test.ts`, including real FFmpeg renders of each layout);
  typecheck green; `steady_faces` checked in the worker image with synthetic samples.
- **Verified 2026-11-26 on the rebuilt Docker stack (layouts):** the clip editor lists the two new layouts
  with their hint; on the NASA "A question for Carlos or Nikki" clip, "Two speakers" queued version 4, the
  worker rendered it (141 s: download 63, framing 10, transcribe 27, render 37) and, with no two clear
  faces in that audience shot, showed the wide scene as intended; history says "Changed layout". Fixed
  during the walk: with more than two people on screen the split picked two arbitrary faces; it now
  uses the two people who speak longest (voices matched to faces), else only exactly two steady faces.
  Not seen: a split on a real two-person recording (none in the local data).
- **Found during the walk, fixed:** restarting the worker mid-analysis left the recording's analysis
  lease (`ChannelVideo.nextAutomationAttemptAt`, 15 min, renewed every 5 min) in place, so on a one-job
  plan an edited version waited about 10 minutes behind an analysis nobody was running. Leases are now
  3 minutes: analyses renew every 30 s (`ANALYSIS_HEARTBEAT_MS`, `source-automation.ts`), renders every
  60 s (`RENDER_LEASE_MS`, `render-clip.ts`), so a stopped worker frees the slot within 3 minutes.
  Leases are not cleared at worker start because several workers may share the database. No subprocess in
  the API runs synchronously, so the heartbeat keeps running through long jobs. 177 tests pass. Verified on the
  Docker stack: after a rebuild, new analyses hold 3-minute leases.
- **Uncommitted:** M1 to M5 and the M6 work so far are all uncommitted in the working tree.
- **Verified 2026-11-26 on the local Docker stack (M5):** migration `20261201000000_editing_styles`
  applies; Editing styles page lists the ten built-ins with previews; "Copy and change" on High energy
  plus "captions at the top, black and white, no sound effects" applied all three (preview updated),
  saved and became the workspace default (audited). On a real NASA clip, "Change it with words" with
  "bigger captions and more zooms" queued version 2 built from the workspace default; the worker rendered
  it (black and white, top captions at size 74, word fill on the final-caption path) and made it current.
  The M4 "Why this moment" panel is now seen on a clip page. All ten built-ins also rendered on FFmpeg 5.1.
  Not seen in the browser: a zoom punch-in on the real clip (covered by tests and the FFmpeg 5.1 check).
- **Render speed (2026-11-26, local stack, 32.6 s clip):** 198–374 s down to 138 s. Speaker framing reads
  the video forward once instead of seeking per sample (73 s, always killed at its 40 s limit, down to
  9–29 s, same shots; close-ups now actually happen); captions are timed from the clip's audio before the
  render, so the clip is encoded once instead of twice; the encode uses `veryfast`. Each render now logs
  `RENDER_STEPS` with per-step times. Remaining biggest step: the section download (61 s, `yt-dlp
  --force-keyframes-at-cuts` re-encodes the section); every new version downloads it again.
- **Tests (M5):** 169 API tests (9 new in `editing-styles.test.ts`) and 2 clip-engine tests pass.
- **Next steps:** commit M1–M5; then the rest of M5 (layouts, LUTs) or M6. Left open on purpose: M2 bulk
  archive and crop box; M3 TikTok Direct Post and native YouTube/Facebook scheduling; M5 music bed, SFX
  library, B-roll and logo detection (need providers).
- **Verified 2026-11-26 on the local Docker stack (M4):** migration `20261130000000_scoring_profiles`
  applies; Clip choice page saved a custom 25–45 s range with "Useful" weighted highest (stored on the
  profile, audited); the Livestreams page lists live, in-progress (with "Finding moments" for recordings
  being analyzed) and recent recordings with length and transcript source. Fixed during the walk: the
  Automatic label said 20–45 s while the picker uses 12–45 s. Not seen in the browser: the "Why this moment"
  panel, which needs an automatic clip made after this change (covered by `worker-pool.test.ts`).
- **Verified 2026-11-26 on the local Docker stack (M3):** migration `20261129000000_scheduling` applies;
  on a new rendered clip routed to two test-mode accounts: set the Shorts destination's caption and a time
  tomorrow from the clip page, then "Approve and schedule" with a time three minutes ahead; the Shorts post
  kept its own time and the Reels post took the approval time; the calendar (month and week) showed both,
  dragging the Shorts post to the next day moved it (same time); the worker posted the Reels post when due
  (attempt PUBLISHED, account "last post" set) while a recording analysis was using the plan's only job
  slot. Fixed during the walk: approval with a time overwrote destinations that already had their own
  time; due scheduled posts waited behind the plan job limit (now they skip it, see M3).
- **Verified 2026-11-26 on the local Docker stack (M2):** migration `20261128000000_clip_versions_reviews`
  applies; on the e2e clip: "Ask for changes" with a note set it to Changes requested and showed the
  note in the history; the editor's caption list loaded the current captions, refused captions past the
  new end with a clear message, then queued version 2 (cut 10–25 s, Clean minimal, one typed caption);
  the worker rendered it, stored a thumbnail, made it current and returned it to Awaiting approval with
  the brand check re-run; version 1 played next to version 2; the approval queue showed the new thumbnail
  and "Approve selected" approved it. Review events: REQUEST_CHANGES (v1, with note), EDIT (v2), APPROVE
  (v2); audit: CLIP_CHANGES_REQUESTED, CLIP_EDITED, CLIP_APPROVED. Fixed during the walk: the e2e nginx
  override now also allows the local MinIO origin in `img-src` (production R2 is https and was fine).
- **Tests:** 146 API tests (7 new in `clip-review.test.ts`) and 2 clip-engine tests pass; typecheck and
  build green.
- **Tests (M3):** 153 API tests (6 new in `scheduling.test.ts`, 1 new in `worker-pool.test.ts`) pass.
- **Tests (M4):** 160 API tests (7 new in `scoring.test.ts`) and 2 clip-engine tests pass.
- **Done in M1** (not yet committed):
  - Schema + migration `apps/api/prisma/migrations/20261127000000_campaign_engine`: Campaign,
    CampaignCreator, CampaignRule, ComplianceResult, ComplianceException, EngineEvent; ClipJob gains
    `campaignStatus`, `campaignEvaluatedAt`, `campaignAutoPublish` (backfilled for existing clips).
  - Pure evaluator and request schemas: `packages/shared/src/campaigns.ts` (14 rule types,
    PASSED / NEEDS_REVIEW / FAILED, per-rule explanations with timestamps, exceptions, scoring).
  - Event bus: `apps/api/src/engines/events.ts` (`clip.ready`, `campaign.rules_changed`, leased claims).
  - Engine: `apps/api/src/engines/campaign/service.ts` (default campaign per creator synced from the
    creator form, evaluation, re-evaluation on rule change, consumer loop with a safety sweep,
    report + CSV).
  - Routes: `apps/api/src/engines/campaign/routes.ts` (CRUD, creators, rules, evaluate, report,
    preview, clip compliance, exceptions).
  - Hooks: renderer emits `clip.ready` (`engines/editing/render-clip.ts`); clips that are ready at creation are
    evaluated inline before routing (`server.ts` ingest); autopilot and automatic posting require
    `campaignEvaluatedAt` and `campaignAutoPublish` (`engines/distribution/pipeline.ts`, `engines/distribution/publish-clip.ts`);
    campaign-required hashtags are added to posts; worker runs the engine every 5 s and creates
    missing default campaigns at start (`worker.ts`).
  - API suite: 139 tests pass (130 existing, fixtures adjusted; 9 new campaign engine tests).
  - Campaigns UI: list, create and detail pages (Overview, Creators, Rules + test panel, Report + CSV, Exceptions), clip "Brand check" panel with "Allow anyway", approval queue badge, sidebar renamed (`apps/web/src/app/campaigns/`, `components/campaigns/`, `lib/campaigns.ts`).
  - Engine split (no behaviour change): route groups moved out of `server.ts` (now ~1,870 lines) into
    `engines/editing/routes.ts` and `engines/distribution/routes.ts`; shared helper types in
    `engines/shared.ts`. Services moved: `engines/editing/` holds channel-monitor, channel-profile,
    recording-analysis, recording-sources, render-clip, source-automation, speech-timing, video-details,
    youtube-source; `engines/distribution/` holds pipeline, publish-clip, post-metrics.
    `services/worker-pool.ts` stays (cross-engine scheduler). Python script paths in render-clip and
    speech-timing now resolve `../../../scripts/`. Typecheck, build and 139 tests green after the move.
- **Verified 2026-11-27 on the local Docker stack (Postgres):** migration applies; the worker created
  default campaigns for existing creators; in the browser: campaign list, create campaign, add a
  "Banned words" rule, "Test these rules" shows Failed with the reason, Report tab, creator-rules
  campaign shows its rules read-only.
- **Verified 2026-11-26 on the rebuilt Docker stack (after the engine split):** a real 20 s clip
  (synthetic source uploaded through the clip upload URL, rendered by the worker) passed its creator's
  default campaign; a new active campaign with a "Clip length: at least 45 seconds" rule re-evaluated it
  to Failed ("The clip is 20s; it must be at least 45s.") and the clip became Disqualified; "Allow
  anyway" with a reason turned it Passed and back to Awaiting approval; removing the exception failed it
  again; allowing again passed it. Audit log has CAMPAIGN_CREATED, CAMPAIGN_RULE_ADDED and
  COMPLIANCE_EXCEPTION_GRANTED. Fixed during the walk: the clip page did not refresh its approval state
  after "Allow anyway" (`BrandCheckPanel` now takes `onChanged`).
- Legacy compliance removal (M1) waits one production release.

---

## M1 — Engine boundaries and Campaign Intelligence Engine

Goal: campaigns are a real entity; every rendered clip gets PASSED / NEEDS_REVIEW / FAILED per
campaign with a reason per rule; distribution respects it.

- [x] Schema and migration (see Current state).
- [x] Shared evaluator `evaluateCampaignRules`, `combineCampaignResults`, rule config schemas, labels.
- [x] Event table and consumer (`engines/events.ts`).
- [x] Campaign service: default campaign per creator, evaluation, re-evaluation, reports.
- [x] Campaign routes registered in `server.ts` (`registerCampaignRoutes`).
- [x] Distribution gates: autopilot and auto-post need a verdict and `AUTO_IF_PASSED` on every campaign.
- [x] Worker loop + default campaign backfill.
- [x] **Campaign engine tests** — `apps/api/src/__tests__/campaign-engine.test.ts` (9 tests). Cover: whole-word
      matching with timestamps; FAIL vs REVIEW vs exceptions; misconfigured and human-only rules never
      pass; hashtags/aspect/duplicate/clickbait; default campaign created with creator, cannot be deleted,
      creator-managed rules return 409; ingest evaluates ready clips before routing (FAILED → DISQUALIFIED);
      MANUAL campaign keeps a passing clip out of autopilot; required hashtags added to post captions;
      rule change re-evaluates via `runCampaignEngine`; pausing a campaign removes its verdict; tenant
      isolation (404, cannot attach another workspace's creator); API keys cannot create campaigns (403).
- [x] **Campaigns UI** (`apps/web/src/app/campaigns/`). Replace the current rules tester page with:
  - List page: name, brand, status, dates, creators, rule count, passed / needs review / failed counts;
    "New campaign" button; creator default campaigns shown in a separate "Creator rules" group.
  - Create/edit page: fields from `CreateCampaignRequestSchema`; creator multi-select; target platforms;
    approval policy ("Wait for approval" = MANUAL, "Post automatically when it passes" = AUTO_IF_PASSED).
  - Rules editor: add/edit/disable/delete rules with a form per rule type (labels from
    `CAMPAIGN_RULE_LABELS`); severity toggle "Block the clip" / "Ask a person"; rules managed by the creator
    form are read-only with a link to the creator page. A "Test these rules" panel calls
    `POST /api/v1/campaigns/preview`.
  - Report tab: totals, per-rule counts, clip table, date filter, "Download CSV" (`/report?format=csv`).
  - Exceptions list with revoke.
  - Clip detail (`apps/web/src/app/clips/[id]/page.tsx`): "Brand check" panel from
    `GET /api/v1/clips/:id/compliance` showing each campaign, each rule outcome, explanation and
    evidence time; "Allow anyway" (admins) opens a reason dialog → `POST /api/v1/compliance/exceptions`.
  - Approval queue: show the campaign status badge (Passed / Needs review / Failed) and the first problem.
  - Sidebar: rename "Brand rules" to "Campaigns".
- [x] **Move existing code into engines** (no behaviour change): split `apps/api/src/server.ts` route
      groups into `engines/editing/routes.ts` (creators, monitor, clips, sources) and
      `engines/distribution/routes.ts` (social accounts, routes, publish queue, approvals, analytics);
      move `services/*` accordingly. Do it in small commits with the full test suite green after each.
- [x] Remove the legacy per-clip compliance writes in `render-clip.ts` (2026-11-26, on the product owner's
      request rather than after a release). Renders and versions no longer run `evaluateClipCompliance` or
      write `compliancePassed`/`complianceScore`/`complianceReportJson`; they clear `campaignEvaluatedAt` and emit
      `clip.ready`, and the campaign engine writes the verdict. The ingest and automatic-clip paths still
      evaluate once at creation (they need a verdict before the first render).
- [x] Update `STATUS.md` and the e2e browser walk (create campaign, add rule, see a clip fail with a
      reason, grant an exception, see it pass).

## M2 — Review and clip editing

Goal: reviewers can fix a clip instead of rejecting it, and every decision is recorded.

- [x] Schema (migration `20261128000000_clip_versions_reviews`, additive): `ClipVersion` (`version`,
      `kind` ORIGINAL/EDIT/REGENERATE, `editSpecJson` with the full settings and `changes`, `captionsJson`
      for typed captions, `renderStatus`, `renderAttempts`, `errorMessage`, `outputKey`, `thumbnailKey`,
      `durationSec`, `createdById`); `ClipJob` gains `currentVersion` and `thumbnailKey`.
      **Deviation:** versions are referenced by number, not by id: `ComplianceResult.clipVersion` and
      `PublishPost.clipVersion` (set when the post goes out). Version 1's row is written lazily the first
      time a clip is edited (`ensureOriginalVersion`), so no clip-creation path changed and no backfill
      was needed; `GET /versions` shows version 1 from the clip until then.
- [x] `ReviewEvent` table (`clipId, clipVersion, actorId, action, notes`). Every decision writes one plus
      an audit entry (`CLIP_APPROVED` / `CLIP_REJECTED` / `CLIP_CHANGES_REQUESTED`); edits and
      regenerations write `EDIT` / `REGENERATE` events and `CLIP_EDITED` / `CLIP_REGENERATED` audits.
      `GET /clips/:id/reviews` returns them with the actor's name.
- [x] Roles: `OPERATOR` (shown as "Reviewer") and `EDITOR` in `ROLE_WEIGHT` between VIEWER and MEMBER;
      permission matrix in `apps/api/src/permissions.ts` (`clip.review`: owner, admin, member, operator;
      `clip.edit`: owner, admin, member, editor); `requirePermission` in `auth.ts`; `/auth/me` returns
      `permissions`; team page invite and role options. Scheduling for operators comes with M3.
- [x] `CLIENT` role for an agency's customers, weighted below VIEWER so every workspace route refuses it.
      `ClientCampaignAccess (memberId, campaignId)` lists the campaigns a client may see; a clip belongs to a
      campaign through its `ComplianceResult`. Client routes in `engines/editing/routes.ts`:
      `GET /client/review`, `GET /client/clips/:id/media-url`, `POST /client/clips/:id/decision`. Invites carry
      `campaignIds` (`WorkspaceInvite.campaignIdsJson`), and `PUT /workspace/members/:id/campaigns` changes
      them. Account routes take `minRole 'CLIENT'`. The web app keeps the active workspace in
      `lib/active-workspace.ts` and sends `X-Workspace-Id`. Accepting an invite opens the workspace joined, and
      clients land on `/client`. Tests: `client-isolation.test.ts` (two clients, one agency).
- [x] Editor API (`engines/editing/routes.ts`, service `engines/editing/clip-versions.ts`):
      `POST /clips/:id/versions` `{ baseVersion, edits: { trim, layout, captionStyle, captions, title }, notes }`
      → 202 and a queued version (409 when `baseVersion` is stale or another version is still being made);
      `POST /clips/:id/regenerate` `{ baseVersion, durationSec?, captionStyle?, notes }` (re-centres the cut);
      `GET /clips/:id/versions`; `GET /clips/:id/versions/:n/media-url`. `instructions` (free-text LLM edit
      plan) is not accepted yet: it belongs with M5's edit plans. **Crop box (2026-11-26):** `edits.crop`
      (`{x,y,width,height}` fractions, at least 20 % each, inside the picture; null removes it), stored on the
      version spec and `ClipJob.cropJson`. The boxed area fills the vertical frame and replaces facecam and
      speaker framing for that clip. Clip editor: "Crop the picture" with a draggable box over the source
      thumbnail (arrow keys too) and width/height sliders.
- [x] Renderer: `produceClipMedia` (in `render-clip.ts`) is the shared download-render-verify-store core;
      `renderStoredClip` and the new `renderClipVersion` both use it. A version renders in the worker
      (`worker-pool.ts` picks queued versions after clip renders), shifts SFX cues and speaker turns to the
      new cut, uses typed captions instead of generated ones, and only on success becomes the clip's
      current version (back to Awaiting approval, `campaignEvaluatedAt` cleared, `clip.ready` emitted, posts
      blocked by a rejection unblocked). A failed version leaves the clip untouched. Exhausted version
      renders are failed by the worker like clip renders.
- [x] Thumbnails: a still frame (`ffmpeg -ss min(1, d/3) -frames:v 1`) is stored next to every rendered MP4
      (`thumbnailKey` on the clip and the version); `GET /clips` returns a signed `thumbnailUrl`; the clip
      library and approval queue show it, falling back to the recording's thumbnail.
- [x] Bulk actions: `POST /clips/bulk` `{ clipIds (≤100), action: APPROVE|REJECT|ARCHIVE|UNARCHIVE, notes }` with
      per-clip results; approval queue has select-all and "Approve selected" / "Reject selected".
      **Archive (2026-11-26):** `ClipJob.archivedAt`. Only settled clips can be archived: not being made, not
      waiting for a decision, no version on the way, no post still to go out (each refused in plain words),
      so archiving never changes what gets posted. Archived clips refuse decisions and new versions until
      brought back. Audited `CLIP_ARCHIVED` / `CLIP_UNARCHIVED`. Clip library hides them except under the new
      "Archived" filter; clip page has Archive / Bring back (`clip.review`) and a notice. Test in
      `clip-review.test.ts`.
- [x] Drafts: "Ask for changes" (`decision: CHANGES_REQUESTED`, note required in the UI) sets approval to
      `DRAFT` ("Changes requested"); the campaign engine leaves DRAFT alone; a new version returns the clip
      to Awaiting approval. Clip library has a Draft filter.
- [x] UI (`components/clips/`): `ClipEditor` (timeline with start/end handles, ±1 s nudges, layout and
      caption-style pickers, title, "Write the captions myself" cue editor seeded from the current captions,
      "Make new version", "Make it again" at 15/30/45/60/90/120 s), `VersionHistory` (status per version,
      what changed, watch any version next to the current one), `ReviewPanel` (note, Approve and post, Ask
      for changes, Reject with confirm, review history with notes). Controls follow `permissions`.
- [x] Tests: `apps/api/src/__tests__/clip-review.test.ts` (7 tests): timing shift; queue/stale/overlap/
      caption-range validation; failed version leaves the clip alone; successful version becomes current,
      returns to review, carries typed captions and shifted SFX, verdict stamped with the version; decisions
      with notes and DRAFT surviving the campaign engine; regenerate re-centres; bulk per-clip results;
      editor/operator/viewer permissions and tenant isolation.

## M3 — Distribution: scheduling and calendar

- [x] Schema (migration `20261129000000_scheduling`, additive): `PublishPost.scheduledFor`,
      `publishAttempts`; `PublishAttempt` (`postId, startedAt, finishedAt, outcome PUBLISHED|SUBMITTED|RETRY|
      FAILED|UNCONFIRMED|DEFERRED, errorCode, errorDetail, retryAt`); `SocialAccount` gains `status`
      (CONNECTED / NEEDS_RECONNECT), `permissionsJson`, `lastPublishedAt`, `lastCheckedAt`, `isDefault`
      (`accountName` and the existing `avatarUrl` cover display name and photo). New post status `CANCELLED`.
- [x] Scheduler: the worker posts SCHEDULED posts whose time has come (`dueScheduledPosts`, picked first in
      `worker-pool.ts`, for any approved clip, independent of Autopilot, and outside the plan's job limit:
      posting is short network work and must not wait behind a long analysis). `publishClipPost`
      (`engines/distribution/publish-clip.ts`) records every try as a `PublishAttempt`; failures the platform
      certainly did not post (`retryable` from `dispatchSocialPublish`: media upload refused, HTTP 429) go back
      to SCHEDULED after 2, 4, 8, 16 minutes and fail after 5 tries; anything that may have reached the
      platform is never retried automatically; the claim refuses any post that already has a platform ID.
      Token refresh failures mark the account NEEDS_RECONNECT; successful posts set `lastPublishedAt`.
- [x] API: `PATCH /publish-queue/:id` `{ captionText?, scheduledFor? | null }` (caption validated per
      platform; time must be in the future and within 90 days; an approved clip's post becomes SCHEDULED, one
      still in review keeps the time for approval); `POST /publish-queue/:id/cancel`;
      `GET /calendar?from&to&accountId&campaignId` (at most two months; each post placed at `publishedAt` or
      `scheduledFor`, with `editable`); approval accepts `scheduledFor` (all destinations wait for it; any
      destination that already has a time keeps it). New permission `post.schedule` (owner, admin, member,
      reviewer).
- [x] Campaign `targetPlatforms` (posts are not created for other platforms, in ingest, automatic clipping
      and late routing) and `maxPostsPerDay` (counted per UTC day across the campaign's creators; a post over
      the limit moves to the next day's start with a "Waiting for <date>" message and a DEFERRED attempt).
      Helpers in `engines/distribution/campaign-limits.ts`.
- [x] TikTok Direct Post (`video.publish`), 2026-11-26, **off until TikTok approves the app's audit**. Switch:
      `TIKTOK_DIRECT_POST=yes` (environment or Admin > Integrations > TikTok). With it on, sign-in asks for
      `video.publish` (accounts connected before must sign in again), TikTok posts go out like other platforms
      (no inbox step), and each post first asks `creator_info/query` for the audiences the creator allows:
      a public account posts `PUBLIC_TO_EVERYONE`, unlisted the narrowest offered of friends/followers/self,
      private `SELF_ONLY`; if that audience is not offered the post fails rather than being posted more widely.
      Off, the inbox flow is unchanged. Test: `tiktok-direct.test.ts` (2, fake API).
- [x] YouTube native `publishAt` and custom thumbnail (2026-11-26; **not yet run against real YouTube**: no live
      account here). A scheduled Short on a directly connected **public** YouTube account is uploaded up to
      2 hours ahead (`YOUTUBE_EARLY_UPLOAD_MS`; needs at least 20 minutes of lead, `YOUTUBE_MIN_LEAD_MS`, for
      YouTube to process it) as a private video with `status.publishAt`, so YouTube publishes it on time even if
      our worker is down then; unlisted and private accounts, and posts due sooner, go out at their time as
      before. Such a post is SUBMITTED with its time kept (`isScheduledOnYouTube`); the status check treats
      "processed but private with a publish time" as still waiting (it used to count "processed" as posted).
      Moving it on the calendar or the clip page calls `videos.update` with the new time; cancelling takes the
      time off so it stays private and never goes live (the upload stays on the channel, said in the post);
      changing its caption is refused with a pointer to YouTube Studio. After every YouTube upload the clip's
      still frame is sent with `thumbnails.set`; a refusal (unverified channel) or failure leaves the post
      fine and is recorded on the attempt (`THUMBNAIL_NOT_ALLOWED` / `THUMBNAIL_FAILED`). Calendar shows
      such posts as scheduled, "On YouTube, goes live at this time". Tests: `youtube-scheduling.test.ts` (2,
      against a fake YouTube that checks request bodies). 205 API tests pass.
- [x] Facebook native scheduled publish (2026-11-26; **not yet run against real Facebook**: no live Page here).
      Same rules as YouTube: a Reel scheduled more than 20 minutes ahead on a directly connected Page is
      uploaded up to 2 hours early and finished with `video_state: SCHEDULED` and `scheduled_publish_time`,
      so Facebook publishes it on time. Moving it posts the new `scheduled_publish_time` to the video;
      cancelling deletes the unpublished Reel ("Removed from Facebook before it went live."); changing the
      caption is refused with a pointer to Meta Business Suite. Shared helpers in `publish-clip.ts`
      (`isScheduledOnPlatform`, `schedulingPlatform`, `changePlatformSchedule`); calendar items carry
      `heldBy` ("On Facebook, goes live at this time"). Test: `facebook-scheduling.test.ts` (2, fake Graph API).
- [x] Account details refresh `POST /social-accounts/:id/refresh` (refreshes the sign-in, re-reads name,
      handle and photo via `fetchDirectProfile`; failure marks NEEDS_RECONNECT) and default accounts
      `PATCH /social-accounts/:id/default` (one per platform; posting rules preselect it). Social Accounts page
      shows "Sign in again", "Default", last post date, "Check now" and "Make default".
- [x] UI: Publishing Calendar (`/calendar`, sidebar "Calendar"): month and week views in the viewer's time
      zone, account and campaign filters, drag a post that has not gone out to another day (same time), side
      panel with caption and time editing and cancel. Review panel has an optional "Post at" time ("Approve and
      schedule"). Clip page "Where it posts" edits each destination's caption and time (`PostEditor`).
- [x] Tests: `apps/api/src/__tests__/scheduling.test.ts` (5 tests): scheduled approval, due selection, single
      post with attempt record and `lastPublishedAt`; time kept from review and used on approval, edit/cancel
      refused once out, 90-day limit; retry with backoff then give up, uncertain never retried; campaign
      platforms and daily limit, calendar filters and range limit; reviewer vs editor permissions and default
      accounts.

## M4 — AI clip generation controls

- [x] Duration presets (Automatic, 15/30/45/60/90/120 s, custom 8–180 s) on a per-workspace `ScoringProfile`
      (migration `20261130000000_scoring_profiles`). `clipLengthsFor` (`packages/shared/src/scoring.ts`) turns a
      preset into every length the pickers use; **Automatic reproduces the old hard-coded numbers exactly**
      (22 s target, 30/45 s caps, 12–45 s action windows, 10–60 s model picks, 60 s pad cap), so existing
      behaviour and tests are unchanged. `selectHighlight`, `selectActionMoments`, `padToPauses` and
      `selectHighlights` (`engines/editing/source-automation.ts`) take the lengths; presets aim for the preset
      and allow about ±30 %.
- [x] Weights per quality on the profile (hook, entertainment, information, emotion, context, audience,
      topic, campaign, duration; 0–5 each; null = defaults). The model prompt now asks for per-quality scores and
      a category next to `hook_score` (`integrations/llm-highlights.ts`, validated and clamped; unknown
      categories dropped). Topic, campaign (active campaigns' required topic / keyword / brand terms) and
      duration fit are computed (`scoreHighlight`). Total = weighted average of the qualities present
      (`weightedScore`). With custom weights, shared candidates are ranked by that total; with the defaults
      they keep the original ranking (hook score plus compliance boosts).
- [x] Categories (`HIGHLIGHT_CATEGORIES`) stored on `Highlight.category` (model category, else GAMEPLAY for
      loud-moment windows, else OTHER).
- [x] `Transcript` (one row per analyzed recording pointing at `transcript.json`, with source, language,
      cue count) and `Highlight` (one row per automatic clip: range, category, scores, total, who ranked it,
      model reason) written by `analyzeSource`. Clip detail returns `highlight`; the clip page shows "Why this
      moment".
- [x] Livestreams page (`/livestreams`): live now, being turned into clips (with progress: waiting, finding
      moments, n of m clips ready), recent recordings with length and transcript source. **Deviation:** no
      separate `Livestream` table; `ChannelVideo` already carries LIVE / FINALIZING / DETECTED states, and a
      split would duplicate them without a feature that needs it yet.
- [x] `ChannelVideo.durationSec` filled at detection from the yt-dlp listing (`%(duration)j` for YouTube,
      Twitch and Kick) and backfilled on a later scan when a live recording's length becomes known.
- [x] Settings UI (`/settings/clips`, sidebar "Clip choice"): length presets, custom range, weight sliders with
      plain-language labels, "Use default weights"; admins edit, others read; says when the ranking model is not
      set up (then only length, topic and campaign can be scored). API `GET/PUT /workspace/scoring-profile`
      (PUT is admin-only and audited as `SCORING_PROFILE_UPDATED`).
- [x] Tests: `apps/api/src/__tests__/scoring.test.ts` (7 tests: presets and Automatic equality, longer clips for
      a longer preset, weight-based choice vs default ranking, wrong-length shared candidates replaced, computed
      scores, model score parsing, profile API and permissions); `worker-pool.test.ts` checks the Transcript and
      Highlight rows.
- **Known limit:** model picks stay 10–60 s (the shared analysis is workspace-neutral and cached); presets
  above a minute are filled by the rule-based picker from the same transcript.

## M5 — Editing engine v2

- [x] Bug: word highlight was disabled on the automatic final-caption path (`render-clip.ts` passed
      `highlightWords = false`). Both caption paths now go through `captionAss()`, which always highlights;
      tested in `editing-styles.test.ts`.
- [x] Caption style editor (font, colours, position, box background, outline, shadow, words per line, lines,
      capitals) stored per style; key-word highlight (numbers, creator topics, long non-filler words);
      symbols after some words; animations from ASS tags: word fill (`\kf`), pop and grow (`\t` scale),
      bounce, word by word (`\alpha` reveal). `packages/clip-engine/src/styled-edit.ts` (`buildStyledAss`).
      **Deviation:** "emoji" are black-and-white symbols DejaVu can draw (★ $ ♥ ⚡ ✔ …): libass cannot
      render colour emoji fonts. No typewriter animation (word by word covers it).
- [x] Audio: denoise (`afftdn`), voice EQ (high-pass + presence lift), compression (`acompressor`) on the
      dialogue before effects and loudness normalisation; sound effects off / quieter (−6 dB) / as before.
      **Music and recorded effects (2026-11-26):** instead of a paid provider, a workspace media library
      (`MediaAsset`, Settings > Media library, `engines/editing/media-routes.ts`): music, sound effects and
      cutaway footage the workspace uploads with a licence note and a rights confirmation (audited
      `MEDIA_ASSET_ADDED`/`_REMOVED`; signed uploads; size and type limits; only keys under the workspace's own
      `media/<kind>/` folder can be registered). Styles pick a music track, its level (−30 to −6 dB, default −18)
      and ducking (`sidechaincompress` keyed on the voice); recorded effects replace the built-in whoosh, pop
      and so on (`amovie` in the graph, at most 4 s). A removed file is left out of later renders with a note
      in the clip's log.
- [x] Colour: automatic exposure (`normalize` + `eq`), vivid, warm, cool, black and white, film
      (`eq`, `colorbalance`, `hue`, `vignette`) with a strength. **Grades (2026-11-26):** `color.lut` (teal and
      orange, golden hour, bleach bypass, faded matte, cross process, noir) with `lutStrength`, applied after
      the look with `lut3d` (tetrahedral). **Deviation:** the `.cube` files are generated from formulas in
      `packages/clip-engine/src/luts.ts` at render time (strength baked in), so there are no files to license
      or store; uploading custom `.cube` files is not offered. Style editor has a grade picker and strength;
      the planner understands "teal and orange", "vintage", "noir" and so on. Built-in styles are unchanged.
      Tested in `editing-styles.test.ts`, including a real FFmpeg render where noir turns the test picture grey.
- [x] Zoom punch-ins (`zoompan`) on emphatic sentences, at least 4 s apart, capped at 0–4 per clip; on the
      final-caption path they are placed from the re-timed captions in the caption pass. **Jump cuts and
      transitions (2026-11-26):** style `motion.removePauses` finds pauses with `silencedetect` (−35 dB, 0.5 s)
      and keeps the parts between pauses of 0.6 s or more (0.12 s padding, parts at least 0.8 s, at most 24
      cuts; lead-in and tail silence trimmed); `motion.transition` joins them with a straight cut or `xfade`
      (cross-fade, dip to black, flash, slide, zoom) and `acrossfade`, with a soft whoosh under visible
      transitions. Captions, typed captions, speaker close-ups (and follow points), punch-ins and effects are
      moved onto the shorter timeline (`packages/clip-engine/src/edit-plan.ts`); the clip's `durationSec` is
      the finished length and every render starts again from the cut in the source.
- [x] Layouts (`packages/clip-engine/src/layouts.ts`): new `LayoutMode` values `PIP_FACECAM` (scene fills
      the frame, facecam in a white-bordered 400 px box top right) and `TWO_SPEAKER_SPLIT` (left face on
      top, right face below, 1080x960 each, dark seam; bottom captions move onto the seam). Smoothed
      tracking: back-to-back speaker close-ups glide to the new face over 0.4 s (smoothstep) instead of
      jumping. `scripts/speaker-framing.py` now prints `{ shots, faces }`; `faces` are the two people who
      speak longest when voices are matched to faces, else the only two faces seen in at least 40% of
      samples; at least 15% of the width apart (the API still reads the old array
      answer). The split runs the framing script on manual clips too; without two faces, or without a
      facecam for picture-in-picture, the clip falls back to the wide scene. Pickers in the clip editor and
      manual clip page. Tests: `layouts.test.ts` (8, three real FFmpeg renders). Walked in the browser
      (fallback case); not yet run on a real two-person recording. **Moving faces (2026-11-26):** the framing
      script adds a smoothed `path` ([time, centre], 2 per second, one-second moving average) to a close-up
      whose face travels at least 4% of the width; it follows the face in small steps only (6% per sample),
      so it never jumps to another person. `trackingCenterExpr` blends between the points (at most 40 per
      shot) and glides into a moving shot from where the last one ended. The API drops malformed points; the
      script's output buffer went from 8 KB to 512 KB. Not yet seen on a real recording.
- [x] `EditingStyle` bundles: 10 built-ins in code (`packages/shared/src/editing-style.ts`: High energy,
      Bold creator, Clean minimal, Podcast premium, Documentary, News explainer, Comedy, Educational,
      Cinematic, Gaming), workspace styles in the new `EditingStyle` table (migration
      `20261201000000_editing_styles`), workspace default (`Workspace.defaultEditingStyleId`) and creator
      style (`CreatorAccount.editingStyleId`). A clip resolves clip copy > creator > workspace > plain and
      keeps a copy (`ClipJob.editingStyleId`, `styleJson`), so style edits never change made clips; versions
      carry the style in their spec. Clips without a style render exactly as before.
- [x] Free-text instructions to an edit plan: `engines/editing/editing-styles.ts` `planStyle()` asks the
      ranking model (same `HIGHLIGHT_LLM_*` config) for a schema-checked style patch, falling back to a
      phrase list. Used by `POST /editing-styles/plan` (preview), the style editor ("Describe the changes")
      and `POST /clips/:id/regenerate { instructions }` (closes M2's "free-text regeneration instructions").
- [x] Routes (`engines/editing/style-routes.ts`): `GET/POST /editing-styles`, `PUT/DELETE
      /editing-styles/:id`, `PUT /workspace/editing-style` (admin, audited), `POST /editing-styles/plan`
      (`clip.edit`); creator PATCH takes `editingStyleId`; clip versions take `edits.editingStyleId`.
- [x] UI: Settings > Editing styles (`app/settings/styles/page.tsx`: previews, default, copy and change,
      describe in words), creator page style picker, clip editor style picker and "Change it with words",
      clip page shows the style name.
- [x] Tests: `apps/api/src/__tests__/editing-styles.test.ts` (9 tests). All ten built-ins rendered on
      FFmpeg 5.1 (the production image) from a test source with their filters and captions.
- [x] Logo detection, stock B-roll and motion templates (2026-11-26).
      - **Logos:** `integrations/logo-vision.ts`, any vision model behind an OpenAI-compatible chat API
        (`LOGO_VISION_URL`/`_API_KEY`/`_MODEL`, also in Admin > Integrations). After each render six frames
        (540 px JPEGs) are sent with the logo names active campaigns require; the answer
        (`{"logos":[{"name","frame"}]}`) is stored on the clip (`detectedLogosJson`, `logosCheckedAt`).
        `LOGO_FORBIDDEN` with `IN_FOOTAGE` now passes or fails on it (with the times as evidence);
        `LOGO_REQUIRED` passes when the logo was seen and otherwise asks a person (a model can miss a small
        logo). Unconfigured or unreadable answers leave both as a check for a person, as before.
      - **Cutaway shots:** style `motion.broll` (0–3). Moments are sentences of at least 2 s with something
        concrete to show, not in the first 3 s or last 2 s, 6 s apart, up to 3 s each; the library's footage
        whose tags match the sentence wins, otherwise Pexels stock footage (`PEXELS_API_KEY`; free licence,
        downloads only from `*.pexels.com`, 60 MB cap). Drawn full-frame over the picture under the grade;
        the voice continues. **Deviation:** Pexels rather than a paid stock library.
      - **Templates:** style `templates` (title card over the opening seconds, a name tag sliding in, a
        closing card with the style's text) as a second ASS layer above the captions; people's text is
        stripped of ASS override characters.
      - UI: style editor sections for music, pauses and cuts, cutaway shots and graphics; Settings > Media
        library. Tests: `editing-v3.test.ts` (real renders of every option, and one through `produceClipMedia`
        that removes a pause with a cross-fade and adds library music and a title card), `media-library.test.ts`.

## M6 — Operations and scale

- [x] Notifications (migration `20261202000000_notifications`, additive: `Notification` table). The worker
      runs `services/notifications.ts` every 30 s: it looks at clips, versions and posts changed in the last
      15 minutes plus plan usage, and writes one row per person per event (unique `userId + dedupeKey`, so
      repeat passes and several workers never duplicate). Events and who gets them: clip waiting for
      approval (per version; `clip.review` roles), clip or version failed (`clip.edit` roles), post failed
      (per failed attempt count; `post.schedule` roles), plan 80% used, clips or recording hours (once per
      period; owners and admins). In the app for all of them (bell in the top bar, `GET /notifications`,
      `POST /notifications/read` with `ids` or `all`); email (Resend `ACTIVITY` template) follows the
      stored preferences, needs a verified address and `PUBLIC_APP_URL`, and is at most one per person,
      workspace and kind per hour (what waits goes out as one summary); without email set up rows are
      marked SKIPPED, never pretended. Tests: `notifications.test.ts` (4). Fixed during the walk: queueing
      a new version re-announced the old version as waiting for approval (clips with a version still
      rendering are now skipped); on phones the bell panel ran off the left edge (now full width).
      **Verified 2026-11-26 on the rebuilt Docker stack:** migration applies; bell empty state; a new
      version on the NASA clip produced "A clip is waiting for your approval" for v5 once it was ready
      (email SKIPPED: no email provider locally); opening it went to the clip and cleared the unread badge. **Security events (done 2026-11-26):** the
      "Security events" preference now delivers. The same pass turns audit entries into `SECURITY`
      notifications: password changed or reset (that person; reset now writes `PASSWORD_RESET`), account
      deletion asked for (that person, who is signed out by then, so the email matters), workspace deletion
      asked for (everyone in it), developer key created or turned off and team invites, role changes and
      removals (owners and admins). Security emails go out one by one at once, never held for the hourly
      summary; switched off, they are skipped. Shield icon in the bell. A deletion request that was
      cancelled afterwards warns nobody (a later request is its own notice). Tests added to
      `notifications.test.ts` (203 API tests pass). **Verified on the Docker stack:** creating and turning off a
      developer key in the e2e workspace gave "A developer key was created" and "... was turned off" in the
      bell within 40 s; the walk also showed a notice for a workspace deletion that had been cancelled, which
      led to the cancelled-request fix (covered by a test; the stack still runs the build before that fix). **Catch-up (2026-11-26):** each pass records where it got to (`UpkeepCursor` "notifications"); after
      downtime the next pass looks back to there (one minute of overlap, at most 24 hours), so events missed
      while no worker ran are still announced. The cursor never moves back. Test in `notifications.test.ts`.
- [x] Error monitoring (2026-11-26; **not yet seen in a real Sentry**: no account here). `services/error-monitor.ts`
      sends Sentry envelopes (Sentry, GlitchTip, self-hosted) to `ERROR_MONITOR_DSN` (environment or Admin >
      Integrations > Error monitoring); nothing is sent without it. API: unexpected 500s with method and
      route pattern. Worker: failed campaign, notification and deletion passes. Both: uncaught exceptions and
      unhandled rejections (still exit, after up to 5 s for the report). Web: `error.tsx` and
      `global-error.tsx` post to `POST /api/v1/client-errors` (no sign-in; 20 per 10 minutes per caller;
      page path only). **Deviation:** no Sentry SDK; a small envelope client keeps the dependency list and the
      scrubbing in our hands. Scrubbed: emails, IPv4/IPv6, bearer/basic credentials, anything named like a
      token, secret, password, key or signature, JWTs, provider key prefixes, URL query strings, long digit
      runs; users only as a salted hash; no bodies, headers or cookies; host name hashed. Same error at most
      once a minute, at most 30 a minute per process. Test: `error-monitor.test.ts` (5).
- [x] Admin job dashboard (`services/admin-jobs.ts`, Admin > Jobs at `/admin/operations`). **Deviation:** no
      separate `Job` table. Every piece of background work already lives on the row the worker reads
      (recording analysis on `ChannelVideo`, clip renders on `ClipJob`, new versions on `ClipVersion`,
      posts on `PublishPost`); a second table would have to be kept in step with all of them. The dashboard
      reads those rows as one list with a plain state (waiting, running, retrying, failed, held by plan,
      done, cancelled), progress (minutes finding moments, try n of 3, post time) and the error, filtered by
      `?kind=` and `?state=`, counts per state, refreshed every 15 s. `POST /admin/jobs/:kind/:id/retry|cancel`
      uses each kind's own rules as compare-and-set updates (a job the worker picked up meanwhile is left
      alone, "It changed in the meantime"): retry failed analyses, automatic clip renders (takes the monthly
      clip again), versions and posts; cancel only work that has not started (refunds the monthly clip,
      blocks the clip's waiting posts). Running work is never cancelled, because a worker process cannot be
      stopped from here. Hand-made clips are retried from their clip page. Every action is audited
      (`ADMIN_JOB_RETRIED`, `ADMIN_JOB_CANCELLED`); cancel asks for confirmation. Tests:
      `admin-jobs.test.ts` (4). **Verified 2026-11-26 on the Docker stack:** the page lists the e2e
      workspace's jobs with counts (2 running, 10 waiting, 1 held, 48 done); on the "Progress 97 Cargo
      Ship Launch" recording check, Cancel asked to confirm, then stopped it ("Stopped by support", shown
      under Failed); Retry queued it again; both actions are in the audit log. Known limit: a recording
      check has no "last changed" time, so after cancel or retry it shows its detection time. Build note:
      after a Docker Desktop restart, BuildKit's own network kept timing out (fonts, apt, PyPI) while
      containers were fine; the api and web images were built with `docker build --network host`. The
      worker image was not rebuilt (PyPI timed out); it runs none of the dashboard code.
- [x] Analytics (`engines/distribution/analytics.ts`): `GET /analytics` takes `from`/`to` (UTC days,
      inclusive; a post counts on the day it went out), `platform`, `campaignId` (clips that campaign
      checked), `creatorId`, `accountId` (`AnalyticsQuerySchema`; empty values mean no filter) and returns
      the menu options. `GET /analytics/export` gives the same filters as CSV, one row per posted clip.
      Honest numbers: totals, charts and insights use only numbers read from the platforms; test posts
      are listed as "sample numbers, not counted" and left out of totals and the CSV. A number the
      platform does not report is null and shows as a dash: YouTube shares and watch time, watch time
      everywhere but Facebook, completion rate everywhere; a post still waiting has no numbers at all. The
      chart is views and likes by day posted (was "Snap 1..12" or compliance scores per clip). Analytics
      page: filter bar, Clear, Download CSV; dashboard shows a dash until there are platform numbers.
      Tests: `analytics.test.ts` (3), the old sandbox check now expects null totals.
      **Verified 2026-11-26 on the rebuilt Docker stack:** the e2e workspace (3 test posts, no live
      accounts) shows dashes for views, likes, comments, shares and watch time, "3 test posts not
      counted", and lists the posts with their sample numbers marked; the YouTube Shorts filter narrowed
      it to one post; the CSV (through nginx) had the same filters with the sample numbers left out;
      campaign filter matched the clips each campaign checked; reversed dates are refused in plain words;
      the dashboard shows a dash with "Shown once posts have platform numbers". Not seen: real platform
      numbers (no live account locally); the CSV file download itself (checked through the endpoint).
- [x] Data deletion (`services/data-deletion.ts`, `deletion-routes.ts`, migration `20261204000000_data_deletion`,
      additive: `User.deletionScheduledAt`, `Workspace.deletionScheduledAt`, `deletionRequestedById`). 14-day
      grace period. Workspace (owners, type the name): automation stops at once (worker and discovery skip
      it), an owner can cancel, a banner shows the date. Account (type the email): signed out everywhere and
      developer keys revoked at once; workspaces nobody else uses go on the same date; refused (with the
      names) when other people use a workspace nobody else owns; signing in again (password or Google)
      cancels it and its workspaces. Purge (upkeep worker, every 10 min): cancel the paid subscription first
      (failure retries later, nothing deleted), revoke social sign-ins (`integrations/token-revoke.ts`:
      Google, TikTok, X revoke endpoints; Instagram and Facebook Page tokens cannot be revoked by the app, so
      the token is deleted and the person is told where to remove the app), delete every stored file under
      `workspaces/<id>/` (signed S3 listing and DELETE added to `storage.ts`; only whole workspace folders),
      then the rows; audit entries survive without the workspace (`WORKSPACE_DELETED`, `ACCOUNT_DELETED`).
      An account owner whose solo workspace gained a member during the grace period hands it to the
      longest-standing admin or member. Disconnecting a social account now revokes its sign-in too. Not
      deleted: shared recording analyses (`shared/recordings/...`, made from public videos and reused
      across workspaces) and clips already posted on the platforms (said on the page). UI: Settings >
      Workspace and Settings > Profile. Tests: `data-deletion.test.ts` (7). **Verified 2026-11-26 on the Docker stack (Postgres + MinIO):**
      migration applies; a throwaway workspace with 3 files in MinIO was scheduled through the API and the
      deletion pass (run with a date 15 days ahead) deleted its 3 files and its row, left a file in another
      folder alone, and wrote `WORKSPACE_DELETED`. In the browser on the e2e workspace: the confirm button
      stays off until the name is typed exactly, "Delete in 14 days" showed the banner and the date
      (December 10), "Cancel deletion" removed both and turned automation back on. **Gap found and fixed:** an
      account whose only workspace was deleted (or that was removed from its only team) had no workspace
      to sign in to, so it could not even delete itself. Signing in (password or Google) now gives such an
      account a fresh, empty free workspace (`ensureOwnWorkspace`, audited `WORKSPACE_CREATED`, with a
      message saying why); the workspace page also points owners leaving altogether to deleting their
      account instead. Checked on the stack: a throwaway account's only workspace was deleted, signing in
      again returned a new "Strand's Studio" and a working session. 201 API tests pass (8 in
      `data-deletion.test.ts`). Not seen: real platform revocation (no live accounts locally).
- [x] Shared rate limiter (`services/rate-limit.ts`, migration `20261203000000_rate_limits`, additive:
      `RateLimitBucket`). Sliding-window counter in the database: one atomic upsert-and-increment per
      request, the previous window's count fades out, refused requests are taken back off. Keys are
      sha256-hashed (no emails or IPs stored); rows older than a day are swept. If the database is down
      the limiter falls back to the old in-memory one, so sign-in keeps working. All auth limits now use
      it (sign-up, login per IP / per email+IP / per email, verify, forgot, reset, change password, email
      sends, Google sign-in). Costly routes get a per-session (or per-key, else per-address) budget through
      one hook (`COSTLY_ROUTE_LIMITS`): channel scan 10 and metrics sync 20 per 10 min, exports (analytics
      CSV, campaign report) 30 per 10 min, style planning 30 per 10 min, new versions and regenerate 60 per
      hour together, bulk approve 30 per 10 min; 429 with `Retry-After` and a plain message. Tests:
      `rate-limit.test.ts` (4: two processes share one budget, the fade-out and its retry time, hashed
      keys, database fallback, a costly route across two server instances). **Verified 2026-11-26 on the rebuilt Docker
      stack (Postgres):** migration applies; 35 parallel analytics exports with one session gave exactly
      30 allowed and 5 refused ("Try again in 27 seconds", `Retry-After: 27`); the bucket row held 30
      (refused requests not counted) under a hashed key.
- [x] Worker queue split (`WORKER_QUEUES` in `services/worker-pool.ts`): comma list of `publish`, `render`,
      `analysis`, `metrics`, `upkeep` (empty = all, unchanged behaviour). A worker only looks for and takes
      tasks in its queues; `upkeep` gates the single-copy timers (discovery and its follow-ups, campaign
      engine, notifications, event pruning); a worker without upkeep still reports it is alive. Unknown
      names stop the worker with the valid list. Distributed rendering: `worker-render` in
      `docker-compose.prod.yml` (profile `render-workers`, `extends: worker`, `WORKER_QUEUES=render`,
      `RENDER_WORKER_CONCURRENCY`/`_MEM_LIMIT`/`_CPUS`), scaled with `--scale worker-render=N` or run on
      another host with the same database and storage; renders already claim their rows atomically and
      plan job limits count across processes. Documented in `PRODUCTION_DEPLOYMENT_GUIDE.md` and
      `.env.example`. Test: `worker-pool.test.ts` (queue parsing; analysis-only, render-only and
      upkeep-only workers). **Verified 2026-11-26 on the Docker stack:** main worker with
      `publish,analysis,metrics,upkeep` plus one `worker-render`: the render worker rendered a waiting
      clip (127 s) and the main worker rendered nothing; the stack was then put back to one worker with
      all queues. The e2e override gives `worker-render` the same local settings as `worker`.

## M8 — Fast pipeline (owner priority, 2026-11-26)

Goal, set by the product owner: clipping must feel instant and the pipeline must be engineered for it.
Targets to hold on the production VPS (8 vCPU, no GPU) and measure on every release:
- **First clip ready within 5 minutes after a 1-hour broadcast ends**, all clips within 15 minutes.
- Recording scan at least **20x real time** on caption-less platforms (Twitch, Kick), at least 100x with
  platform captions.
- A clip render (30 s clip) under 45 s; a new version under 30 s.

Measured today (local Docker, Lacy on Twitch): before the fixes a 26-minute recording took over an hour to
scan; with the single-pass scan the 21-minute one finished and started rendering within about 15 minutes of
the restart. Render steps logged as `RENDER_STEPS`: download 61 s, framing 10-29 s, transcribe 27 s, render
37 s for a 33 s clip.

Work, in order of expected gain:

- [x] **Measure first** (2026-11-26). The analyzer logs `ANALYSIS_STEPS` (meta, captions, audio, signals,
      transcribe, diarize, rank, refine, write; number of windows and the slowest one; real-time factor) and
      keeps `stepsMs`/`windowMs` in the analysis cost (`stepTimer` in `recording-analysis.ts`). Migration
      `20261207000000_pipeline_timings` (additive) adds `ChannelVideo.analysisFinishedAt`, `analysisMs`,
      `realtimeFactor`, `firstClipReadyAt` (set by the first completed automatic render) and
      `allClipsReadyAt` (set when none of the recording's clips is still being made). Admin > Jobs shows
      "Scanned 12.4x faster than real time in 4.8 min · first clip 9 min after it was found · all clips
      after 15 min" on recording checks (`jobSpeed`). Benchmark: `node dist/bench-pipeline.js <url> ...`
      (`src/bench-pipeline.ts`) in the worker container analyses recordings with the worker's analyzer,
      platform captions ignored unless `--captions`, and writes `bench/<time>.json`; it measures analysis
      only (renders already log `RENDER_STEPS`). The three fixed public-domain recordings still have to be
      chosen and a first baseline recorded. Test: `pipeline-timings.test.ts` (3).
- [x] **Transcribe windows in parallel** (2026-11-26). The audio is decoded once to 16 kHz WAV; signals,
      windows and speaker labels cut exact spans from it, each in its own folder, several at once
      (`runPool`, `services/run-pool.ts`). A scan uses every core the container may use (`usableCores` reads
      the cgroup quota, since `availableParallelism()` reports host cores; `WHISPER_SCAN_THREADS` caps it)
      in whisper processes of `WHISPER_THREADS_PER_PROCESS` (default 2) threads (`whisperProcessPlan`).
      Progress is now `{done: [...]}` so windows can finish out of order; the old `nextWindow` format is still
      read (`savedWindows`), and progress writes are chained so an older one never lands last. The scan
      decodes greedily (`-bs 1 -bo 1`); clip captions keep whisper's default beams. Ranking parts go to the
      model 3 at a time. **Measured** on the local stack (8 cores, Lacy's 20.8-minute Twitch recording,
      platform captions not used, no ranking model): before 134 s, **9.3x real time** (transcription 107 s);
      after 75 s, **16.7x** (transcription 53 s). Words in the transcript 2,851 before, 2,869 after; 5 of the 9
      rule-picked moments are the same. On one 120 s window: 5 beams and 4 threads 9.9 s, 1 beam 6.5 s, 8
      threads 1 beam 5.0 s, four 2-thread processes 4.5 s per window.
- [x] **Transcribe less** (2026-11-26, partly). Signals run first; `planTranscriptionWindows` scores each
      window (share not silent, loud moments, most-replayed points), skips near-silent windows with no signal
      and transcribes the most promising first (1 of 11 windows skipped on the Lacy recording).
      `ANALYSIS_TRANSCRIBE_SHARE` below 1 transcribes only the best part plus neighbours and the rest only when
      the rule-based picker finds too few moments; it stays at 1 until a benchmark shows clip choice holds up
      on talk, gameplay and podcast recordings. No chat signal yet (none is collected).
- [x] **Language once; models measured** (2026-11-26). The language is detected once per recording
      (`whisper-cli -dl` on 30 s of the window with the most speech, kept when p >= 0.5, stored as
      `detectedLanguage`) and passed to every window. `WHISPER_SCAN_MODEL` / `WHISPER_SCAN_MODEL_EN` allow
      another model for the scan only, but the q5_1 quantized base models were **slower** than `base.bin` on
      this AVX2 CPU (12.3 s and 11.7 s against 9.9 s per window), so the image ships none. Still to try:
      `small`/distil models for accuracy, not speed.
- [ ] **Hosted transcription as the default for caption-less sources when configured**
      (`TRANSCRIPTION_API_URL` / `TRANSCRIPTION_API_KEY` already exist, 600 s windows): parallel requests,
      local whisper as fallback. Cost per hour to be decided by the owner.
- [ ] **Clips while the stream is live.** Scan the live HLS stream in 10-minute chunks as it is broadcast so
      most analysis is done when it ends; render the best moments right away. Needs the live recorder to
      keep segments (Twitch and Kick allow it; check YouTube).
- [x] **Render faster** (2026-11-26, mostly). Sections are fetched by stream copy without
      `--force-keyframes-at-cuts` (that option re-encoded the whole section: 34 s section 28.6 s to 5.0 s on
      Twitch, 95 s to 22.5 s on YouTube; picture and sound checked against the re-encoded section, within one
      frame on Twitch and exact on YouTube). Sections, speaker framing and clip captions are cached by recording
      and cut under `shared/sections/<recording hash>/` (`fetchSection`, `cachedResult` in `render-clip.ts`), so
      versions, retries and later clips cut from the same part reuse them; a cache failure only means the work
      is done again. Clip captions keep whisper's default beams but split their speech pieces over parallel
      whisper processes, and the voice-detector pass stops after 1 ms of decoding (`-d 1`: 0.2 s instead of
      2.2 s). `bench-pipeline.js --render <clip ids>` renders existing clips without changing them. **Measured**
      on three Lacy clips (local stack, 8 cores): before 76.1 s / 64.3 s / 66.9 s (30.5 s, 25.6 s, 22.9 s
      clips); first render now 48.9 s / 36.4 s / 45.6 s; a new version with the same cut 15.7 s / 13.1 s / 16.6 s
      (download, framing and captions from the cache; the encode itself is 12-16 s). Not done: hardware encoding
      (no GPU here to test it), parallel renders of one recording beyond the worker's slots, and clearing old
      cached sections (they are kept, like shared analyses; size grows with clips made).
- [ ] **Scale out.** Sizing done (2026-11-26): `WORKER_CPUS` defaults to 8 and `WORKER_MEM_LIMIT` to 6g in
      `docker-compose.prod.yml`, documented in `PRODUCTION_DEPLOYMENT_GUIDE.md` and `.env.example`. Queue-depth
      scaling (2026-12-01): `/api/v1/admin/queue` returns `scaling.replicas`, the replicas that clear the waiting
      work within `QUEUE_TARGET_DRAIN_SEC`, for an autoscaler (guide: "Scaling on queue depth").
- [ ] **Better titles.** Titles are the first spoken sentence today; ask the ranking model for a short hook
      title per moment (it already returns a reason) and fall back to the strongest sentence, not the first.
- [ ] **Smarter picks, cheaper.** Send the model a condensed transcript (sentences around signal peaks)
      instead of whole windows; cache rankings per recording (already shared across workspaces); remove
      near-duplicate moments before rendering so no time is spent on clips nobody approves.

Done so far toward M8 (2026-11-26): single-pass voice-detected whisper for the scan, time limits that scale
with audio and speech intervals, CPU-aware whisper threads, clearer failure logs, ordered and clipped word
times from the single pass (it produced overlapping words that failed validation, "Invalid timed speech
cue").

## M9 — Full clip editor (planned)

Plan: [EDITOR_PLAN.md](EDITOR_PLAN.md). A full-screen editor for one clip: transcript you edit as text, live
preview (captions drawn by libass in the browser, so they match the export), a tool rail (captions,
crop/reframe, elements, text, layers, colour, audio) and a timeline. Export makes a new version through the
existing renderer; clipping stays automatic and the editor is optional polish. Steps M9.1 (shell, data,
proxy) to M9.6 (export and more formats), in the order 1, 3, 2, 4, 5, 6.

- [x] M9.1 Editor shell, data and proxy (2026-11-27). `/clips/[id]/edit` (linked "Open in the editor (preview)" on
      the clip page): transcript of clickable timed words with the spoken word highlighted, a 9:16 preview of the
      recording's proxy following the same speaker shots as the render (wide shot letterboxed), play/pause, sound,
      and a timeline with filmstrip, waveform, word track and playhead (click or arrow keys to seek, space to play).
      API (`engines/editing/editor-routes.ts`, `editor-assets.ts`): `GET /clips/:id/editor` returns the draft or the
      current settings, cached word timings and speaker shots for the cut, and editor media made once per cached
      section (540 px proxy with a keyframe every half second, filmstrip sprite, 50 ms waveform peaks) under
      `shared/sections/<hash>/editor/`; without a cached section the page plays the current version and says so.
      `PUT`/`DELETE /clips/:id/draft` (new `ClipDraft`, migration `20261210000000_clip_drafts`, additive; 200 KB cap;
      `clip.edit`; reset audited `CLIP_EDITS_RESET`). Tests: `clip-editor.test.ts` (4); 270 API tests pass.
      Seen in the browser on a Lacy clip: the first open made the editor media in about 15-20 s; the proxy played,
      framed on the speaker; 61 timed words; filmstrip, waveform and word track drawn. No editing tools yet, and the
      page says so (exports still go through "Make new version").
- [x] M9.3 Live preview, captions (2026-11-27). The preview draws the clip's captions with libass compiled to
      WebAssembly (JASSUB 2.5.37, pinned; `components/editor/CaptionLayer.tsx`), from the same ASS file the export
      burns in, synced to clip time. `GET /clips/:id/editor/captions` (`engines/editing/editor-captions.ts`) builds it
      with the render's own functions: `produceClipMedia`'s caption decisions moved into `captionFrame`,
      `placeClipCaptions` and `clipCaptionAss` in `render-clip.ts`, used by both. It returns `exact: false` and plain
      notes when the export decides something only while rendering (facecam found, framing or word timings not yet
      cached), and notes that emoji stickers and pause removal are export-only. The worker and wasm are served from
      the app's origin (`/caption-renderer`, copied at build by `scripts/copy-caption-renderer.mjs`); the fonts are
      the worker's own Debian files (`/caption-fonts`, copied by a `Dockerfile.web` stage). CSP gains
      `'wasm-unsafe-eval'` and `worker-src 'self'` (next.config.ts and nginx). Fallback without WebAssembly or
      workers: a plain caption line labelled "Approximate preview". Tests: `editor-captions.test.ts` (4, against
      the render's earlier inline decisions) and one route test; all API tests pass.
      **Seen on the Lacy test clip (local stack):** the endpoint's ASS is identical to the one stored with the
      exported version; at 4.0 s (close-up) and 12.0 s (wide shot) the preview shows the same text, line breaks,
      font and position as the export frame; no console or CSP errors. **Not checked:** a pixel diff (the preview
      draws at display size, so it was compared by eye); JASSUB's libass is newer than Debian's 0.17.1, so tiny
      glyph differences are possible. Not in this step: stickers, overlays and the progress bar as DOM layers,
      skipping cuts, colour looks, and the blurred fill behind the wide shot (the preview shows black).
- [x] M9.3 Exact frame when paused (2026-11-27). `GET /clips/:id/editor/frame?t=` (clip seconds on the uncut clip):
      200 with the JPEG when made, 202 while the worker makes it, 422 when the export cuts that moment out. Frames
      are queued in `EditorFrame` (migration `20261211000000_editor_frames`, additive; one row per clip version, last
      change and frame at 30 fps) and made by a loop in each render worker beside the job pool, newest first, one at
      a time; frames nobody waited for in 60 s are dropped. The worker makes them because only its image has the
      emoji, effects and models. `produceClipMedia` gained a still mode (`overrides.still`, plus `overrides.section`
      to reuse a section the worker already downloaded; two kept per process) and `renderVerticalShortWithSfx` a
      `still` option: the same filter graph, decoding only the parts around the frame (`stillSegments`: earlier
      parts left out, a 1 s run-up, the join moved back to its place on the finished timeline), output as a JPEG.
      The editor (`components/editor/ExactFrame.tsx`) asks 350 ms after the playhead rests, shows "Making the exact
      frame…", then the frame labelled "Exact frame, as exported" until playback or the time changes.
      Tests: `editor-frames.test.ts` (frame numbers and keys, `stillSegments`, and a frame diff: stills at 4 times,
      with straight cuts and with crossfades, against the exported video's frames, PSNR over 32 dB and far above a
      frame half a second off) and a queue test in `clip-editor.test.ts`.
      **Seen on the Lacy test clip (local stack):** frames at 0.6, 2.0, 4.0, 12.0, 12.1, 20.0 and 21.5 s match the
      exported video at 42.3 to 44.8 dB PSNR (a wrong moment scores about 15.6 dB), so only compression differs; each
      took about 2.4 s to make (before decoding only around the frame, 11.5 s at 12 s), 60 ms when made before. In
      the browser, pausing at 16 s showed the exact frame, with the export's blurred fill, after about 3 s; it hides
      during playback; no console or CSP errors.
      **Fixed the same day:** a style's zoom punch-ins (`zoompan`) number frames from zero, so a still made part-way
      into the clip came out about 0.5 s late; the frames are now put back on the finished timeline after the style's
      filters, and the frame diff test has a punch-in, a speaker close-up and a colour change (it fails without the
      fix). The still is also converted through RGB, because FFmpeg 9 mixed up the colour range when the JPEG
      encoder converted it by itself.
- [x] M9.3 Emoji stickers in the live preview (2026-11-27). The emoji images are built once in their own
      `Dockerfile.api` stage (`clip-emoji`) and copied into both the worker and the API, so the API knows stickers are
      drawn (the captions then leave emoji out, as renders do). `GET /clips/:id/editor/captions` also returns the
      stickers, placed by the render's own `placeStickers` (shared with `produceClipMedia`), and
      `GET /editor/stickers/:code.png` serves the images; the preview draws them over the captions at 1080x1920
      positions with the export's 40 px slide-up over 0.15 s. Test: one route test in `clip-editor.test.ts`.
      **Seen on the Lacy test clip with the Comedy style (version 2, local stack):** the editor's ASS is identical to
      the exported version's; the 🤯 sticker for "crazy" at 0.94 s shows at the same place and size as in the
      export frame at 1.5 s (left 42.1 %, top 65.1 %, width 15.7 % of the frame); exact frames at seven times match
      the export at 44.5 to 45.9 dB PSNR in 2.5 to 3.3 s; no console errors. The live preview does not show the
      punch-in zooms (part of the remaining M9.3 work); the paused frame does.
- [x] M9.3 Template graphics, progress bar and punch-in zooms in the live preview (2026-11-28).
      `GET /clips/:id/editor/captions` also returns the style's template graphics as their own ASS file
      (`buildTemplateAss`, the same inputs as the render), the progress bar and the punch-ins with their zoom
      (`choosePunchIns` on the same sentences). The preview draws the template file with a second libass track above
      the captions, then the stickers, then the bar (sliding in from the left at 95 % opacity, 12 px of 1920), in the
      export's order, and scales the picture from its centre during a punch-in (the render's `zoompan` is a centred
      zoom under the captions). The captions layer became one hook per libass track (`useLibassTrack`).
      Test: the route test in `clip-editor.test.ts` checks all three against the render's functions.
      **Seen on the Lacy test clip (version 4: Comedy plus hook title, lower third, end card and a bottom bar, local
      stack):** at 2.5 s the preview shows the same hook card, "lacy" lower third, captions, 118 % zoomed close-up
      (eyes at about 60 % of the frame height in both) and a bar about 11 % across, as the export frame; at 22 s the
      end card matches; no console errors. Version 3 first failed to store its MP4 because MinIO had stopped after a
      Docker restart; started again, version 4 rendered.
- [x] M9.3 Cut skipping and colour in the live preview (2026-11-28).
      **Cuts:** renders now cache their pause plan beside the section (`pauses/v1-<start>-<end>-t<transition ms>.json`,
      `pauseCacheKey`); `GET /clips/:id/editor/captions` returns the kept parts and the transition, and then builds
      the captions, stickers, punch-ins, template graphics and bar on the finished timeline exactly as the render does
      (`remapCues`, `remapShots`, `editedDuration`). The preview converts clip time to finished time for those layers,
      jumps over removed pauses while playing and shades them on the timeline. The transitions at the joins are not
      drawn while playing (paused frames show them). Clips rendered before the plan was cached play their pauses
      until their next export, and say so.
      **Colour:** `GET /clips/:id/editor/colour.png` runs the style's own per-pixel colour filters (profile and LUT
      grade, through BT.709 video levels at full chroma) over an identity table with FFmpeg and returns it as a
      64-level lookup table; the preview draws the playing proxy through it with WebGL (`GradedVideo.tsx`) and adds
      FFmpeg's natural vignette (cos^4) as a gradient. The Natural profile's automatic exposure adapts to each frame
      and is left out. Labelled "Colour is close while playing; paused frames are exact". The proxy now loads with
      CORS so WebGL may read it; if storage refuses, it plays as before without colour.
      Tests: `editor-colour.test.ts` (filter split, table layout, a black-and-white grade stays grey, a near-neutral
      filter stays near identity) and the pause cache key.
      **Seen on the Lacy test clip (version 6: pauses removed with fades, Film colour with a teal-orange grade, local
      stack):** the API's kept parts match the export (19.8 s of 22.9 s); the editor's captions file is identical to
      the exported version's; playing from 16.6 s jumped from 17.07 s to 18.76 s over the removed pause; at 2.5 s the
      preview's colour, zoom, captions and graphics read the same as the export frame (compared by eye, not measured);
      at export time 18.04 s the end card and bar match; no console errors.
- [x] M9.2 Transcript editing (2026-11-28). In the editor's transcript: click a word to play from it, shift-click to
      select a run, Delete (or "Cut") to cut it, "Restore" to bring it back; cut words stay struck through. "Fix word"
      (Enter or double-click) corrects a word's text and "Hide from captions" leaves words out of the captions, both
      without touching the audio. Undo and redo (buttons, Ctrl+Z / Ctrl+Shift+Z). Edits autosave as the draft
      (`ClipDraft`); "Discard edits" goes back to the current version; "Export clip" makes a new version and opens it
      when it is ready (about half a minute).
      Cuts land in silence: from halfway into the pause before the first word to halfway into the pause after the
      last, at most 0.4 s from the words (`lib/transcript-edits.ts`). They are stored in clip seconds.
      **Server:** versions take `cuts` (and captions with per-word timings, `ClipCaptionCueSchema.words`); the render
      removes them on top of any pause removal (`subtractRanges`), and a cut at either end now counts as a cut.
      Cuts and typed captions carry over to later versions while the recording's cut stays the same.
      `POST /clips/:id/editor/preview` builds the preview's layers for unsaved edits, and `POST /clips/:id/editor/frame`
      makes exact frames with them (`EditorFrame.draftJson`, migration `20261212000000_editor_frame_drafts`, additive).
      **Fixed on the way (exports):** `remapCues` moved captions onto the finished timeline but left their word timings
      on the original one, so word-by-word captions after a removed pause were out of sync; and with a transition, a
      caption wholly inside a removed range was squeezed into the 0.3 s blend instead of dropped. Both affected styles
      that remove pauses before this step.
      Tests: `transcript-edits.test.ts` (web, 5), cut and word remapping tests in `editor-captions.test.ts`, and a
      route test for previews and exports with cuts in `clip-editor.test.ts`.
      **Seen on the Lacy test clip (local stack):** cutting "He's the first coach in NFL history." struck it through,
      shaded it on the timeline, saved the draft, and playback jumped from 8.6 s to 10.8 s; "Export clip" made version 7
      in about 32 s and reopened the editor on it. After the crossfade fix (version 8), the exported captions file is
      identical to the preview's, the sentence is gone from it, and the export is 17.345 s, the length the preview
      showed; exact paused frames match the export (44.0 dB at 5 s; after the cut within one frame, 44.7 dB).
      **Not done:** the "Full source" tab (extending the clip with earlier or later lines); done the same day, below.
- [x] M9.2 "Full source" tab (2026-11-28). Beside the transcript, a tab lists the recording's lines up to a minute
      either side of the clip (`GET /clips/:id/editor/source`, from the transcript the recording was analysed with),
      with the clip's own lines marked. "Start here" and "End here" set a new length (refused outside 3–180 s, with the
      reason). Cuts move with the new start; caption fixes start again after the new length is exported, as its
      words are only timed then, and the panel says so. Lines outside the editor's video are marked "after export".
      The draft, previews and exact frames take the new length (`EditorDraft.trim`): the preview uses the recording's
      lines as captions until export (labelled), and the worker fetches the part of the recording a frame needs.
      Versions of a clip cut from a platform recording may now start before the part it was made from; the render
      fetches the wider section, and the clip remembers its new starting point (`sourceOffsetSec`). Uploaded clips
      keep the old limit. Exact frames now wait up to two minutes (fetching a new part of the recording takes time)
      and say when a frame is still on its way instead of "could not be made".
      Tests: line shifting and recording lines as captions (web), a route test for the source list and previews with
      a new length.
      **Seen on the Lacy test clip (local stack):** the tab listed 93 lines (16:32–18:55); "Start here" on "Now he's
      getting all the heat." made the draft 28.7 s, with the earlier cut moved along; the exact frame in the added part
      took over 45 s the first time (fetching that part of the recording), which the editor first reported as a failure
      (fixed above); "Export clip" made version 9 starting at 17:26.6: the wider section was fetched and cached, the
      editor's video was rebuilt to cover it, captions got word timings, the cut carried over and the draft was
      cleared; exact frames in the added part match the export at 44.3 and 45.6 dB.
- [x] M9.4 Tool rail, part 1: the look (2026-11-28). The editor's right column is a tool rail (`ToolRail.tsx`) with
      Captions (built-in and saved styles, plain captions, show or hide, font, size, bold, capitals, words per line,
      lines, position, text, highlight and outline colours, outline, shadow, box and its opacity, animation, key-word
      highlights, emoji), Elements (title card, creator name, closing card, progress bar, zoom punch-ins, pause removal
      and the transition between parts), Colour (look, strength, grade, grade strength) and Audio (sound effects,
      noise removal, clearer voice, evening out speech; heard in the export, labelled). "Save this look as a style"
      adds it to the workspace's styles. Every change is part of the draft, undoable, with a slider drag counted as
      one change.
      **Server:** drafts, previews and exact frames take the look being tried (`EditorDraft.style`); the colour table
      is `POST /clips/:id/editor/colour.png` with the colour being tried; versions take a tuned look (`edits.style`),
      copied into the version under the style it started from; the editor gets the clip's current look.
      Tests: a route test for previewing a look, plain captions, a refused colour and exporting a tuned look.
      **Seen on the Lacy test clip (local stack):** choosing News explainer moved the captions to the top in Noto Sans
      with word-by-word highlights and dropped pause removal, live; dragging the size to 79 showed in the preview and in
      the exact paused frame; one undo took the whole drag back and redo restored it; "Export clip" made version 10, and
      its captions file is identical to the preview's (Noto Sans 79, top, on a box), kept as News explainer.
- [x] M9.4 Tool rail, part 2 (2026-11-28). New tabs in the rail (`EditorPanels.tsx`):
      **Crop:** the layout, and framing that follows the speakers or is set by hand: points at the playhead or by
      dragging the picture left and right in the preview; the window glides between points. The renderer takes the
      points as one close-up over the clip (`manualShot`, the same straight-line path as speaker close-ups) instead of
      running speaker framing. Other layouts show in paused frames; the live preview keeps the speaker framing (said).
      **Text:** free text boxes (words, three looks, size, start and end) added at the playhead and dragged into place
      in the preview; the list is also the layers list (show or hide, move up or down, delete). They are drawn by
      libass with the template graphics (`buildTemplateAss` gained `texts`; `textsOnTimeline` moves them onto the
      finished timeline), so preview and export use the same file.
      **Audio:** music from the workspace's library, its level and ducking.
      Framing points and text boxes are in clip seconds, move with a new start, and carry over to later versions of the
      same cut. Drafts, previews, exact frames and versions take `reframe`, `texts` and `layout`.
      Tests: `manualShot` and `textsOnTimeline` (with a cut), and a route test for previews and exports with text,
      framing and a layout.
      **Seen on the Lacy test clip (local stack):** adding "Big news" at 3.0 s and dragging it down set it to y 1049 and
      the live preview drew it there; "Set by hand" and dragging the picture made a point at 4.0 s (centre 0.441) and
      the preview followed it; "Export clip" made version 11 with the text box and the framing, and exact paused frames
      match the export at 45.0 and 43.8 dB. **Fixed on the way:** dragging in the preview selected the picture like
      text (the paused frame turned lime); the preview no longer selects.
- [ ] M9.4 remaining: stickers and sound effects placed by hand (their times would need converting back from the
      finished timeline) and zoom on framing points
- [x] M9.5 Timeline (2026-11-28). The editor's footer is a timeline (`Timeline.tsx`, maths in `lib/timeline.ts`):
      filmstrip divided into parts (cut parts struck out), caption words, overlays (text boxes as bars, emoji stickers
      and zoom punch-ins as markers, converted back from the export's timeline with `clipTimeOf`) and sound (waveform
      and a music bar), with the playhead and 1× to 16× zoom. Click to play from a moment; S (or "Split") splits at the
      playhead, snapped into the nearest pause between words; click a part and press Delete to cut it, again to
      restore; drag the handles at both ends to trim (within the recording the editor reaches and 3–180 s); drag text
      bars to move them in time, or their edges to resize. Space plays or pauses, J steps back 2 s, K pauses, L plays;
      Ctrl+Z and Ctrl+Shift+Z undo and redo; a drag counts as one change. Splits are kept in the draft; every other
      timeline edit is a cut, a new length or a text box time, so it exports through the existing edit document.
      Tests: `timeline.test.ts` (parts, snapping, export time back to clip time).
      **Seen on the Lacy test clip (local stack):** S at 23.0 s split the filmstrip; selecting 16.6–23.0 s and Delete cut
      it (merged with the cut next to it, 14.41–23.0 s, and the transcript struck the same words); dragging the end
      handle shortened the clip to 26.6 s; dragging the "Big news" bar moved it to 4.37–7.37 s; the draft held all of it
      and "Export clip" made version 12 with that end, cut and text timing: the export is 17.98 s (26.56 s less the 8.59 s
      cut) and an exact paused frame matches it at 45.3 dB. One split landed at 0.15 s because S was pressed before a
      seek had settled (a test artefact, harmless: splits change nothing on their own).
- [x] M9.6 Export, part 1 (2026-11-28). "Export clip" has saved the draft as a new version with progress since M9.2;
      reframe points, text overlays and word edits render on the server since M9.2 and M9.4. Now a finished export
      opens beside the version it replaced (`CompareVersions.tsx`): two players side by side, played together from the
      same moment ("Play both"; the left one is muted), each side able to show any finished version, with what each
      version changed in words ("new length, parts cut, text boxes"). "Compare versions" in the editor's header opens it
      any time. **Seen on the Lacy test clip:** versions 11 and 12 side by side, playing together (2.46 s and 2.43 s after
      2.5 s) and labelled in words; the first build showed the internal field names, fixed.
- [x] M9.6 Export, part 2 (2026-11-28): 1:1, 4:5 and 16:9 output beside 9:16. `OUTPUT_FORMATS` and `frameSizeOf`
      (shared) name the shapes; every shape's shorter side is 1080, so text and graphics keep their pixel size and
      positions move to the same share of the height (`atHeight`, clip-engine `frame.ts`). The format is part of
      the version spec (`ClipEdits.format`, carried over to later versions, absent for 9:16) and reaches
      `renderVerticalShortWithSfx` as `frame` through `produceClipMedia`, the exact-frame still and the editor's
      captions route. Layouts (`layouts.ts`): facecam split, picture-in-picture, two-speaker split, speaker tracking
      and the blurred backdrop are shares of the frame; 16:9 is the recording's own framing (no crop, close-ups or
      backdrop; captions are neither lifted off a letterbox nor put on a seam). `PlayResX/Y` and margins follow the
      frame in `buildStyledAss`, `buildWordSyncedAss` and `buildTemplateAss`; `placeCaptionsOutsideScene` uses the
      band below the scene (`wideCaptionMarginV`: 420 on 9:16, 135 on 4:5, 24 on 1:1) and `placeCaptionsAtSeam`
      the seam; stickers, the progress bar, text boxes (kept inside a shorter frame) and `zoompan` too. A captions
      file kept from an earlier 9:16 render is moved onto the new frame (`refitAss`) instead of being stretched.
      Editor: Format under Crop (16:9 hides layout and framing), a preview box in the export's shape, JASSUB at
      the frame's size, drag maths per shape, and the compare view showing each version in its own shape.
      **Checked:** frame-diff tests per format (`editor-frames.test.ts`): each export probes at its own size, the
      exact still matches the video above 32 dB at two moments (one inside a zoom), captions change the picture;
      placement unit tests per format; versions made with `format` 16:9, 4:5 and 1:1 through `createClipVersion` and
      `renderClipVersion` upload MP4s of 1920x1080, 1080x1350 and 1080x1080, a later title-only edit keeps the
      shape, and going back to 9:16 leaves no format in the spec (`editing-v3.test.ts`). Stills of all four
      shapes looked right by eye (captions in the band, hook title, lower third, text box, progress bar). In the app, the Crop tab switches the preview box to 0.8, 1.0,
      1.78 and 0.5625 and the captions route returns each frame with the stored 9:16 captions refitted.
      **Not yet seen:** an export started from the browser in each shape (the local stub storage cannot list, so
      the editor had no proxy video or live caption layers there).
      **Clip grid and players (same day):** the clip keeps its current version's shape (`ClipJob.outputFormat`,
      migration `20261213000000_clip_output_format`, default 9:16), set when a version becomes current. The
      recording's clip grid and list size each tile by it (`lib/formats.ts`; tiles of every shape share the row's
      top edge), the library cards show the clip's own thumbnail whole in its shape on black, the clip page's
      player and the version player fit the whole frame without bars, and the calendar's thumbnail follows it.
      The campaign check's video size comes from the format instead of a fixed 1080x1920. **Checked:** the
      version test above also checks the clip's format after each step; in the app, a recording's grid drew a
      16:9 and a 1:1 tile among 9:16 ones, and a 16:9 clip's player measured 647x364. Library cards with a clip
      thumbnail were not seen (the local stub storage serves none).

## M10 — Review surface (from the OpusClip UI audit, 2026-11-28)

The audit's four suggestions, checked against the app and built:

- [x] **First clips reviewable while the rest render.** Clips already entered the queue one by one; nothing
      said more were coming. `getPipelineStatus` counts each recording's clips that are rendered and not
      rejected (`clipsReady`); `PipelineList` says "n clips ready · making m more" and, on the Approval Queue
      (`reviewLinks`), a "Review n" link opens the queue filtered to that recording (`/approvals?recording=`).
- [x] **A card a reviewer can judge from.** `components/clips/ReviewCard.tsx`: the clip plays in place in its
      shape (the signed link is fetched only on play), with its time range in the recording, length, shape,
      why it was picked and its highlight score (the number on the old card was the creator-rules score; it is
      now labelled "Creator rules"), the campaign verdict and any quality warning. "Transcript, scores and
      timeline" opens the Hook/Flow/Value/Trend grades with their reasons, the transcript and when it was
      ready, approved and first posted. Score helpers moved to `lib/clip-scores.ts` (shared with
      `RecordingClipGrid`).
- [x] **Review, file and posting as separate states.** `engines/distribution/destinations.ts`
      (`GET /api/v1/clips/destinations?ids=`) runs the publishing step's own checks per routed account before
      approval: rules score against the account's minimum, account signed in, campaign platforms, platform
      length limits; posts already scheduled, made or failed show as such, and a 16:9 clip on a short-form
      platform gets a warning. Cards show "Plays", "File ready" and "Can post to N of M accounts" with each
      blocked account's reason, or a link to posting rules when none is on. Milestones need no migration
      (`completedAt`, `approvedAt`, `publishedAt`, `firstClipReadyAt` already exist): `GET /api/v1/pipeline/speed`
      gives 30-day medians of found to first clip, ready to approved and approved to first post, shown under
      the queue.
- [x] **Scope and plan usage before clipping by hand.** `engines/editing/clip-estimate.ts`
      (`GET /api/v1/monitor/videos/:id/clip-estimate`) applies the worker's own limits (clips left, longest
      recording, analysis hours left, already-charged recordings) to the recording's length; Livestreams and
      the video page open `ClipRecordingConfirm` with the title, length, hours it uses and clips left, and a
      link to the creator's settings for clip length, style and posting. **Not built:** a processing range. The
      analysis is of the whole recording and is shared between workspaces, so a partial range would change
      charging and sharing; the panel says the whole recording is checked.
- **Checked:** `review-surface.test.ts` (destination rules, medians, estimate verdicts); typecheck, 315 tests
  and the web production build. In the app (local stack, scratch data restored afterwards): a recording showed
  "1 clip ready · making 1 more" with "Review 1", which filtered the queue to its clip; cards showed a scored
  clip's "Why" line and 84, a 16:9 clip in its shape, "Can post to 1 of 1 account" and "No account to post to"
  with the posting-rules link (its only rule was off); the details opened; at 375 px the card fits with no
  sideways scroll. The clip panel showed "Uses about 1.5 of the 188.2 analysis hours left this month" for a
  90-minute recording and the unknown-length wording for another; Cancel closed it. **Not seen:** playing a
  clip in a card (the local stub storage serves no video), the speed line (no approvals in the last 30 days).

## M11 — End-to-end UX audit (2026-11-28)

Three read-only passes (copy, visuals, user flow) over the web app and the API's user-facing strings, then
fixes. The flow pass counted about 8 page loads, ~17 actions and 2 trips outside the app from sign-up to a
posted clip on the best path, and ~11 loads with 3 dead ends after a Skip.

- [x] **Onboarding is two screens.** `app/onboarding/page.tsx`: (1) paste a channel link (platform and name come
      from `parseChannelLink`; a link pasted on the home page before sign-up is prefilled, which it was not
      before; "already added" counts as done), (2) where clips post plus one choice "I approve each clip /
      Autopilot after 2 hours / Autopilot at once". Gone: the repeated workspace name, platform picker,
      display name, topics and language fields, the YouTube-only scan switch and its error toast after
      finishing. Autopilot uses the same endpoint as the Approval queue button; before, the switch only set
      `autoPublishEnabled`, so nothing posted on its own although the user was told it would. After a
      platform sign-in started from onboarding, the user lands back on Home.
- [x] **Posting rules made automatically when unambiguous** (`engines/distribution/default-routes.ts`): an
      account connected while the workspace has one creator posts that creator's clips; the first creator
      added posts to every connected account. Several creators and accounts are left to the person (the
      checklist shows "Choose which creator posts where" only then). Defaults match the Posting rules page
      (minimum 75, no hashtags); the onboarding-only client rule (70, `#clips #shorts`) is gone.
- [x] **Auto-post follows Autopilot.** A newly connected account posts on its own when Autopilot is on; signing
      in to an existing account again keeps its setting (it was reset to off on every reconnect).
- [x] **Setup checklist: 3 steps** (paste a channel, which focuses the box above it; connect an account;
      approve the first clip). Home keeps one paste box; the duplicated "Scan Channels" buttons, the "Generate
      from Replay" link and the quick links that repeated the sidebar are gone; recordings show plain states
      and "n clips" instead of raw seconds, categories and post badges.
- [x] **Dead ends:** Approval queue says "No clips yet" (with a link) for a new workspace instead of "All caught
      up"; approving says how many accounts it posts to; "Approve and post" everywhere; a failed brand check
      links to why. Publishing queue no longer offers "Publish" for clips nobody approved ("Approve first").
      Posting rules: links to add a creator or connect an account when either list is empty, delete asks
      once more, and saving says how many recent clips were added to the account.
- [x] **Claims and wording:** home page H1 says what the product does; one primary action in the hero; the
      fake stat strip and made-up chat demo are gone; style count (10), destinations (Facebook Reels added),
      Autopilot in the FAQ and the default minimum (75) are now true. Plan features list only real
      differences (no single sign-on, "priority processing" or "dedicated support"). Page titles match the
      sidebar in sentence case; "Log out"; raw values humanised (plan, role, layouts with the editor's names,
      clip states, failed brand check, practice posts); "render", "worker", "engine", "tagged", "ranking
      model", "Review Studio" and "Banned Keywords" replaced; API messages for roles, platform names, clips
      still being made and server errors reworded.
- [x] **Visuals:** the unused `LandingAndAuth.tsx` and `OnboardingFlow.tsx` (gradient text, glass cards,
      blobs) deleted; score colours and review pills use the `success`/`warning` tokens (emerald/amber failed
      contrast in light mode); charts use the primary token instead of hard-coded lime (invisible in light
      mode); decorative Sparkles/Rocket icons and the phone-bezel glow removed; usage bar turns warning/red
      near the limit; the theme toggle has a label.
- **Checked:** typecheck, 319 tests (new `default-routes.test.ts`), web production build. In the app (local
  stack): a channel pasted on the home page carried through sign-up into onboarding as "Twitch channel:
  …"; finishing with "Autopilot after 2 hours" stored Autopilot on at 2 hours and landed on Home with the
  3-step checklist; a new workspace's Approval queue says "No clips yet". **Not seen:** a platform sign-in from
  onboarding (no platform keys locally), the automatic posting rule after a real account connects (covered by
  tests).
- [x] **Page merges (2026-11-30).** Posting rules live on Social accounts ("Posts clips from" per account,
      shared `PostingRuleEditor` with on/off, minimum score and remove) and on the creator page; `/routes`
      redirects to Social accounts. Clip history is a third view on Clips (`?view=history`, `/activity`
      redirects) and the publishing table a List view on Calendar (`?view=list`, `/publishing` redirects).
      One Autopilot control: the workspace checkbox is gone, Workspace settings shows Autopilot's state and
      the button, and each account has an "Include in Autopilot" switch; turning Autopilot on re-includes
      every account only when none is included, so accounts left out stay out. Register asks for name, email
      and password only (the workspace is named after the person). Every settings page shares one tab row
      (`SettingsTabs`), and the sidebar dropped Posting rules, Publishing queue, Clip history and the settings
      pages (Campaigns moved to Brand; More is hand cut, upload a recording, Settings, Support, Docs).
      Workspace settings now fills in the workspace name on a direct load. Checked: typecheck, 337 tests,
      web build; in the app the redirects, the account rules, both new views, the settings tabs (Settings
      highlighted on each) and the shorter register form.
- [ ] **Open, held:** New clip, creator recordings and Sources folded into Livestreams. Held because the
      replay-first flow (M12) is reshaping the same pages.
- [x] **Visual cleanups (2026-11-30).** Radius scale: `xl`/`2xl`/`3xl` grow from the base radius, so
      `rounded-xl` is no longer smaller than `rounded-lg`. `font-mono` removed from prose (129 to 61 lines; it
      stays on numbers, IDs, keys, timestamps and code) with `tabular-nums` where numbers line up. Readable
      10 px text raised to 11 px (36 to 14; the rest are fixed-size overlays on thumbnails and the timeline).
      Every form control has a paired label or an `aria-label`. The editor timeline uses theme tokens instead
      of sky/violet/amber/emerald. Remaining Title Case labels and buttons are sentence case, and the help
      guide describes the current flow (Autopilot, rules on Social accounts, history on Clips, plan hours).
      Checked: web typecheck, tests and build; clips, hand-cut, creators and docs pages in the app.
- [ ] **Open, left on purpose:** the `Card` primitive against the hand-rolled panels (converting them
      changes padding everywhere for no user-visible gain); files with uncommitted replay work (dashboard,
      onboarding, clip page, creator setup panel, quick start, editor panels) still have a few mono and
      10 px uses for that work to pick up.

## M12 — Retention around the next stream (2026-11-28)

Goal: a useful clip on day one, then a reason to come back when Clip Network finds new moments in the
creator's next recording. First experiment: the current channel-first onboarding against
Sign up → Paste replay → Watch first clip → Enable monitoring.

- [x] **Onboarding experiment.** `GET /api/v1/onboarding/variant` assigns `replay` or `channel` once per
      workspace (stable hash of its id; `ONBOARDING_EXPERIMENT=replay|channel` forces one) and records
      `ONBOARDING_ASSIGNED`. The replay variant is one screen: paste a finished replay (`ReplayStart`). Free is
      the plan, the platform and channel come from the link, the workspace keeps its sign-up name, and the
      person lands on the recording's page. "Add a whole channel instead" and "Skip for now" stay available; a
      replay link pasted in the channel variant offers "Clip this replay instead".
- [x] **Pasted replays** (`engines/editing/replays.ts`): `POST /api/v1/replays/preview` reads the replay with
      yt-dlp (title, length, channel) and says what it uses from the plan; `POST /api/v1/replays` tags the
      channel when new (with `watchNewRecordings = false`, so only this recording is clipped) and queues the
      recording. A replay longer than the plan allows (a four-hour stream on Free's two hours) returns
      `NEEDS_SEGMENT` and the page asks which part to clip (start and length sliders, first allowed stretch
      preselected).
- [x] **Segments end to end.** `ChannelVideo.segmentStartSec/segmentEndSec`. The analyzer downloads only that
      part's audio (`--download-sections`), analyses it as a short recording and moves every time back onto
      the recording's timeline (`shiftManifestToRecording`), so rendering is unchanged. The shared analysis is
      keyed per part (`sharedAnalysisId`), the plan is charged the part's length, and the clip estimate uses it.
- [x] **Strongest clip first.** A recording's clips are created, charged and queued in rank order (a millisecond
      apart so the render queue keeps the order), so the first clip ready is the best one and the recording
      links to it. If the monthly clip limit runs out mid-recording, the best moments were kept.
- [x] **Recording page** `/replays/[id]` (`GET /api/v1/replays/:id`): progress while it is analysed, then the
      strongest clip's player with Download, Quick edit and Publish, the rest of the clips as they finish, an
      optional browser notification, "Invite a teammate" only once there is a clip to hand off, and the
      "Auto-clip my next stream" offer with the channel filled in.
- [x] **Auto-clip my next stream** (`POST /api/v1/creators/:id/watch`): turns watching on from that moment
      (`watchStartedAt`; listing resumes after the newest known replay, and older broadcasts are recorded as
      not clipped). Records `MONITORING_ENABLED`. Channel scans, the scheduler and the source connector only
      look at creators with `watchNewRecordings`.
- [x] **One alert per recording.** When a recording's first clip finishes, its members get one notification
      ("n clips from your recording are ready") linking to `/replays/[id]`; that recording's clips are no longer
      announced one by one (edited versions still are).
- [x] **Preview actions** on the clip page and recording page: Download (a signed link that saves the file,
      `media-url?download=1`), Quick edit (the editor section), Publish (asks to connect a social account first
      when none is connected and comes back to the clip). Plays and downloads are counted
      (`POST /api/v1/clips/:id/events`: `CLIP_PREVIEW_PLAYED` once per clip, every `CLIP_DOWNLOADED`).
- [x] **What worked on Home.** `TopClipCard`: the clip with the most platform views and the views each platform
      reported; "Use this style for the next clips" copies its style, layout, captions and sound setting to
      its creator (`POST /api/v1/clips/:id/reuse-style`). Home also gets "Clip a replay", the paste box accepts
      a replay link, and a recording's "n clips" opens its recording page.
- [x] **Measures** (`services/retention-metrics.ts`, `GET /api/v1/admin/retention?days=90`, super admin), split by
      variant: day-one activation (rendered clip played within 24 hours of sign-up) with median and p90 minutes
      from pasting a replay to its first playable clip; first clip used (download or successful publish within 7
      days of activation); next-stream retention (activated workspaces whose watched channel produced another
      recording that review, download or publish a clip from it) with monitoring opt-in apart; week-four
      retention per signup week, creators (one member) and teams.
- **Checked:** API typecheck, 321 tests (new `next-stream-retention.test.ts`: link parsing, segment rules and
  timeline shift, watch-from-now, the four measures, and the first run through the API with a stubbed lookup),
  web typecheck and production build. In the app (local stack): a new sign-up got the replay screen; a real
  YouTube link was looked up with yt-dlp and previewed; submitting finished setup on Free and opened the
  recording page with progress; with a finished clip seeded, the page played it, counted the play once, showed
  Download / Quick edit / Publish and the channel prefilled in "Auto-clip my next stream", which turned watching
  on and recorded `MONITORING_ENABLED`; the download link is signed as an attachment named after the clip; the
  part picker for a four-hour replay (preview stubbed in the page) set 1:00:00 to 2:30:00; no horizontal scroll
  at 375 px. **Not seen:** a real worker analysing a segment (no worker in the local stack; the shift and keys are
  unit-tested), the top-clip card with real platform views, and a browser notification firing.
- **Real run on the Docker stack (2026-11-29):** Postgres, MinIO, worker with whisper, current code. The
  migration applied on existing data and existing channels kept `watchNewRecordings = true`. The pasted 4 h 53 min
  YouTube broadcast was refused whole on Free (`NEEDS_SEGMENT`); the part 1:30:00-1:50:00 was analysed and every
  clip landed inside it. A rendered clip's audio lines up with the source broadcast to within 0.04 s. Exactly one
  alert per recording ("10 clips from your recording are ready" -> `/replays/<id>`). Bugs found and fixed by the run:
  - The API image had no Python or yt-dlp, so every replay paste failed ("The platform did not answer"). The API
    stage of `Dockerfile.api` now installs the same pinned yt-dlp as the worker.
  - A part fetched with `--download-sections` arrives at about real time (609 s for 20 minutes; a 2-hour part would
    wait about an hour) and hit the download time limit. The whole recording's audio now downloads (130 s for a
    7.2-hour broadcast) and the part is cut locally with ffmpeg.
  - Clips per recording counted the whole recording: a 20-minute part got 10, then 23 clips, and used a Free month.
    `clipBudget` counts the analysed part (2 clips for 20 minutes; checked live: 2 clips, 20 minutes charged).
  - "Strongest first" ordered by the selection rank, so a 93 rendered before 99-100 clips. Now clips are ordered by
    the score shown on the clip (checked live: rendered 99.7, 99.7, 99.0, ... in order).
  - A title cut in the middle of an emoji made Postgres refuse a notification and aborted the whole notification
    pass (an older bug). `short()` now cuts between whole characters, and one refused notification is logged
    instead of stopping the others.
  - Still slow: the precise re-transcription of candidates ("refine", 368 s for 23 candidates) runs before any
    clip exists. With the clip cap fixed there are far fewer candidates; time to first clip on a fresh part was not
    re-measured. When the cap is small, the clips picked are the selection's best, not always the top scores shown
    (2 clips at 92.7 and 91.3 while 99.7 moments existed).
- [x] **Speed fixes (2026-11-29), from the measured run:**
  - Refine (precise re-transcription for exact sentence edges) now covers only the strongest candidates, about one
    more than the clips the part will get. They run in parallel through the whisper process pool (it was one after
    another: 369 s for 23 candidates). The other candidates keep their coarse edges, as the whisper path always did.
  - The words refine timed travel with the moment (`SelectedHighlight.speech`, recording seconds, moved with the
    part). When the clip is created they are stored under the render's caption cache key (`clipCaptionCacheKey`,
    `clipSpeechCues`, `seedClipCaptions`), so the render skips its own whisper pass when it would use the same model
    (14-27 s a clip).
  - Strongest first stays as before: clips are created in score order, and the render queue takes the oldest first
    within a workspace (workspaces are served in turn, a new one first). No separate priority column yet.
  - A refined moment keeps its candidate's rank: the rule pass re-scored refined moments on another scale, so a
    workspace picked unrefined moments over them (no exact edges, no reusable words).
  - Tried and dropped: reading only the part from the platform's media URL with ffmpeg. YouTube serves a plain read
    at about real time (a 20-minute part took over 10 minutes), and the worker's ffmpeg 5.1 cannot fetch in ~10 MB
    range chunks the way yt-dlp does. The whole audio is downloaded and only the part is decoded.
  - **Measured on the Docker stack, fresh 20-minute parts of YouTube broadcasts:** time to the first clip went from
    about 12 minutes (run 2) to 6.3 minutes (run 4) and 3.75 minutes (run 6: audio 83 s, refine 68 s, first render
    about 55 s with captions reused, 0.12 s instead of 15-29 s). One of run 6's two clips still re-transcribed: its
    moment kept coarse edges.
- [x] **Moment cards (2026-11-29): something to watch within seconds.** For a captioned YouTube recording, the
  analyzer picks moments from the captions alone as soon as they arrive (`draftMoments`, before the audio download)
  and stores them on the recording (`ChannelVideo.draftMomentsJson`, migration `20261215000000_draft_moments`).
  `GET /api/v1/replays/:id` returns them (until clips exist) with each clip's time range and words and the
  platform embed. The recording page shows them as `MomentCard`s: time range, what is said, a status, and "Play the
  original moment", which plays that stretch in YouTube's or Twitch's own player (Kick links out). Cards are labelled
  as original footage, not a fake preview of the vertical clip (no second renderer). Once the clips exist, the cards
  are the clips still being made. Checked on the Docker stack: 4 moments showed about 10 seconds after pasting a
  chess broadcast part, and the original played in the card with no console errors.
- [ ] **Open:** a Control Center view of the retention report (API only for now); email for the per-recording
      alert follows the existing notification email settings, untested with a real mail provider.

## M13 — Mirage crop check: benchmark (2026-11-29) — two methods failed, not integrated

Question: can Cactus Compute's Mirage vision model (`pip install cactus-compute`, Apache-2.0) tell from three
frames whether a 9:16 crop of a gameplay or screen-share clip keeps what matters, and where to put it?

- [x] **Harness** in `apps/api/scripts/`: `crop_check.py` (Mirage once per process, `describe` with objects and
      text boxes, a fixed rule: drop scenery, logos, small HUD text and side facecams, then CROP if what is left fits
      one 9:16 window, WIDE if not, UNSURE if nothing; also flags whether a fixed centre crop cuts something; a
      `--serve` mode for a warm worker process), `crop-benchmark/fetch_frames.py` (three frames per case from the
      public recording, no full download), `crop-benchmark/benchmark.py` (scores against the labels; pass bar fixed
      in code before the first run; `--rescore` re-scores saved answers without the model).
- [x] **Data:** 30 cases from 10 public broadcasts (Valorant, Minecraft and Resident Evil, chess, League of
      Legends, live coding, Fortnite, CS2, a PowerPoint webinar, a GTA stream, a NASA briefing), 3 windows each.
      Labelled from frame sheets before Mirage ran: 8 CROP_OK with a range of window centres, 22 NEEDS_WIDE
      (`cases.json`, guide inside). **Labelled by the coding assistant, not yet reviewed by a person.**
- **Result** (`crop-benchmark/result-2026-11-29.json`, Windows laptop CPU): output usable on 100% of frames;
  model load 0.9 s, peak memory 166 MB; about 0.9 s per frame, p90 3.07 s per three-frame clip (bar 3.0 s).
  Every clip came back WIDE: 0 of 8 croppable clips cropped (bar: half), and every clip flagged for the centre
  crop (precision 0.80, bar 0.85). **Failed 4 of 7 checks; not wired into the renderer.**
- **Why:** Mirage boxes everything on screen (score numbers, subscriber alerts, chat, channel handles, facecams,
  scoreboards) with free-form names and no notion of what matters, so a general rule cannot tell the action
  from the overlays. Passing would take per-game filters tuned to these 30 cases.
- **Also learned:** today's renderer letterboxes automatic gameplay clips (nothing is cut), and a fixed centre
  crop (picture-in-picture) would cut something on 24 of 30 of these clips (80%).
- **Second method, "focus" (same day): failed on the development set, so no fresh set was fetched.** Mirage's
  `extract` picks one choice per frame from a fixed list (person, player character, vehicle, game board, map,
  scoreboard, menu, code, slide, ...) and boxes it. The box field is `{"x-source": "bbox", "x-of": "<earlier
  choice field>"}`; this is not in Cactus's docs and was found in the engine's error strings. Result on the 30
  development cases (`crop-benchmark/result-2026-11-29-focus.json`): faster (p90 1.65 s per clip), but 23 cases
  came back unsure (the "none" choice wins), all 6 crops it chose were wrong, and only 7 of 24 cut centre crops
  were flagged. Cause: `extract` matches the choice words against its own object vocabulary and boxes one
  instance of that class, not the most important one. For example, the "game board" box on chess was one
  square near the edge. Mirage has no notion of salience, and changing the word list does not add one.
- **Decision:** Mirage is not used for framing. The harness stays (`crop_check.py --method objects|focus`,
  `benchmark.py --method`) for any later model: drop in a new method, develop it on these 30 cases, then run it once
  on a fresh labelled set. `crop_check.py` turns off the `cactus-compute` package's anonymous usage reporting
  (`CACTUS_TELEMETRY=0`, `DO_NOT_TRACK=1`).

- [x] **Picture-in-picture no longer crops the scene (2026-11-29).** `pipFilterParts` (`packages/clip-engine/src/layouts.ts`)
      now shows the whole scene letterboxed over a blurred copy of itself, with the facecam in a bordered box centred
      in the band above it. The box shrinks to fit shorter bands on 4:5 and square frames. Before, it centre-cropped the
      scene to fill 9:16, which cut what mattered on 24 of the 30 benchmark clips. Bottom captions go in the band below
      the scene (`captionFrame` treats picture-in-picture as letterboxed). The facecam is now cut from the scene fitted
      to 1920x1080, which is the space facecam crops are measured in; before, it was cut from the raw source pixels,
      which was wrong for anything that is not 1080p. The layout is labelled "Facecam above the scene" in the app.
      Checked: layout and caption tests, all 321 API tests, web typecheck, and before/after stills rendered from a
      Valorant and a chess stream.

## Launch readiness check (2026-11-30)

The production stack (`docker-compose.prod.yml` + `docker-compose.e2e.yml`: Postgres, MinIO, api, worker,
web, nginx) was rebuilt from the working tree and walked in a browser as a new customer.

- [x] **Walked and working:** landing page; sign-up; replay onboarding (YouTube lookup, part picker, plan
      hours); first clip analysed by the worker (10 min in about 4 min) and rendered; approval; clip page with
      player, brand check and download; password reset; team invite; Social accounts, Calendar list, Clips
      history, Livestreams, settings tabs; publishing to a sandbox account.
- [x] **Fixed from the walk:** section downloads now prefer YouTube's direct HTTPS formats (the HLS-only
      format timed out 42 min into a 5.5 h replay, so the first clip failed); a failed clip says why on its
      page; a creator added from one pasted replay no longer shows automatic clipping as on, and turning it on
      starts watching; the post list says "Use Publish" instead of "Posting shortly" for accounts outside
      Autopilot; Social accounts no longer tells an owner to ask their admin for platform keys; the role guide
      lists Reviewer and Editor; stale "Scan Channels" and Title Case copy.
- [x] **Fixed from the code review:** in production a missing Resend key logs an error and reports the email
      as not delivered (it claimed success); Cancel keeps the paid plan to the end of the paid period, as the
      Terms say; one invoice row per payment (not two on the first); a workspace past due for over 7 days gets
      Free clip and analysis limits; `assertPublicUrl` fails closed when DNS fails; checkout needs a verified
      email; nginx healthcheck, Postgres memory limit, `pnpm audit` in CI. Tests: `billing-launch.test.ts`.
- [ ] **Blocks taking money (not code):** a staging run with Stripe test keys (checkout, webhooks, portal,
      cancel), a Resend domain, R2 and an error-monitor DSN; none has been used live yet.
- [ ] **Blocks the posting promise:** YouTube API verification and quota increase, TikTok direct-post audit,
      Meta app review, a paid X API tier. Until then, sell only the platforms that are approved.
- [ ] **Legal:** lawyer-reviewed Terms, Privacy and Refund pages with the legal entity, governing law,
      processors and retention; set `NEXT_PUBLIC_LEGAL_EMAIL`.
- [x] **Should-fix items (2026-11-30):**
      - Stripe Tax behind `STRIPE_AUTOMATIC_TAX`.
      - Past-due workspaces also get Free caps on creators, social accounts, API keys and parallel jobs
        (`effectivePlan` in billing-period.ts).
      - Browser sessions are an httpOnly `cn_session` cookie with an Origin check on unsafe requests; old
        localStorage tokens are swapped for a cookie on load.
      - Two-step sign-in (TOTP, recovery codes), required for super admins in production.
      - `GET /api/v1/account/export` and a "Download my data" button.
      - A daily media retention job (rejected and superseded clips 30 days, cached sections 7 days, unapproved
        Free clips 90 days).
      - `HEALTHCHECK_PING_URL` worker heartbeat, a production warning without `ERROR_MONITOR_DSN`.
      - Source downloads limited to YouTube, Twitch, Kick and the workspace's storage; the worker on its own
        network.
- [x] **Clipping engine at scale (2026-11-30).**
      - Analysis audio comes from the smallest speech format in parallel 10 MB ranges (`fast-audio.ts`). Live
        run on a 10-minute part of a 5-hour YouTube replay: audio 145 s to 6 s, analysis 80 s (7.5x real
        time), first clip ready about 2.5 minutes after the paste.
      - Plan job limits hold across worker replicas (a workspace turn claimed atomically on `lastServedAt`),
        least-recently-served scheduling in pages so thousands of workspaces are all reached, jittered idle
        polling, eight queue indexes (`20261216100000_worker_queue_indexes`).
      - `worker-jobs` replicas (`--scale worker-jobs=N`), `GET /api/v1/admin/queue` and a `QUEUE_METRICS` log
        line with per-stage p50/p95; sizing in PRODUCTION_DEPLOYMENT_GUIDE.md "Scaling workers".
      - Hardware encoding behind `CLIP_VIDEO_ENCODER` (falls back to libx264).
- [x] **Engine follow-ups (2026-11-30).**
      - YouTube clip sections are fetched as only the fragments they need (the MP4 `sidx` index), in
        parallel ranges (`fast-section.ts`): 32 s of an 11-hour broadcast in 4.3 s instead of 37 s, the same
        frames. Twitch and Kick keep yt-dlp.
      - A `worker-gpu` service (`inference-gpu` image, whisper.cpp with CUDA, NVENC encoding). RTX 3050, 4
        cores, 21-minute caption-less Twitch replay: whisper 23 s instead of 49 s on 8 CPU cores, analysis
        36 s instead of 79 s. Flash attention off (`-nfa`): with it whisper skipped phrases.
      - Failed analyses retry after 10, 20, 40, 80 minutes and stop after `ANALYSIS_MAX_FAILURES` (default 5)
        with the reason shown; "Find clips" starts over (`automationFailures`, migration
        `20261217000000_failure_cap_stage_times`).
      - Each worker stores its stage times on its heartbeat; `GET /api/v1/admin/queue` shows them merged
        (`stages`) and per worker (`stagesByWorker`).
- [x] **Security follow-ups (2026-11-30).**
      - Page CSP with a fresh script nonce per request (`apps/web/src/middleware.ts`, `src/lib/csp.ts`):
        no `'unsafe-inline'` for scripts. nginx passes it through and gives `/api/` `default-src 'none'`.
        Checked in the Docker stack: login, dashboard and the editor (WebAssembly captions) run with no CSP
        errors.
      - A super admin without two-step sign-in sees a setup screen on every admin page instead of failing
        requests, sets it up there and continues (`apps/web/src/app/admin/layout.tsx`).
- [x] **Twitch and Kick sections (2026-12-01).** Only the HLS segments covering the clip, fetched in parallel and
      joined (`downloadHlsSection` in `fast-section.ts`): 32 s of a 7.9-hour Twitch broadcast in about 4.4 s with
      the link lookup, against 9.4 s through yt-dlp, 1080p, 32.03 s long. Master or encrypted playlists, fMP4
      segments, a discontinuity inside the section or a host off the platforms' CDNs fall back to yt-dlp.
- [ ] **Still open:** a GPU host to run `worker-gpu` on (the CUDA build is about 25 minutes).

## Paddle billing and cost per clip (2026-11-30)

- [x] **Paddle replaces Stripe.** Paddle is the merchant of record: it charges the card, collects and files sales
      tax and VAT, and sends receipts, so Stripe Tax and its setting are gone. `integrations/paddle.ts` calls the
      Paddle API with fetch (the `stripe` package is removed); `services/paddle-billing.ts` handles the webhooks
      (signature checked, at most 5 minutes old, each event once, only the current subscription changes a plan).
      Checkout opens over the billing page with Paddle.js; a workspace that already pays changes plan on its
      subscription, charged pro rata, instead of opening a second checkout. Customer portal, cancel at period
      end, immediate cancel on workspace deletion, past-due grace from `transaction.payment_failed`. Admin >
      Integrations creates the plan prices and the webhook. Workspace columns renamed to `billingCustomerId` /
      `billingSubscriptionId` (`20261218000000_paddle_billing`). Tests: `billing-launch.test.ts` with signed
      Paddle events against a fake Paddle API.
- [ ] **Paddle, not done:** a sandbox run with real Paddle keys (checkout with a test card, webhooks, portal,
      plan change, cancel); setting the default payment link and passing Paddle's domain review. Paddle's fee
      (about 5% + $0.50 a sale) is higher than Stripe's 2.9% + $0.30 plus 0.5% for Stripe Tax, but it includes
      tax registration and filing in every country.
- [x] **Render cost.** The filter graph, not the encoder, is the cost (x264 veryfast and superfast: the same
      22 s). Cropping in the recording's pixels before scaling (cover and speaker close-up) and 30 fps right after
      the cut: a 35 s clip from a 60 fps Twitch recording went from 150 to 94 CPU seconds, render step 21.8 s to
      13.9 s, the same picture (SSIM 0.9987, 921 of 1047 frames identical).
- [x] **Measured cost (8-core worker, CPU only):** caption-less Twitch analysis 356 CPU-s for 21 minutes (about
      17 CPU-minutes per recorded hour); YouTube with captions 455 CPU-s for 33 minutes, 72 s of it the refine step;
      a render about 100 CPU-s. Compute per clip is well under a cent; per paying customer, the payment fee is
      the largest cost line.
- [ ] **Still slowest:** the refine step on the CPU (59-85 s of a YouTube analysis; the GPU worker runs whisper
      4x faster).

## API and database scale (2026-11-30)

- [x] **Measured and fixed.** One 16-core machine, signed-in requests: 1 API process 1,911 to 2,750 req/s
      (`/auth/me`) and 2,662 to 4,592 (`/clips`); 4 API processes 3,443 to 6,348 req/s, p99 under 50 ms. A session
      cache (`AUTH_CACHE_MS`, cleared on every auth write in-process, at most 3 s stale across replicas), fixed
      connection pools (`DATABASE_POOL_SIZE`, `apps/api/src/db.ts`; Prisma's default had one API and one worker on
      35 of 100 connections), `POSTGRES_MAX_CONNECTIONS` 200, `API_REPLICAS`, API-key last use written once a
      minute. Tests: `auth-cache.test.ts`. Staged plan to millions in PRODUCTION_DEPLOYMENT_GUIDE.md.
- [ ] **Next:** property tests for every fixed bug and the implicit rules (quotas, plan limits, leases, billing
      states); a measured dead-code pass; PgBouncer and a read replica when a second host is added.

## Property tests and invariants (2026-12-01)

- [x] **Invariants written down** in `docs/INVARIANTS.md`: money and plans, access, untrusted URLs, pipeline and
      operations, each with where it is kept and what checks it.
- [x] **Properties** (fast-check, `properties.test.ts`, `csp.property.test.ts`): SSRF guards in every address
      notation, the download allowlist, TOTP windows and replay, Paddle signatures, billing standing, retry timing,
      byte ranges and fragments, caption times, pools, queue metrics, the page CSP.
- [x] **Models against a database** (`property-models.test.ts`): Paddle lifecycles delivered shuffled and
      duplicated must end as in-order delivery; the clip quota equals the clips charged through any charges,
      refunds and month changes; the session cache answers as a fresh database check through sign-outs,
      suspensions, role changes and removed memberships.
- [x] **Bugs the properties found, fixed:** a cancellation delivered after the next subscription's creation left a
      paying customer on Free (now only a newer event, `Workspace.billingEventAt`, changes billing state); an origin
      setting containing `;` could add a second `script-src` to the page policy (only plain origins are kept).
- [x] **Database CHECK constraints** (`20261219100000_invariant_checks`): quota, analysis seconds, limits, amounts,
      attempt counters non-negative; analysis progress a fraction. Dry-run on the test stack's data: all rows pass.
- [ ] **Not proofs.** TypeScript has no prover; the properties search inputs rather than cover them. A TLA+ model of
      the Paddle state machine and the worker lease protocol would be the next step if a proof is wanted.

## Decisions waiting on the product owner

- Default approval policy for new campaigns (currently MANUAL) and whether clips may belong to several
  campaigns (currently yes).
- TikTok Content Posting API audit — the code is ready; set `TIKTOK_DIRECT_POST=yes` only once TikTok approves.
- Keys for the optional providers: `PEXELS_API_KEY` (stock cutaways) and a vision model (`LOGO_VISION_*`).
  Music and sound effects come from the workspace's own media library (no provider needed).
- Error monitoring account for M6 (code is ready; set `ERROR_MONITOR_DSN`).
