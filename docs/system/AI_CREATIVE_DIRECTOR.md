# Creative direction layer ("AI creative director")

Status: describes the code on branch `feat/engine-sota` as read on 2026-12-19. Anything marked
**Planned** does not exist in code yet.

## Purpose

Between "this moment is worth a clip" and "render this clip" sit many small creative decisions: which
style to use, where the hook is, where to zoom, which words to accent, when a sound effect plays, what the
title and caption say, which frame becomes the thumbnail. This document calls the code that makes those
decisions the creative direction layer.

The name in the file title is the team's working name. In practice the layer is mostly **deterministic
rules** with a language model used in two narrow places (style instructions and moment titles). That is
deliberate: rules are cheap, repeatable and explainable. A model is added only where it measurably helps
and its answer can be validated.

The layer must never change the meaning of what was said. It decides presentation, not content.

## What exists today

### Styles

- A style is an `EditingStyleSpec` (packages/shared/src/editing-style.ts:207 schema) covering captions,
  colour, motion, audio and layout. Built-in styles live in `BUILT_IN_EDITING_STYLES`
  (editing-style.ts:245); the default is the first (`DEFAULT_EDITING_STYLE_SPEC`, editing-style.ts:320).
- Workspaces save their own styles (`GET/POST /api/v1/editing-styles`,
  apps/api/src/engines/editing/style-routes.ts:18 and :24). `resolveStyle` and `styleForClip`
  (apps/api/src/engines/editing/editing-styles.ts:21, :34) pick the style for a clip.
- **Plain-language style requests.** `POST /api/v1/editing-styles/plan` (style-routes.ts:107) calls
  `planStyle` (editing-styles.ts:206): a model at temperature 0 with JSON output when configured, and
  phrase rules otherwise (`planWithRules`, editing-styles.ts:137). The model answer is validated against
  the schema and rejected if it does not fit (`parseModelPlan`, editing-styles.ts:168).
- "Reuse this style" from a good clip: `POST /api/v1/clips/:clipId/reuse-style`
  (apps/api/src/engines/editing/replays.ts:702).

### Structure of a clip

- Story beats without a model: hook (first line), setup, peak (most emphatic line), payoff (last line)
  (`planStoryBeats`, packages/clip-engine/src/story-beats.ts:54). Stored with the render as an
  `EditPlan` (`buildEditPlan`, story-beats.ts:85).
- The edit timeline in render order: pauses, editor cuts, filler words, trim to first and last word, and a
  zoom rhythm (`planEditTimeline`, packages/clip-engine/src/edit-timeline.ts:62; `planZoomRhythm`,
  packages/clip-engine/src/short-edit.ts:81).
- Punch-ins on emphatic words (`choosePunchIns`, packages/clip-engine/src/styled-edit.ts:387) and
  coordination so zooms, stickers and effects do not pile up (`coordinateEmphasis`,
  edit-timeline.ts:122).
- Keyword accents and stickers in captions (`starIndex`, `chooseStickers`, styled-edit.ts:65 and :133).
- Sound effects planned from what is on screen and said (`planSoundDesign`,
  packages/clip-engine/src/sfx-engine.ts:210). See ASSET_AND_AUDIO_SYSTEM.md.

### Words around the clip

- Titles: the model's title when it passes the cliché filter (`usableModelTitle`,
  apps/api/src/engines/editing/clip-context.ts:197; `AI_TITLE_CLICHE`, clip-context.ts:178), otherwise
  the punchiest complete sentence actually spoken (`speechTitle`,
  apps/api/src/engines/editing/clip-titles.ts:15). No emoji, no filler.
- Post captions: `assembleTrendCaption` (apps/api/src/engines/trends/trend-caption.ts:119) builds the
  caption from the title, a category line and search-trend terms that fit, within each platform's limits.
  Deterministic, no language model (trend-caption.ts:1-4). Category lines avoid bait and claims about
  people (trend-caption.ts:20-24).

