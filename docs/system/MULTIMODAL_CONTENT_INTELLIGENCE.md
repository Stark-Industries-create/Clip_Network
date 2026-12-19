# Multimodal content intelligence

Status: describes the code on branch `feat/engine-sota` as read on 2026-12-19. Anything marked
**Planned** does not exist in code yet.

## Purpose

Understanding is the step between ingestion and strategy. It reads a recording and produces a
**manifest**: timed words and sentences, speaker turns, pauses, loud moments, audience reactions, and a
ranked list of candidate moments, each with scores, a category and a plain reason. Strategy, editing and
learning all work from this manifest, so its accuracy sets the ceiling for everything after it.

"Multimodal" here means the signals come from more than the transcript: audio level and events, audience
signals (chat, viewer clips), and pictures. This document is honest that today the moment finder is
almost entirely **speech plus audio**; pictures are used later, at render time.

## What exists today

### Orchestration

- `createRecordingAnalyzer` (apps/api/src/engines/editing/recording-analysis.ts:644) runs the analysis
  for one recording or part. Its steps are timed (`stepTimer`, recording-analysis.ts:93) and its cost is
  stored on the row (`AnalysisCost`, recording-analysis.ts:43).
- `analyzeSource` (apps/api/src/engines/editing/source-automation.ts:730) is the worker entry: it runs
  or reuses an analysis, picks moments for the workspace, applies compliance and the strategy, and
  creates clips.

### Words and speakers

- Platform captions are used when they exist (`parseJson3Words`, recording-analysis.ts:268), with a wait
  window for YouTube captions (`shouldWaitForCaptions`, recording-analysis.ts:408).
- Otherwise speech is transcribed. `transcriptionRouteFor` (recording-analysis.ts:513) sends paid plans
  to a hosted API (`transcribeWithApi`, apps/api/src/integrations/hosted-transcription.ts:55) and Free to
  local whisper (`transcribeSpeech`, apps/api/src/engines/editing/speech-timing.ts:308). Hosted failure
  falls back to local whisper (recording-analysis.ts:746).
- Language is detected once per recording when the creator has not set it (`detectSpokenLanguage`,
  speech-timing.ts:280).
- Speaker labels per window (`diarizeCues`, speech-timing.ts:116, backed by
  apps/api/scripts/diarize.py).
- Candidate moments are re-transcribed with 20 s of context for exact sentence edges
  (`REFINE_CONTEXT_SEC`, recording-analysis.ts:41; `snapToSentences`, recording-analysis.ts:472).

### Audio signals

- One FFmpeg pass per 10-minute window reads pauses and RMS level (recording-analysis.ts:893-912,
  parsed by `readRecordingSignals`, apps/api/src/engines/editing/youtube-source.ts:154).
- Optional audio event detection for laughter, applause, cheering and screaming (`detectAudioEvents`,
  apps/api/src/engines/editing/audio-events.ts:62, backed by apps/api/scripts/audio-events.py; enabled by
  `audioEventsConfig`, audio-events.ts:24).

### Audience signals

- Live chat message counts per 10-second bucket (`ChatActivity` model, apps/api/prisma/schema.prisma:1134;
  counts only, no message text or names). Bursts are found with a z-score (`chatBursts`,
  apps/api/src/services/chat-activity.ts:55; `chatPeaksForRecording`, chat-activity.ts:75).
- Twitch viewer-made clips as peaks (`viewerClipPeaks`, apps/api/src/services/twitch-clips.ts:68;
  `twitchViewerClipPeaks`, twitch-clips.ts:176) through app credentials only.

### Finding and ranking moments

Three rankers exist, chosen by configuration:

1. **Rules.** `selectHighlights` (source-automation.ts:523) scans the transcript with a score function,
   pauses and peaks. `contentSpark` (apps/api/src/engines/editing/content-signal.ts:23) adds points for
   laughter, surprise, story and stakes words when `RULES_CONTENT_SIGNAL=on`.
2. **Single-call model ranking.** `rankWithLlm` (apps/api/src/integrations/llm-highlights.ts:183) returns
   picks with a hook score, sub-scores, a reason, a title and a category (`LlmPick`, llm-highlights.ts:31).
   Picks are bounded to 15-60 s (llm-highlights.ts:47-48).
3. **Discovery cascade** (`DISCOVERY_CASCADE=on`, `cascadeEnabled`,
   apps/api/src/engines/discovery/cascade.ts:48). `discoverHighlights` (cascade.ts:160) runs topic
   segments (`topicSegments`, topic-segments.ts:52), a wide candidate pool (`generateCandidates`,
   candidates.ts:105), a shortlist scored by a fast model against a 7-part rubric (`RUBRIC`,
   judge.ts:82), MMR diversity (`mmrSelect`, candidates.ts:227), a deep evaluation with a minute of
   context, and a pairwise tournament (`roundRobin`, judge.ts:255). Depth depends on plan tier
   (`DISCOVERY_TIERS`, cascade.ts:37).

Categories stored on each moment: FUNNY, REACTION, INSIGHT, STORY, HOT_TAKE, EMOTIONAL, TUTORIAL, GAMEPLAY,
ANNOUNCEMENT, OTHER (`Highlight.category`, schema.prisma:968).

