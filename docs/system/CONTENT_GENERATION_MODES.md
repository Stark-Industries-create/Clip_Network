# Content generation modes

Status: describes the code on branch `feat/engine-sota` as read on 2026-12-19. The strategy code is new
and still uncommitted on this branch. Anything marked **Planned** does not exist in code yet.

## Purpose

A creator rarely wants "the best moments" only. They want the funniest bits for TikTok, the lessons for
LinkedIn-style audiences, one clip per topic for a podcast, or "every time we talk about AI". The content
strategy is the step between understanding and clip generation that turns that wish into a selection rule.

The strategy **selects moments**. It never changes what was said, never reorders speech, and never writes
quotes. This is stated in the module header (apps/api/src/engines/discovery/strategy.ts:1-8) and is a
hard rule for every future mode.

## What exists today

### Modes

`STRATEGY_MODES` (packages/shared/src/index.ts:76) = BEST, TOPICS, STORIES, TEACHING, FUNNY.
`ContentStrategySchema` (packages/shared/src/index.ts:77) holds `mode`, optional `ask` (the creator's
words), `count` and `topics`. It lives inside `RunStyleSchema` (packages/shared/src/index.ts:86) as
`strategy`, so it is stored with the run in `ChannelVideo.runStyleJson`.

Labels the creator sees (`STRATEGY_LABELS`, strategy.ts:16):

| Mode | Label | How fit is measured |
| --- | --- | --- |
| BEST | Best moments | Always fits; default ranking. |
| TOPICS | One clip per topic | The named subject must be spoken (with aliases such as AI and "artificial intelligence", `TOPIC_ALIASES`, strategy.ts:93). |
| STORIES | Stories | Spoken story cues per hundred words ("I remember", "one day", "turned out"), `FIT_CUES`, strategy.ts:86. |
| TEACHING | Lessons and advice | Teaching cues ("here's how", "the key is", "for example"). |
| FUNNY | Funny moments | Laughter and joke cues, including caption marks like "[laughter]". |

### Reading an ask

- `parseAsk` (strategy.ts:45) reads plain English with patterns: a count ("ten", "5"), subjects after
  "about/on/regarding", and a mode word. "Find the ten funniest moments" becomes FUNNY with count 10.
  Anything not understood becomes BEST with the words kept. Count is capped at 30, topics at 5.
- `resolveStrategy` (strategy.ts:72) merges a picked mode with typed words; a picked mode wins over
  words. It returns null when nothing beyond the default was asked.

### Scoring and picking

- `strategyFit` (strategy.ts:111) returns 0 to 1 from the words spoken. Cue counts are per hundred
  words, so long moments are not favoured for being long.
- `strategyScore` (strategy.ts:130) multiplies a moment's own score by `0.2 + 0.8 * fit`, so a
  recording with few matching moments still yields its best ones.
- `steersPicking` (apps/api/src/engines/editing/source-automation.ts:1864) decides whether the strategy
  changes anything.
- `pickForStrategy` (source-automation.ts:1875) re-picks: the analysis's own moments plus a fresh steered
  scan of the whole transcript, ranked by fit and then by score, without overlaps. It returns only
  moments that fit; an ask for ten funny moments in a recording with three gets three. When nothing fits,
  the usual best moments are kept. A model category that matches the mode counts as a good fit
  (`STRATEGY_CATEGORIES`, source-automation.ts:1859). Picks that fit get the reason "Fits what you asked
  for".
- It is applied in `analyzeSource` after the normal pick (source-automation.ts:990), and skipped for a
  quick first pass so its refined moments are kept.

### Where the creator sets it

- **Before a run:** the optional "What to find" field on the home page
  (apps/web/src/components/ReplayStart.tsx:81 state, :130 request body, :212 label). It sends
  `{ mode: 'BEST', ask }`; the server resolves it once at apps/api/src/engines/editing/replays.ts:234.
- **After a run:** "Ask for clips" (apps/web/src/components/clips/video/AskForClips.tsx:24) on the
  recording page (apps/web/src/app/replays/[id]/page.tsx:343), with kind buttons from `CLIP_KINDS`
  (AskForClips.tsx:9). It calls `POST /api/v1/replays/:videoId/ask` (replays.ts:538), which keeps the
  transcript (no new analysis hours), skips moments already clipped, and logs `CLIPS_ASKED_FOR`.

### Tests