### Self-review

- `reviewEdit` (edit-timeline.ts:180): time to first word, subject size, picture change, ending, words per
  caption.
- `reviewFinishedRender` (packages/clip-engine/src/render-review.ts:130): loudness against -14 LUFS,
  true peak, frozen picture, captions in platform-unsafe bands.
- `mapRetentionRisk` (packages/clip-engine/src/retention-risk.ts:62): per-second swipe-away risk with
  reasons (late start, silence, still picture, slow speech).
- `scoreViralPotential` (packages/clip-engine/src/viral-score.ts:87): an advisory 0-100 estimate that
  reports missing factors instead of inventing them (viral-score.ts header).
- Thumbnail frame chosen from story beats (`thumbnailSeekSec`, packages/clip-engine/src/thumbnail.ts:20).

## Gaps

1. **No single decision record.** Choices are spread over render notes, `EditPlan`, edit review and clip
   fields. There is no one "why this clip looks like this" record a person can read.
2. **Style is chosen per workspace or run, not per moment.** A FUNNY moment and a TEACHING moment in the
   same run get the same treatment; the moment category and the content strategy do not influence style.
3. **Checks are not calibrated.** `reviewEdit` and `scoreViralPotential` say their limits are starting
   points; none are yet fitted to reviewed or posted clips.
4. **Hook rewriting is absent by design, hook choice is limited.** The hook is the first spoken line of
   the selected range. There is no search for a stronger opening sentence inside the moment that keeps
   the original order.
5. **No A/B of treatments.** Two styles of the same moment cannot be posted and compared in a controlled
   way.

## Target design

A creative brief per clip, produced before render and stored with it:

- Inputs: moment category, content strategy, platform targets, workspace style, creator rules.
- Decisions: style variant, hook line (always a real spoken line in original order), zoom and accent
  plan, sound plan, title, caption, thumbnail frame.
- For each decision: the rule or model that made it and a one-line reason.
- Self-review results attached, with the limits used.

Models may propose; validators decide. Any model output that is not schema-valid, or that contains text
not present in the transcript where a quote is expected, is dropped in favour of the rules.

## Phased plan

1. **Brief record (Planned).** Add a `briefJson` to the clip version containing the decisions already
   made today, with reasons. No behaviour change.
2. **Category-aware style variants (Planned).** Small, named adjustments per category (for example
   calmer motion for TEACHING), opt-in per workspace style.
3. **Calibrate checks (Planned).** Fit `reviewEdit` and retention-risk limits against reviewer decisions
   and post retention (CONTENT_ANALYTICS_AND_LEARNING.md).
4. **Hook candidates (Planned).** Offer the reviewer a later start inside the moment when its first line
   is weak, keeping order and sentence boundaries.
5. **Treatment tests (Planned).** Two versions of one clip to two comparable accounts or time slots only
   with explicit human approval, never as artificial engagement.

## Risks and safeguards

- **No invented quotes.** Titles are spoken lines or validated model titles; captions on screen are the
  transcript. Story beats never reorder speech.
- **No misleading edits.** Cuts remove pauses and hesitation sounds only; they keep sentence order.
- **No bait.** Captions avoid clickbait phrases (trend-caption.ts:20-24) and claims about who appears.
- **Model failure.** `planStyle` falls back to rules on any error or schema mismatch
  (editing-styles.ts:203-206). New model steps must do the same.
- **Over-editing.** `coordinateEmphasis` caps simultaneous effects; keep that cap when adding effects.

## How we will measure it

- Reviewer approve rate and edit-before-approve rate per style and per category.
- Share of clips passing `reviewEdit` and `reviewFinishedRender` with no warnings.
- Hook hold (share still watching at about 3 s, `hookHoldPct` on `PostMetricSnapshot`) by treatment.
- Correlation of `scoreViralPotential` with measured outcomes, reported before it is shown more
  prominently.
- Share of model style plans rejected by the validator.