### Context-preserving boundaries

- `extendForContext` (apps/api/src/engines/editing/clip-context.ts:73) moves edges back to the setup and
  forward to the end of the sentence, never into a neighbouring clip or across a long pause.
- `flowCheck` (clip-context.ts:126) scores whether a cut stands alone and says why; `withFlow`
  (clip-context.ts:153) folds that into the rank.
- `trimFillerEdges` (clip-context.ts:233) and `dropNearDuplicates` (clip-context.ts:297) clean edges and
  remove overlapping picks.

### Pictures

- Facecam detection (`detectFacecam`, apps/api/src/engines/editing/render-clip.ts:147) and speaker
  framing (apps/api/scripts/speaker-framing.py, called at render-clip.ts:1119) with the YuNet face model
  pinned by SHA-256 in Dockerfile.api:124-128. These run at **render** time, not during discovery.
- Logo checks for campaign rules (`detectLogos`, apps/api/src/integrations/logo-vision.ts:48, called from
  apps/api/src/engines/editing/media-plan.ts:182).
- Still and dead picture detection in the finished clip (`mapRetentionRisk`,
  packages/clip-engine/src/retention-risk.ts:62).

### Evaluation

- An offline evaluation harness over labelled cases (`runEvaluation`,
  apps/api/src/services/discovery-eval.ts:210) with formats PODCAST, JUST_CHATTING, GAMEPLAY,
  MULTI_SPEAKER, IRL, OTHER (discovery-eval.ts:15).

## Gaps

1. **Discovery does not look at the picture.** Scene times are parsed by `readRecordingSignals`, but the
   manifest built for picking passes `scenes: []` (recording-analysis.ts:1010 and :1043). Gameplay and
   visual moments are found only through audio peaks.
2. **The ask does not reach the model.** The content strategy (CONTENT_GENERATION_MODES.md) re-ranks after
   the model has picked; neither `rankWithLlm` nor `discoverHighlights` receives it, so a narrow ask
   ("every discussion about AI") cannot steer what the model looks for.
3. **No multilingual quality measurement.** Devanagari captions are handled in the caption engine, but
   discovery quality per language is not measured.
4. **Evaluation set is small and manual.** The harness exists; there is no regular run in CI or a
   dashboard trend.
5. **Speaker identity is per window.** Labels are not linked across windows, so "every time the guest
   speaks" is not answerable.

## Target design

One manifest with four aligned tracks on the recording's own clock:

- **Speech**: words, sentences, speakers (stable across the recording), language.
- **Audio**: level, pauses, events (laughter, applause), music presence.
- **Picture**: scene changes, faces and their positions, on-screen text, still or dead stretches.
- **Audience**: chat bursts, viewer clips, and (for posted clips) retention from analytics.

Rankers consume all four tracks. The strategy is an input to ranking, not only a re-sort afterwards.
Every score keeps a plain-language reason so a person can see why a moment was chosen.

## Phased plan

1. **Use scene changes already parsed (Planned).** Stop passing an empty `scenes` array; feed the parsed
   scene times into the manifest and `selectActionMoments` (source-automation.ts:400). Measure on the
   GAMEPLAY eval cases first.
2. **Pass the strategy to rankers (Planned).** Add the strategy to the prompt in `buildHighlightMessages`
   (llm-highlights.ts:99) and to `CascadeInput` (cascade.ts:107). The model is told to select moments
   only; it never writes or alters quotes.
3. **Stable speakers (Planned).** Link per-window diarization labels with voice embeddings so a speaker
   keeps one label for the whole recording.
4. **Sampled frame understanding (Planned).** At most one low-resolution frame every few seconds around
   candidate moments only, to keep cost bounded. Store on-screen text and a short description.
5. **Eval in CI (Planned).** Run `runEvaluation` on a fixed set per pull request touching discovery and
   publish the score trend.

## Risks and safeguards

- **Never invent or alter quotations.** Models select time ranges; the words shown in captions, titles
  and reasons come from the transcript. `usableModelTitle` and `isSloppyTitle` (clip-context.ts:197,
  :192) already reject generated-title clichés.
- **Cuts keep sentence boundaries.** `extendForContext` and `snapToSentences` must stay on every path,
  including strategy picks.
- **Cost.** Hosted transcription and model calls are metered per recording (`AnalysisCost`,
  `usdFor` in cascade.ts:66). New picture analysis must have a per-plan budget before it ships.
- **Privacy.** Chat stays counts only. Face data is used for framing and not stored as identity.
- **Model outage.** Every model step falls back to the rules ranker (`noteRankingFallback`,
  recording-analysis.ts:429); this must remain true for new steps.

## How we will measure it

- Eval harness: recall of labelled moments and boundary error in seconds, per format and language.
- Share of clips whose flow check says it opens with its setup and ends on a finished thought.
- Reviewer approve rate and reject reasons per ranker (rules, single model, cascade).
- Analysis cost per recording hour and realtime factor (`ChannelVideo.realtimeFactor`).
- Downstream: hook hold and average view percentage of posted clips by ranker (see
  CONTENT_ANALYTICS_AND_LEARNING.md).
