# Asset and audio system

Status: describes the code on branch `feat/engine-sota` as read on 2026-12-19. Anything marked
**Planned** does not exist in code yet.

## Purpose

Clips use material that is not in the source recording: sound effects, a music bed, cutaway footage
(B-roll), stickers, fonts and colour looks. Each of these is a licensing question as much as a creative
one. A clip posted with a track the workspace has no right to can be muted, taken down, or put the
creator's account at risk.

This system decides where such assets come from, records where each one came from, and mixes audio so the
voice stays clear.

## Policy

- Music and sound effects come only from licensed, public-domain, CC0 or user-provided libraries.
- Provenance (source, licence, who added it, when) is recorded for every asset that can appear in a clip.
- User uploads require the uploader to confirm the workspace owns the file or holds a licence for use in
  social posts.
- No asset is fetched from a site that does not grant reuse, and no "trending sound" is copied from a
  platform into our renders.

## What exists today

### Built-in sound effects

- Presets in `SFX_PRESETS` (packages/clip-engine/src/sfx-engine.ts:18): whoosh, pop, boom, chime, cash,
  swipe, riser and glitch, each with a synthesized FFmpeg fallback (`lavfiExpr`).
- Six presets use recorded Kenney samples (CC0) downloaded at image build from a pinned commit of a
  mirror, each file checked by SHA-256 so a changed file fails the build (Dockerfile.api:131-140).
- Licence, source commit and file mapping are recorded in THIRD_PARTY_NOTICES.md:20-35. Riser and glitch
  stay synthesized.
- At render, bundled samples fill in for presets the workspace has not replaced
  (`bundledSfxSamples`, apps/api/src/engines/editing/render-clip.ts:897, merged at render-clip.ts:1282).

### Sound design

- `planSoundDesign` (sfx-engine.ts:210) places effects from what happens in the finished clip: captions
  cards, money figures, stickers and cutaways (`SoundEvent`, sfx-engine.ts:184), plus cut points
  (`buildAutoSfxCuesForCuts`, sfx-engine.ts:268). Style profiles are OFF, SUBTLE or PUNCHY
  (`sfx` in packages/shared/src/editing-style.ts:142).
- `buildSfxMixFilterGraph` (sfx-engine.ts:108) mixes effects under the voice.

### Music

- No music is bundled. THIRD_PARTY_NOTICES.md:57-59 explains why: suitable free music was CC-BY and would
  need a credit on every post.
- A style can name a track from the workspace library (`musicTrackId`, editing-style.ts:144) with a
  volume between -30 and -6 dB and ducking under speech (editing-style.ts:146-148).
- `fetchLibraryAudio` (apps/api/src/engines/editing/media-plan.ts:70) downloads the track and any recorded
  effects; a removed track is skipped with a note, never replaced by something else.
- The music level is checked against the voice after mixing (`reviewMusicLevel`,
  packages/clip-engine/src/render-review.ts:61; at least 8 LU under the voice, `MIN_MUSIC_GAP_LU`,
  render-review.ts:58).

### Workspace media library

- `MediaAsset` (apps/api/prisma/schema.prisma:615): kind MUSIC, SFX or BROLL, object key, size, tags, the
  preset an effect replaces, and a required `licenseNote`.
- Routes in apps/api/src/engines/editing/media-routes.ts: list (:41), presigned upload (:57), register
  (:81), delete (:115). Up to 200 files per kind (`MAX_ASSETS_PER_KIND`, media-routes.ts:16). Uploads are
  checked against type and size limits and against the workspace's own key prefix.
- `CreateMediaAssetRequestSchema` (packages/shared/src/index.ts:560) requires `licenseNote` (3-300
  characters) and `rightsConfirmed: true` (index.ts:571).
- The settings page (apps/web/src/app/settings/media/page.tsx:220-226) asks "Where it comes from and its
  licence" and a checkbox: "This workspace owns this file or has a licence to use it in clips posted on
  social media." Upload stays disabled until both are filled (page.tsx:63).
- Additions and removals are written to the audit log with the licence note (media-routes.ts:111, :129).

### B-roll

- `fetchBroll` (media-plan.ts:114) matches library footage by tags to the words spoken, then falls back
  to Pexels stock search when `PEXELS_API_KEY` is set (`findStockClip`,
  apps/api/src/integrations/stock-footage.ts:35). Only Pexels media URLs are accepted
  (`isPexelsMediaUrl`, stock-footage.ts:22).
- Cutaways are checked for logos when a campaign requires or bans them (`checkFootageLogos`,
  media-plan.ts:171).

### Other bundled assets

- Caption fonts (DejaVu, Noto) and the browser caption renderer (JASSUB/libass) with licences listed in
  THIRD_PARTY_NOTICES.md.
- Colour LUTs are generated in code (`buildLutCube`, packages/clip-engine/src/luts.ts:51), not
  downloaded.

## Gaps

1. **Stock provenance is not stored per clip.** The render note names Pexels (render-clip.ts:1497) but the
   Pexels video id, photographer and licence URL are not saved with the clip version.
2. **The rights confirmation is not a stored field.** The API requires `rightsConfirmed: true` but the
   `MediaAsset` row keeps only `licenseNote`, `createdById` and `createdAt`. The confirmation wording is
   not versioned.
3. **No licence scope.** A note like "licensed for YouTube only" is free text; nothing stops that track
   from going to TikTok.
4. **No audio fingerprint check.** A user could upload a commercial track with a false note. We do not
   check uploads against a content-ID service.
5. **No licensed music catalogue.** Creators who want music must bring their own.

## Target design

Every asset that can enter a render has an `AssetProvenance` record:

- `source` (BUNDLED, WORKSPACE_UPLOAD, PEXELS, PARTNER_CATALOGUE), `sourceId`, `licence` (CC0,
  PEXELS_LICENSE, USER_ATTESTED, CATALOGUE_TERMS), `licenceUrl`, `attestedById`, `attestedAt`,
  `attestationVersion`, optional `allowedPlatforms`.

Every clip version stores the list of asset provenance ids it used. Publishing checks that each asset's
`allowedPlatforms` (when set) includes the target platform.

## Phased plan

1. **Store insert provenance (Planned).** Write source, id and licence for music, effects and B-roll into
   the version spec at render. No new table needed for step one.
2. **Persist attestation (Planned).** Additive columns on `MediaAsset`: `rightsAttestedAt`,
   `attestationVersion`. Backfill from `createdAt` with version 0.
3. **Platform scope (Planned).** Optional `allowedPlatforms` on music assets, enforced when posts are
   created (`ensureRoutePosts`, apps/api/src/engines/distribution/publish-clip.ts:47).
4. **Pexels attribution (Planned).** Store photographer and video URL; offer an optional credit line in
   captions.
5. **Licensed catalogue (Planned, needs a partner).** Only with a written licence covering social
   posting by our users; provenance recorded per track.

## Risks and safeguards

- Bundled files are pinned by checksum; updating them needs a notice update in the same change.
- A missing or deleted asset is skipped with a note, never silently substituted.
- Music stays at least 8 LU under the voice; the render review flags it otherwise.
- User attestations are recorded with the user id and audit entry; abuse leads to removal of the asset and
  review of clips that used it (requires gap 1 to be fixed to find them).
- Platform takedown or mute notices must be traceable to the asset (requires per-clip provenance).

## How we will measure it

- Share of rendered clip versions with complete provenance for every inserted asset: target 100%.
- Count of platform copyright claims or mutes per 1,000 posts, tracked from publish errors and metrics.
- Share of workspaces using library music, and how often a music track is skipped at render.
- Music-level review failures per 1,000 renders.
