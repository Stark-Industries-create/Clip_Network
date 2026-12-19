# Professional editing engine

Status: describes the code on branch `feat/engine-sota` as read on 2026-12-19. Anything marked
**Planned** does not exist in code yet.

## Purpose

The editing engine turns a chosen moment into a finished vertical (or other frame size) video: the cut,
the framing, captions, colour, motion, audio and checks. It must produce the same result for the same
inputs, recover from worker restarts, and explain what it did in plain notes a creator can read.

The engine has two parts:

- `packages/clip-engine`: pure planning and FFmpeg filter building. No database, no network.
- `apps/api/src/engines/editing/render-clip.ts` and neighbours: fetch the section, run the plan, store the
  result, record notes and checks.

## What exists today

### Render lifecycle

- `renderStoredClip` (apps/api/src/engines/editing/render-clip.ts:1524) is the worker entry for a clip.
  It holds a lease (`RENDER_LEASE_MS` = 3 minutes with a 60 s heartbeat, render-clip.ts:110-112) so a
  crashed worker's job is picked up again, and gives up after `MAX_RENDER_ATTEMPTS` = 3
  (render-clip.ts:114; `failExhaustedRenders`, render-clip.ts:1723).
- `produceClipMedia` (render-clip.ts:1030) does the work: fetch the section, plan, render, measure.
- Sections are cut from stored media (`cutStoredSection`, render-clip.ts:96) or downloaded from the
  platform for the moment's range only (`downloadSection`, render-clip.ts:528). Sources are capped
  (`MAX_SOURCE_BYTES` 250 MB for recording chunks, render-clip.ts:70).
- Edited versions are separate rows (`ClipVersion`, apps/api/prisma/schema.prisma:840: ORIGINAL, EDIT,
  REGENERATE) rendered by `renderClipVersion` (apps/api/src/engines/editing/clip-versions.ts:231).

### Cutting

- Pause removal (jump cuts) from FFmpeg silence detection (`parseSilences`, `planJumpCuts`,
  packages/clip-engine/src/edit-plan.ts:33 and :54), with a cap of 24 cuts (`MAX_CUTS`, edit-plan.ts:21)
  and transitions CUT, FADE, FADE_BLACK, FLASH, SLIDE, ZOOM (`TRANSITION_SEC`, edit-plan.ts:24).
- Hesitation-sound removal only for sounds that are never words ("um", "uh"; "like" and "so" stay)
  (`isFillerWord`, `fillerRanges`, edit-plan.ts:85 and :93).
- Trim to first and last word and dead edges (`AUTO_TRIM_LOG`, render-clip.ts:38).
- All of this is planned in one place in render order (`planEditTimeline`,
  packages/clip-engine/src/edit-timeline.ts:62).

### Framing and reframing

- Layouts in packages/clip-engine/src/layouts.ts: cover (`coverFilter`, :91), wide over blurred bands
  (`landscapeFilterParts`, :100), facecam split (`facecamSplitFilterParts`, :109), picture-in-picture
  (`pipFilterParts`, :133), two speakers stacked (`twoSpeakerFilterParts`, :162), and speaker tracking
  with eased camera moves (`speakerTrackingFilterParts`, :182; `TRACKING_EASE_SEC`, :19).
- Facecam detection (`detectFacecam`, render-clip.ts:147, script apps/api/scripts/detect-facecam.py) and
  speaker framing (apps/api/scripts/speaker-framing.py, called at render-clip.ts:1119) with the YuNet
  face model pinned by checksum (Dockerfile.api:124-128).
- On failure, framing falls back to the wide shot (render-clip.ts:131 comment).

### Captions

- Word-synced ASS subtitles (`buildWordSyncedAss`, packages/clip-engine/src/caption-engine.ts:213) or
  styled captions with keyword accents, emphasis and stickers (`buildStyledAss`,
  packages/clip-engine/src/styled-edit.ts:146). Chosen at render-clip.ts:886.
- Devanagari text gets a Noto font (`DEVANAGARI_CAPTION_FONT`, caption-engine.ts:119).
- Captions are kept out of platform-unsafe bands (`captionsInUnsafeBands`,
  packages/clip-engine/src/render-review.ts:105) and placed outside the speaker when framed
  (`placeClipCaptions`, render-clip.ts:381).
- People can type their own captions per version (`ClipVersion.captionsJson`).

### Colour, motion and audio

- Colour looks and LUTs (`colorFilter`, styled-edit.ts:336; `buildLutCube`,
  packages/clip-engine/src/luts.ts:51).
