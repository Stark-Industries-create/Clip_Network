# Engine plan: picks and edits that beat the category

Started 2026-12-19 on branch `feat/engine-sota`. It follows docs/CLIP_ENGINE_PLAN.md (edges, hooks) and
docs/HIGHLIGHT_DISCOVERY_PLAN.md (the discovery cascade). The competitor research behind it is in
docs/research/clipping-competitors-2026-12.md.

## Why

Two complaints dominate reviews of OpusClip, Eklipse, Riverside and the rest: clips that cut off the setup or the
punchline, and picks that miss the moments viewers cared about. Twitch now ships free Auto Clips (chat activity,
vocal inflection, on-screen events), so "a decent clip with captions" is no longer worth paying for. The way to win
is better picks and better edits for streams specifically, using signals a podcast tool does not have, and learning
from how each creator's clips perform.

## What is built (all off by default, each behind its own switch)

| Step | What it does | Switch | Where |
| --- | --- | --- | --- |
| G | One length band (15 to 60 s) for the LLM prompt and for checking its picks; every ranking fallback is logged as `RANKING_FALLBACK` and kept in the analysis cost record | always on | `integrations/llm-highlights.ts`, `engines/editing/recording-analysis.ts` |
| A | Moments viewers clipped in a Twitch replay (Helix Get Clips: `vod_offset`, `duration`, `view_count`), clustered and weighed by views, feed the transcription plan, the cascade candidates and judge, the LLM transcript markers and the busiest-window choice for long recordings | `TWITCH_VIEWER_CLIPS=on` with `TWITCH_CLIENT_ID` and `TWITCH_CLIENT_SECRET` | `services/twitch-clips.ts` |
| D | The thumbnail frame comes from the clip's peak story beat (else its payoff, else 40% in), away from the first and last tenth | always on | `clip-engine/src/thumbnail.ts`, `render-clip.ts` |
| F | The rules ranker reads the words: laughter in the transcript, surprise, a story being told, concrete stakes (up to +12 on a base of 50) | `RULES_CONTENT_SIGNAL=on` | `engines/editing/content-signal.ts` |
| E | Jump-cut pauses are measured against the clip's own noise floor, so pauses under game audio or music are found; falls back to -35 dB when floor and speech are under 10 dB apart | `ADAPTIVE_SILENCE=on` | `clip-engine/src/silence-threshold.ts`, `media-plan.ts` |

G and D change behaviour as soon as they ship; A, F and E change nothing until switched on. Every failure in A gives
no viewer-clip peaks and one `TWITCH_VIEWER_CLIPS_UNAVAILABLE` warning; analysis goes on without them.

## How to turn them on

1. A: create a Twitch app at dev.twitch.tv (no user login or scope needed), set the three variables, and watch for
   `TWITCH_VIEWER_CLIPS_UNAVAILABLE` in the worker log. Compare a few Twitch recordings' picks with and without.
2. E: turn on for renders and look at gameplay clips: dead air should be gone and no word endings clipped.
3. F: needs a reviewed set to prove it helps (see "Measure" below). Until then, leave it off.

## Measure before trusting

The discovery eval (`services/discovery-eval.ts`, `discovery-weak-labels.ts`) scores recall, precision and
boundaries against labelled moments. Viewer clips (A) are also the cheapest source of labels for it: the moments
many viewers clipped in past broadcasts are human picks. Next step: a script that turns a channel's past viewer clips
into eval cases, then run the rules ranker with and without F and the cascade with and without A on those cases.

## Caption and graphics looks (added after the OpusClip AI Producer study)

A study of the 82 style presets in OpusClip AI Producer (docs/research/opusclip-producer-styles-2026-12.md) showed
mixed-type captions, words brightening as spoken and stat cards as the current look. Built from it, on by choosing
a style rather than by a switch: an accent word per caption (own font, italic, size, glow, own line), the REVEAL
animation, stat cards for numbers said, and five built-in styles (Serif accent, Glow keywords, Stacked statement,
Grey reveal, One word). Open gaps from that study are listed at the end of the research note.

## Next, in order

1. **Viewer clips as eval labels** (above). Small, and it unlocks honest measurement of everything else.
2. **Per-creator learning loop.** Post metrics already flow in (METRICS tasks). Rerank each creator's candidates by
   what their past clips held viewers on: hook type, length, content type. No competitor documents this.
3. **Cold open (hook-first).** Built (2026-12-20, opt-in `motion.coldOpen`). Kept for history: `planEditTimeline`,
   `mapTime` and `remapCues` assume parts in source order without repeats. It needs an explicit `coldOpen` prefix
   segment outside `parts`, its own caption timing, and the edit plan schema bumped to version 2. Nobody in the
   category does this.
4. **Stream layout detected once per recording.** Find the facecam rectangle and the HUD (kill feed, minimap, chat)
   once, then reuse that layout for every clip of the recording. Fixes the inconsistent-crop complaint Opus users
   file. Face-aware zoom (zooms centred on the face instead of the frame) belongs with this, since both need face
   boxes from frames.
5. **Hook and title variants for A/B tests** through Instagram Trial Reels and YouTube Test & Compare.
6. **Near-live clipping** from chat bursts and Kick chat webhooks while the stream runs, to match Twitch Auto Clips
   on speed.

## Deferred, and why

- Cold open and face-aware zoom: see 3 and 4. Both touch the render timeline or need face detection on frames, so
  they need renders to verify and are not safe to land unattended.
- Scene changes and gameplay moments beyond loudness: need a frame model (a shot detector at least); plan with 4.
- Non-English cue words: the hook, payoff and content regexes are English first. Laughter is matched across
  languages; the rest waits for the LLM ranker, which is language-neutral.