apps/api/src/__tests__/content-strategy.test.ts holds 19 cases covering parsing, resolution, fit and
picking.

### Sequential series (Part 1..N): in progress elsewhere

A series mode ("ClipSeries") is being built in a separate session. No series code exists on this branch
(a search for `ClipSeries` in apps and packages finds nothing). The planned contract is:

- A series is an ordered list of parts cut from **one contiguous stretch** of a recording, in recording
  order. Parts are never reordered or interleaved.
- Each part starts and ends on sentence boundaries, uses the same context rules as single clips
  (`extendForContext`, apps/api/src/engines/editing/clip-context.ts:73), and is labelled "Part n of N".
- Each part must make sense on its own; the flow check (clip-context.ts:126) is reported per part.
- Posting keeps the order: part n is never scheduled before part n-1.

## Gaps

1. **Uploads do not resolve the ask.** `/uploads` (replays.ts:397) and `/uploads/from-link`
   (replays.ts:458) accept a `style.strategy` but store it without `resolveStrategy`. An unresolved
   `{ mode: 'BEST', ask }` has no count, topic or mode, so `steersPicking` returns false and the ask is
   ignored. The web app only offers "What to find" for pasted links today (ReplayStart.tsx:128-130), so
   uploads have no way to ask before a run; "Ask for clips" afterwards does work for them.
2. **Rule-only parsing.** The module header mentions that a model can fill the same structure, but no
   code calls a model for asks today. Asks outside the patterns fall back to BEST.
3. **The ask does not reach the rankers.** It re-ranks after the model picked (see
   MULTIMODAL_CONTENT_INTELLIGENCE.md, gap 2).
4. **English cue lists.** `FIT_CUES` and `TOPIC_ALIASES` are English (with a few Hindi money words).
   Other languages fall back to category matches only.
5. **The strategy is not recorded per clip.** It lives on the recording's `runStyleJson`, which a later
   ask overwrites (replays.ts:553). Analytics cannot tell which ask made which clip.

## Target design

- One `ContentStrategy` object travels from the request to the ranker, the picker, the clip row and the
  analytics row.
- Parsing: rules first (free, predictable); a model only when rules return BEST with unparsed words, with
  its answer validated against `ContentStrategySchema` and rejected if it does not fit.
- Modes are a closed list plus custom asks. New modes need fit cues in every supported language, a test
  file, and an eval set before shipping.
- Series is a mode with its own picker that returns contiguous, ordered parts.

## Phased plan

1. **Resolve asks on uploads (Planned).** Call `resolveStrategy` in both upload routes. Test with an
   upload body carrying "the funniest moments".
2. **Store strategy per clip (Planned).** Additive column `ClipJob.strategyJson` written when the clip is
   created; shown in the clip's reason and exported in analytics.
3. **Model fallback for asks (Planned).** Only for unparsed asks, temperature 0, schema-validated, logged
   with cost.
4. **Strategy in the ranker prompt (Planned).** As in MULTIMODAL_CONTENT_INTELLIGENCE.md phase 2.
5. **Series (in progress elsewhere).** Merge the series picker under the contract above, then add
   ordered scheduling in distribution.
6. **More languages (Planned).** Cue lists for the top creator languages, each with eval cases.

## Risks and safeguards

- **No invented or misleading speech.** Strategy selects ranges only. Cuts keep sentence boundaries.
  Jump cuts and filler removal inside a clip remove pauses and hesitation sounds only
  (`isFillerWord`, packages/clip-engine/src/edit-plan.ts:85); they never join words from different
  sentences to change meaning.
- **Over-promising.** If few moments fit, we return fewer clips, not padding. The UI must say so plainly.
- **Counts and cost.** `count` is capped at 30; each clip counts against the plan as usual.
- **Stale state.** `/ask` uses a compare-and-set on `detectionStatus` (replays.ts:554-555) so two asks at
  once cannot both queue.

## How we will measure it

- Share of asks parsed into a non-BEST mode or topic (parser coverage), from `CLIPS_ASKED_FOR` audit
  entries.
- Share of strategy clips with fit at or above 0.4 (they carry the "Fits what you asked for" reason).
- Approve rate of strategy clips versus default clips in the same workspace.
- Repeat use of "Ask for clips" per recording and per workspace.
- After phase 2: posted performance by mode (see CONTENT_ANALYTICS_AND_LEARNING.md).