- Punch-ins and zoom rhythm (`choosePunchIns`, styled-edit.ts:387; `planZoomRhythm`,
  packages/clip-engine/src/short-edit.ts:81).
- Voice clean-up (`voiceFilter`, styled-edit.ts:372), music bed and sound effects (see
  ASSET_AND_AUDIO_SYSTEM.md).
- B-roll cutaways from the workspace library or Pexels stock when configured (`fetchBroll`,
  apps/api/src/engines/editing/media-plan.ts:114; used at render-clip.ts:1283).

### Quality checks

- Finished-render review: loudness target -14 LUFS within 2 LU, true peak at most -1 dBTP, frozen picture
  over 2 s, unsafe caption bands (render-review.ts:33-45, `reviewFinishedRender`, render-review.ts:130).
- Optional measured QA (`clipQaEnabled`, render-clip.ts:33; `assessClipQa`,
  apps/api/src/engines/editing/clip-qa.ts:181): black frames, freezes, silence, loudness and caption word
  error rate (`wordErrorRate`, clip-qa.ts:162).
- Retention risk per second (`mapRetentionRisk`, packages/clip-engine/src/retention-risk.ts:62), stored
  with the clip.

### Editor and hand-off

- In-app editor routes (apps/api/src/engines/editing/editor-routes.ts:40 onward): source, captions,
  preview, frames, colour.
- Timeline export for desktop editors as XML and SRT (`buildTimelineXml`, `buildSrt`,
  apps/api/src/engines/editing/timeline-export.ts:35 and :75; route editor-routes.ts:127).

## Gaps

1. **render-clip.ts is 1,747 lines.** Planning, fetching, rendering and storing are interleaved in one
   module, which slows review and testing of each part.
2. **One frame rate and sequential renders.** Each clip is rendered on one worker; there is no GPU path
   and no per-stage cache metrics exposed to admins beyond stage timings.
3. **QA is optional.** The measured QA pass is behind `clipQaEnabled`; without it, only the plan-level
   and loudness checks run.
4. **Speaker tracking needs a visible face.** Screen-share, slides and gameplay without a facecam fall back
   to wide framing; there is no content-aware crop for those.
5. **No provenance on B-roll in the clip record.** Render notes say "stock footage from Pexels"
   (render-clip.ts:1497) but the Pexels clip id and licence are not stored on the clip.

## Target design

- A pure `RenderPlan` (cuts, layout, captions, colour, audio, inserts) produced by clip-engine and stored
  with each version, then executed by a thin runner. The same plan renders the same video.
- Measured QA always on for published clips; plan-only checks for drafts.
- Every inserted asset (music, effect, B-roll) recorded with source, licence and id in the plan.
- Content-aware framing for screens and gameplay (Planned).

## Phased plan

1. **Record insert provenance (Planned).** Store asset source, id and licence for music, effects and
   B-roll in the version's spec. Small, additive.
2. **QA on for anything that will post (Planned).** Turn measured QA on for clips entering the publish
   queue; keep it optional for drafts to save worker time.
3. **Split render-clip.ts (Planned).** Move fetch, plan and store into separate modules with their own
   tests, no behaviour change, one pull request each.
4. **Screen and gameplay framing (Planned).** Crop to the region with the most motion or text when no face
   is found, behind a style flag, measured on the GAMEPLAY eval set.
5. **Render capacity (Planned).** Expose per-stage timings (already recorded by `recordStages`) on the
   admin queue page and scale render workers separately (`WORKER_QUEUES=render`, see
   5000_ACCOUNT_SCALABILITY_PLAN.md).

## Risks and safeguards

- **Speech integrity.** Cuts remove pauses and hesitation sounds only and keep word order. No cut may join
  parts of two sentences to create a statement that was not made. Any future "tighten" feature must
  keep sentence boundaries and show the reviewer every removed range.
- **Determinism.** Plans must not depend on wall time or randomness; random choices are keyed on the clip
  (as in `stableIndex`, apps/api/src/engines/trends/trend-caption.ts:46).
- **Untrusted media.** Probe and decode with the restricted input list (`UNTRUSTED_MEDIA_INPUT`,
  apps/api/src/engines/editing/recording-analysis.ts:327). Pinned model and effect files are checksummed
  at build.
- **Resource limits.** Keep source byte caps, timeouts and the render lease. A stuck render must never
  block a workspace's queue.

## How we will measure it

- Render success rate on first attempt, and failures by reason (`render-failures.ts`).
- Median render time per clip minute, by layout.
- Share of clips with no QA warnings; loudness within target.
- Share of clips edited by a person before approval, and which settings they change.
- Retention-risk accuracy: predicted swipe points against measured retention curves where platforms
  provide them.
