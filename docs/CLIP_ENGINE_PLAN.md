# Clip engine plan: edges, hooks, captions and titles

Date: 2026-12-15. Branch: `feat/studio-layout`. Status: implemented, not committed.

This plan covers how a clip's moment is found, where it starts and stops, how its captions are paged and how it is titled. It records what was wrong, what changed, what was measured and what is still weak. It also compares the output with OpusClip on the same source. It complements `HIGHLIGHT_DISCOVERY_PLAN.md`, which covers the discovery cascade.

## How a clip is made today

1. **Transcript.** Uploads and links get a transcript. YouTube links use the auto-captions (json3): `parseJson3Words`, then `snapWordsToPauses` (ffmpeg `silencedetect`, -35 dB, 0.3 s), `groupWordsIntoCues(words, 32, 0.45)` and `punctuateByPauses(..., 0.45)`.
2. **Pick.** The default picker is rules (`selectHighlight` / `selectHighlights` in `engines/editing/source-automation.ts`). An LLM ranker (`integrations/llm-highlights.ts`) and the discovery cascade (`DISCOVERY_CASCADE=on`: `engines/discovery/candidates.ts`, `judge.ts`, `cascade.ts`) are optional.
3. **Edges.** `extendForContext`, then `padToPauses`. The top picks are refined against whisper words (`snapToSentences` in `recording-analysis.ts`), then `withFlow` scores the result.
4. **Render.** Reframe, then word-synced ASS captions from `packages/clip-engine/src/caption-engine.ts`.
5. **Title.** The model's title if it is usable, otherwise `speechTitle` in `clip-titles.ts`.

## Findings

Measured on Lex Fridman #408 (110 min, the same episode OpusClip uses in its demo), with the YouTube auto-captions and real silences from the audio, using the rules picker for 12 clips.

1. **Punctuation was switched off by one line.** `punctuateByPauses` returned early when any cue already ended a sentence. One "5 a.m." line was enough, so a 2,974-line recording had 1 sentence end. Every edge rule that looks for a sentence end then had nothing to snap to: 100% of clips ended mid-sentence.
2. **Caption words drifted off the clip clock.** Cues carry word times, and `timedWords()` prefers them. Several places shifted cue start and end to clip time but left the word times on the source clock, so 100% of caption words were off clock.
3. **Long picks could not be read back.** `parseTranscript` dropped any highlight over 60 s, but longer presets and cascade picks run up to 90 s, so their `transcript.json` failed to parse.
4. **Over-long clips were cut hard.** `padToPauses` cut at `maxSec` even in the middle of a word.
5. **Filler at the edges.** Clips could open on "um, so, yeah" or end on "All right. Yeah.", which is the most common weak ending in OpusClip's output too.
6. **No hook signal.** Ranking ignored how the first lines read, so a pick could open on throat-clearing when a question or stake sat a few seconds later.
7. **Near-duplicates.** Without real silences, 10 of 12 picks landed on the song at the end of the episode. The cascade's final filter only dropped picks overlapping by more than 50% IoU.
8. **Caption pages ignored clauses.** Default captions paged by word count only, so a page could join the end of one sentence with the start of the next.
9. **Titles and trend lines could read as AI copy.** Nothing rejected "Unlocking ...", "The Power of ...", "Topic: The Point" headlines or emoji. Trend caption lines included bait ("Watch till the end.") and claims a clip cannot back up ("Nobody was ready for this.").

## Changes

All in `apps/api/src/engines/` unless noted.

- `editing/recording-analysis.ts`: `punctuateByPauses` now returns early only when at least 5% of cues already end a sentence (`PUNCTUATED_SHARE`). Refined picks keep the cascade band's longer length instead of a fixed 59 s, and every refine path runs `trimFillerEdges`.
- `editing/clip-context.ts`:
  - `shiftCue` moves a cue and its word times together. Every clock shift now uses it.
  - `isFillerLine` and `trimFillerEdges` drop whole filler lines at both ends, and up to three leading hesitation words, while at least `minSec` remains.
  - `hookStrength` scores the first 12 words in [-0.5, 1]: questions, stakes, numbers and contrasts score up, throat-clearing scores down.
  - `isSloppyTitle` rejects the generic headline words, emoji and "Topic: The Point" titles. `usableModelTitle` uses it.
