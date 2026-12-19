# Execution log

What was built toward the engine plan (`docs/ENGINE_SOTA_PLAN.md`), newest first. Each entry says what changed,
how it was checked, and what is still open. The next steps are in `docs/NEXT_STEPS.md`.

## 2026-12-19: sound design that follows the edit, impact shake

Goal: edits that sound and move like a human editor made them. A human editor puts a sound on nearly every
thing that appears on screen; the engine only had five effects per clip, tied to pauses in speech.

- Three more recorded effects, CC0 from Kenney, pinned by SHA-256 in `Dockerfile.api` and listed in
  `THIRD_PARTY_NOTICES.md`: a real card swish replaces the synthesized whoosh, and two new effects, CASH
  (chip clink, for money amounts) and SWIPE (cards and graphics sliding in). Workspaces can still upload their
  own for each.
- `planSoundDesign` takes `events`: number cards (money clinks), emoji stickers and cutaways each get their own
  sound, timed to the picture and quiet enough to sit under speech. These may sit 0.9 s apart; speech-driven
  effects still keep 3 s apart. A punchy style now gets one more effect for each 4.5 s past 22 s, up to ten.
- `impactShakeFilter`: a punchy style shakes the picture for 0.32 s on each impact boom (the hook opener and
  loud moments), easing out. Applied before the zoom so its timing is the clip's own; captions stay still.
- Checked: engine and API tests (45 and 1021 pass), a real render in the Docker stack (boom at 0 s with a
  visible shake over the first 0.17 s, riser into the closing line, peaks at -2.4 dBFS).
- Open: the editor preview does not play effects; a talk clip without numbers, stickers or cutaways still
  gets few sounds.

## 2026-12-19: editor playback matches the export

The editor's playing preview showed the wide picture on black where the export draws a blurred, darkened copy
of the recording. The API now says when the frame is a wide picture (scale and focus) and the editor draws the
same picture over a blurred backdrop; the colour layer and the backdrop keep their last frame during a seek.
Checked by playing the clip in the browser. Production: `ba41133`.

## 2026-12-19: key-word accents, grey reveal, numbers on cards

From the study of 82 OpusClip AI Producer presets (`docs/research/opusclip-producer-styles-2026-12.md`):
five built-in styles (Serif accent, Glow keywords, Stacked statement, Grey reveal, One word), a key-word accent
(font, italic, size, glow, own line), the REVEAL animation, and numbers on cards. Reviewed; two regressions in
star-word sizing found and fixed. Production: `74849d9`.

## 2026-12-19: content strategy modes and "Ask for clips"

What changed:
- `apps/api/src/engines/discovery/strategy.ts`: modes BEST, TOPICS, STORIES, TEACHING, FUNNY. `parseAsk` reads a plain-English ask ("Find the ten funniest moments", "Extract every discussion about AI") into mode, count and subjects without a model. `strategyFit` scores a moment's words for a mode or subject (Unicode-aware, so Hindi subjects match).
- `RunStyleSchema.strategy` (shared) is stored on the recording. `pickForStrategy` (source-automation.ts) re-picks from the analysis's moments plus a steered scan of the whole transcript. It keeps only moments that fit, one per topic for "One per topic", and as many as asked. A model's category (FUNNY, STORY, TUTORIAL...) counts as a fit. When nothing fits, the usual best moments stand. Fitting clips say why: "Fits what you asked for: ...".
- `POST /api/v1/replays/:id/ask` makes new clips from a finished recording for a new ask, reusing the transcript (no new analysis hours). The web shows it as "Ask for clips" on the recording page, and as an optional "What to find" field when pasting a link.
- Speech-to-text loops ("very very very very very") are never clipped (`transcriptLoops`), and titles say a stutter once.

Tested live on the local Docker stack in the in-app browser, with a 55-minute Raj Shamani YouTube interview (local testing only, nothing published):
- default run: 3 clips;
- "Extract every discussion about AI and Nvidia": 4 new clips, each with the fit reason ("How do you compete with let's say an Nvidia?");
- "Funny moments": nothing in this interview fits, so it fell back to the best moments with no fit claim.
API 1036 and web 367 tests pass.

Found and not fixed:
- Local whisper (base) on Hinglish audio produces mixed scripts and loops.
- Titles and transcript quality need the hosted transcriber or a larger model.
- When an ask finds nothing that fits, the page does not yet say so.
- Architecture docs are in `docs/system/`.