- `editing/source-automation.ts`:
  - The rank adds `hookStrength` of each opening's first four lines, weighted 8, computed once per opening.
  - A crowd rule keeps at most 2 picks within any 300 s (`CROWD_SEC`, `CROWD_MAX`).
  - `fitEnd` ends an over-long clip after the last whole line that fits.
  - `parseTranscript` accepts highlights up to `CLIP_LENGTH_CEILING_SEC + 2`.
- `discovery/cascade.ts`: the final filter drops any time overlap, and picks run through `trimFillerEdges`. `candidates.ts` adds `0.1 * hookStrength` to the prior. `judge.ts` and `integrations/llm-highlights.ts` tell the model to title in the speaker's words and list the banned headline words.
- `editing/clip-titles.ts`: `speechTitle` strips inline um/uh and emoji and skips filler or sloppy sentences.
- `trends/trend-caption.ts`: bait and unverifiable lines removed.
- `packages/clip-engine/src/caption-engine.ts`: `captionPages` breaks a caption page after clause punctuation (`.!?;,` and the Devanagari danda) or before a pause of 0.45 s or more once the page holds two words, as well as at the size limit. Rebuild `dist` after changing it.
- UI: `apps/web/src/components/PipelineStatus.tsx` no longer shows a red error or a pulsing step while a retry waits for the worker ("Waiting. It continues on its own."), and the header spinner shows only when the worker is online. `ClipCard.tsx` shows no placeholder dash when there is no score.

Tests: `apps/api/src/__tests__/clip-edges.test.ts` (new), `packages/clip-engine/src/__tests__/caption-pages.test.ts` (new), and updates to the `source-highlights`, `trend-captions` and `recording-units` tests.

## Measurements

Lex Fridman #408, rules picker, 12 clips, auto-captions plus real silences.

| Metric | Before (HEAD) | After |
|---|---|---|
| Sentence ends found | 1 of 2,974 lines | 507 |
| Clips ending mid-sentence | 100% | 0% |
| Clips ending on filler | not measurable (no sentence ends) | 0% |
| Clips opening on filler | 0% | 0% |
| Clips opening on a dependent clause | not measured | 8% |
| Mean flow score | 67.08 | 97.08 |
| Caption words off the clip clock | 100% | 0% |
| Sloppy titles | 0% | 0% |
| Mean clip length | 34.2 s | 38.6 s |

Test suites: `apps/api` 110 files and 899 tests pass, `tsc --noEmit` clean. `apps/web` 26 files and 99 tests pass, `tsc --noEmit` clean.

### How to rerun

```
cd apps/api
npx tsx scripts/edge-eval.ts <captions.json3> --silences <silencedetect.log> --list
```

`--src <root>` points the script at another copy of `src` (for example a `git archive HEAD` extract) to measure a baseline. Get the silences with `ffmpeg -i audio -af silencedetect=n=-35dB:d=0.3 -f null - 2> silences.log`. Keep any baseline copy outside `apps/api`, or vitest will pick up its tests.

## Still weak

- **Content judgement.** Rule ranks are flat (94 to 105 across every 10-minute stretch), so which moment is best is close to arbitrary without the judge model. The first 30 minutes of #408 got no clips. Turn on the cascade or LLM ranker in production and measure it with the same script.
- **Openings on auto-captions.** Pause-based sentences still open mid-clause ("Head that it forces you to not"). In production the top picks are refined against whisper words, which should fix most of this, but whisper is not installed on this machine, so a full clip job could not run here (no whisper model, no local S3).
- **Reframing.** Without the YuNet face model the crop falls back to the centre.
- **Filler removal inside a clip** is effectively a no-op today; only the edges are trimmed.
- **The judge never scores the visual track.**

## OpusClip comparison

Benchmarked read-only on the same episode.

- OpusClip shows a score out of 100 with Hook, Flow, Value and Trend grades, category tags and a scene breakdown. Its scores cluster between 83 and 99, so they rank little.
- Its clips run 45 s to 2 min, open on a hook title card and use 2 to 3 word karaoke captions with a coloured keyword.
- Its titles are generic AI copy ("Unlocking Mastery: The Power of In-Person Learning", with emoji), and several clips trail off on "All right. Yeah."
- Where OpusClip is ahead: the score and grade UI, longer story clips, a prompt box to ask for specific moments, and better moment judgement.
- Where we are ahead after this work: plain titles in the speaker's own words, no filler endings, captions paged by clause, and edges that land on sentence ends.
