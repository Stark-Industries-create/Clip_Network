# Highlight Discovery Engine: research and plan

*Written 2026-12-02. About 70 sources. Overall confidence: Medium.*

The research on long-video search and LLM judging is solid, and the prices come from official pages. There is no public benchmark for standalone clips cut from long talk content, so this plan starts by building our own.

Code references are function names with `file:line`, taken from the `worktree-ranking-phase0` branch (main plus the ranking work) as of 2026-12-02.

---

## Goal and priorities

Clip Network must be excellent at finding the best moments in a 1–4 hour recording before it gets good at predicting virality. The product priorities, in order:

1. Excellent highlight discovery.
2. Fast processing and reliable rendering.
3. Consistently good captions and framing.
4. Platform-specific editing.
5. Reliable publishing.
6. Affordable processing costs.
7. Simple onboarding.
8. A compelling free-to-paid path.

The proposal is a multi-stage funnel: scan → many candidates → shortlist → context-aware deep evaluation → final picks per destination → check of the rendered clip. Its seven-dimension rubric, the weighted score Q, and the funnel sizes (200–400 → 30–50 → 15–25 → 5–10 for 2 h) are treated as starting points to tune, not truths.

---

## Executive summary

1. **The pipeline already exists. The gaps are specific, not structural.**
   - Clip Network already runs a multi-signal scan: captions or Whisper, audio peaks and pauses, YouTube most-replayed.
   - An LLM ranks candidates over the transcript (`rankWithLlm`, `llm-highlights.ts:172`), with rules as the fallback (`selectHighlights`).
   - Boundaries are fixed with `extendForContext`, `padToPauses` and `withFlow` (`clip-context.ts`).
   - Per-workspace choice, Total Value ordering and post-render checks exist.
   - The weak points:
     - the model never sees before/after context per candidate;
     - only about 36 candidates exist for 2 h;
     - clip length is hard-capped at 10–60 s;
     - no story/payoff, shareability, audience or visual scores;
     - scene and visual signals are empty for recordings;
     - no laughter or chat signals;
     - word-overlap dedup only;
     - publishing limits are out of date;
     - rendered-clip QA is shallow.
2. **Search fails before judging does.**
   - On hour-scale video, 85% of failures are the right region never being found. A retrieve-then-judge hybrid beat a single video LLM 6.7× ([ExtremeWhenBench, 2026][ewb]).
   - So recall must come from cheap, dense signals over the whole recording. Expensive models should judge only a shortlist.
3. **A transcript-first cascade keeps the cost to cents per 2 h.**
   - A text pass over a whole 2 h transcript costs **$0.01–0.06** on a small model ([Gemini pricing][gpricing], [Claude pricing][cpricing]).
   - A video-LLM look at 20 shortlisted 60 s segments costs **about $0.07–0.14** ([Gemini video][gvideo]). The whole 2 h video costs $0.12–0.50.
   - ASR is $0.04–0.52 per 2 h hosted ([Groq][groq], [Deepgram][deepgram]), or hardware cost only when self-hosted.
   - Estimated total, all stages: **about $0.20–1.20 per 2 h recording** (inference from these prices, see §4).
4. **Rank with pairs at the top, not only rubric scores.**
   - Pairwise LLM ranking beats pointwise by more than 10 NDCG points ([PRP][prp]).
   - Pointwise rubric scores suffer position and option-order bias ([Shi et al.][shi], [Xu et al.][xu]).
   - So: rubric scores for recall and shortlisting, then a both-order pairwise tournament for the final top 10.
5. **Treat chat as a live-only signal.**
   - Twitch has no supported VOD chat replay API ([Twitch forum][twitchvod]). YouTube live chat closes when the stream ends ([YouTube API][ytchat]). Kick has a live webhook only ([Kick events][kick]).
   - Capture chat live for monitored channels. Pasted replays go without it.
6. **There is no evaluation set yet.**
   - No public benchmark covers standalone clips from long talk content, and none validates rubric weights (research gap).
   - Phase D0 builds a golden set and metrics. Every later phase must move those numbers before it ships.
7. **Coordinate before building.**
   - The shared checkout has another session's uncommitted replay / fast-pipeline work in the same functions: the refine block, the clip-creation loop, `readyClips` / `readyPosts`, the render caption block and the PIP layout.
   - That work and the ranking branch must land and be reconciled before discovery changes touch `recording-analysis.ts` or `source-automation.ts`.

---

## 1. What the research says

### 1.1 Long-recording discovery

- **Long videos are still hard for video LLMs.**
  - MomentSeeker (videos over 20 min) remains hard for long-video MLLMs, both in accuracy and in cost ([MomentSeeker, NeurIPS 2025][momentseeker]). **High**
  - LongVideoBench gains only come from more frames, and open models scale worse ([LongVideoBench][lvb]). **High**
- **Iterative search beats one big look.** VideoAgent searches frames step by step and reaches strong accuracy from about 8 frames; the iterative selection is what matters ([VideoAgent][videoagent]). **High**
- **Audio adds a modest amount.** UMT shows visual and audio help together, but optical flow could substitute for audio ([UMT][umt]). **Medium**
- **Summarization benchmarks are weak.** On TVSum/SumMe, random summaries match published methods, and how the video is segmented drives the score more than the importance model ([Otani et al.][otani]). **High**
- **Implication:** segment well, generate candidates densely and cheaply, and judge a shortlist. No ablation exists for talk-heavy content, so treat the transcript as dominant and verify on our own data (inference).

### 1.2 Judging clip quality with LLMs

- **Pairwise judging works but is biased.** LLM judges agree with humans about as well as humans agree with each other, but show position, verbosity and self-preference bias ([Zheng et al.][zheng]). **High**
- **Position bias is systematic.** Measure it by swapping the order ([Shi et al.][shi]). Rubric option order biases pointwise scores too ([Xu et al.][xu]). **High/Medium**
- **Pairwise ranks better.** Pairwise ranking beats pointwise by more than 10% NDCG@10 ([PRP][prp]). Setwise prompting cuts the number of calls ([Setwise][setwise]). **High/Medium**
- **Calibration and anchoring help.** Calibrate scores and anchor them to evidence ([RULERS][rulers], [quantile calibration][quantile]). **Medium**
- **Cascades save cost.** A cheap model first, then a stronger one only when needed ([FrugalGPT][frugal]). **High**
- **Fixed rubric weights:** no study validates hand-set weights. Start with the proposal's weights and let Phase 2 ranking learn them from outcomes.

### 1.3 Boundaries and standalone context

- **Topic segmentation can be cheap.** On lecture transcripts, cheap TextTiling roughly matches GPT-4o ([KONVENS 2025][konvens]). For long transcripts there is hierarchical segmentation ([TreeSeg][treeseg]). **Medium**
- **Setup and payoff.** UR-FUNNY takes the punchline as the sentence before laughter and the setup as everything back to the previous laugh ([UR-FUNNY][urfunny]). **High** This is a direct template: end after the reaction, start at the setup.
- **Implication:** give the judge ±30–60 s of transcript around each candidate. Ask it for the setup start and payoff end and whether the clip stands alone, then snap to sentence ends and pauses (inference).

### 1.4 Dedup and diversity

- Maximal Marginal Relevance (MMR) trades relevance against novelty, controlled by λ ([Carbonell & Goldstein][mmr]). **High**
- Run it over candidate transcript embeddings, with a cap per topic segment (inference).

### 1.5 Platforms (official guidance only)

- **YouTube Shorts:** up to 3 minutes; square or vertical required to count as a Short from 2025-12-08 ([YouTube Help][ytshorts]). **High**
- **Instagram Reels:** up to 3 minutes since January 2025 (press coverage of the announcement, [Deccan Herald][reels3]). Ranking favours original content over reposts ([TechCrunch][igoriginal]). **High/Medium**
- **TikTok:** the only official guidance is for ads: hook in the first 6 seconds, key message in the first 3, captions ([TikTok ads help][tiktokads]). **High, for ads only**
- **X:** no official creator guidance was found.
- **Folklore, not used:** "3-second rule", "71% retention", "50–60 s gets 22× views".

### 1.6 Competitors (vendor claims, unaudited)

- **OpusClip:** "visual, audio and sentiment cues"; its 0–99 score is built from hook, flow, value and trend ([OpusClip][opus]).
- **Vizard:** "speech, emotions, and pacing", avoids cutting mid-sentence ([Vizard][vizard]).
- **Twitch Auto Clips:** chat activity, vocal inflection and on-screen events, in beta ([Twitch, 2026-05-30][twitchauto]).
- None publishes accuracy data.

---

## 2. What the code does today (2 h recording)

| Stage | Today | Where |
|---|---|---|
| Transcript | YouTube captions first (waits up to 45 min); else Whisper in 120 s local / 600 s hosted windows; windows chosen by speech + loudness + replay | `recording-analysis.ts:443–639`, `planTranscriptionWindows :299` |
| Signals | RMS peaks (median + 9 dB), pauses, YouTube most-replayed above 0.7; **scenes always empty** for recordings | `:389`, `:523–541`, `:631` |
| First pass | Top windows give 2 rule-picked clips early (local Whisper only) | `first-pass.ts` |
| Candidates | LLM over 1,500-line parts gives about 35–60 picks, **10–60 s hard-coded**, hook ≥ 50, up to 36 kept (12 slots × pool 3); else rule windows | `llm-highlights.ts:90–184`, `picksToHighlights :197` |
| Refinement | ±20 s precise re-transcribe, sentence + pause snapping; **captioned recordings only, one at a time** | `:691–736` |
| Context | `extendForContext` (up to 20 s setup, 12 s payoff), `flowCheck` penalties; **no per-candidate context given to the model** | `clip-context.ts:23–141` |
| Scores | Model: hook, entertainment, information, emotion, context, audience. Computed: topic, campaign, duration. "value" and "trend" are **text only** | `scoring.ts:80`, `scoreHighlight` |
| Choose | Flow, length fit, compliance, weights, `dropNearDuplicates` (>40% overlap or >70% shared words), at most ceil(dur/600) = 12, Total Value order | `source-automation.ts:1033`, `clip-context.ts:174` |
| Render | Section download, framing (YuNet facecam / speaker tracking, render time only), per-clip caption re-transcription, ffmpeg, probe + decode check, logo check; 3 attempts, WIDE retry | `render-clip.ts:637–1077` |
| Rendered QA | `reviewCaptionTiming` (mid-sentence start or end) leads to NEEDS_REVIEW; no face, black-frame, loudness or caption-accuracy checks | `render-clip.ts:443`, `:1003` |
| Platforms | `PLATFORM_PUBLISHING_LIMITS`: Shorts 60 s, Reels 90 s, TikTok 600 s, X 140 s (**Shorts and Reels are out of date**); one 9:16 render for every destination | `integrations/publishing.ts:10` |
| Cost | Tokens and seconds recorded in `analysisCostJson`; **no dollar figure** | `recording-analysis.ts:36` |

**Other session's uncommitted work in the shared checkout:**
- paste-a-replay first run with segments (`replays.ts`, `clipBudget()`);
- draft moments from captions;
- parallel "fast refine" of the top ceil(dur/600)+1 candidates;
- caption seeding into the render cache;
- a strength sort that conflicts with Total Value;
- a PIP layout rework;
- an experimental vision crop decider (`crop_check.py`) whose benchmark **failed** (precision and recall 0.0, 6 harmful crops).

---

## 3. Target pipeline

```
Recording (1–4 h)
  │  A. Scan (existing + audio events + live chat when monitored + topic segments)
  ▼
Candidates 150–400   cheap: sentence windows anchored to topic segments, audio-event / replay / chat
  │                  peaks, LLM proposals (more slots), rule windows
  │  B. Shortlist: cheap pointwise rubric (small model), signal features, MMR + ≤2 per topic
  ▼
Shortlist 30–50
  │  C. Deep evaluation: ±60 s context per candidate → setup start, payoff end, standalone check,
  │     7-dimension evidence-anchored scores; optional video look (Gemini) on top 15–25
  ▼
Evaluated 15–25
  │  D. Pairwise tournament (both orders) for the top order; Total Value + per-destination fit
  ▼
Final 5–10 per workspace, ranked per destination
  │  E. Render → automated QA → auto-fix (re-frame WIDE, re-snap, recaption) or NEEDS_REVIEW
  ▼
Approval queue / autopilot → publish → metrics (ranking Phases 0–3)
```

- **Funnel sizes** scale with length and density: candidates ≈ 100/hour, capped at 400; shortlist ≈ max(15, 12/hour); deep evaluation ≈ max(10, 6/hour); final = the existing plan quota.
- **Quiet moments are kept.** Audio energy is one signal among several. A strong transcript score alone can carry a candidate through B.

**Rubric:** the proposal's Q = 0.20H + 0.20E + 0.15S + 0.15V + 0.10A + 0.10C + 0.10P, mapped onto `SCORE_DIMENSIONS`:

| Proposal | Dimension | Today |
|---|---|---|
| H Hook | `hook` | exists (model) |
| E Entertainment / emotion | `entertainment`, `emotion` (max of the two) | exist |
| S Story completeness | new `story` | missing; `flowCheck` covers edges only |
| V Shareability | new `shareability` | missing ("trend" is text only) |
| A Audience reaction | new `reaction` (laughter, chat, replay peaks + model) | missing |
| C Context clarity | `context` (model, blended with `flowCheck`) | exists |
| P Visual potential | new `visual` (video model, optional) | missing |

- **Payoff gate:** a clip with H ≥ 70 but S < 40 is capped below the median, so a strong opening with no payoff cannot outrank a complete story.
- Weights live in `DEFAULT_SCORE_WEIGHTS`. Phase 2 ranking learns them later.

---

## 4. Cost and speed budget (2 h recording; estimates from list prices)

| Stage | Choice | Est. cost | Est. time |
|---|---|---|---|
| ASR (no captions) | Groq whisper-large-v3-turbo ($0.04/h, 216× real time, no diarization) or self-hosted faster-whisper (GPU ~46× real time) | $0.08 or hardware | ~0.5–3 min |
| Audio events | YAMNet locally (3.7M params) or ElevenLabs Scribe audio tags if Scribe is the ASR ($0.20/h) | ~$0 | <1–2 min CPU (unbenchmarked) |
| Topic segments | Lexical cohesion (TextTiling-style) over cues | $0 | seconds |
| B. Shortlist | Small model, pointwise over ~300 candidates (≈60–100k tokens in) | $0.02–0.06 | ~30 s parallel |
| Embeddings / MMR | text-embedding-3-small or local bge-small | <$0.001 | seconds |
| C. Deep evaluation | 25 × (~2k tokens context + rubric) on a mid model | $0.05–0.30 | ~30–60 s parallel |
| C. Optional video look | Gemini 3.x Flash on 20 × 60 s, default res | $0.07–0.14 | ~1 min parallel |
| D. Tournament | Top 10, 45 pairs × 2 orders on a mid model | $0.05–0.40 | ~30 s parallel |
| E. Render QA | ffmpeg filters + YuNet + WER (local); optional 5-frame VLM check | <$0.002/clip | seconds per clip |
| **Total** | | **≈ $0.20–1.20** | analysis + ~2–3 min |

- **Plan tiers** (`SAAS_PLANS`) pick model tiers. FREE gets the cheap cascade, no video look and a smaller tournament. Paid tiers get everything.
- Every stage writes `$`, tokens and milliseconds into `AnalysisCost` (`recording-analysis.ts:36`).

---

## 5. Phased plan

Each phase is behind a flag, measured on the D0 golden set, and ships only if its target metric improves with no regression elsewhere. Code follows existing patterns:
- pure functions plus a small DB/IO wrapper (`clip-context.ts`, `clip-outcomes.ts`);
- env-configured providers (`llm-highlights.ts:20`);
- Python sidecars for local models (`detect-facecam.py`);
- vitest with SQLite via `prismaClientFor`;
- both Prisma schemas plus a Postgres migration.

### D0. Evaluation harness and golden set (first; Medium)

> **Status (2026-12-02): harness implemented; golden set not yet labelled.**
> - Metrics: `services/discovery-metrics.ts`.
> - Cases and runner: `services/discovery-eval.ts`, modes `CANDIDATES` and `CHOSEN`.
> - Weak labels from review history: `services/discovery-weak-labels.ts`.
> - CLI: `src/discovery-eval.ts` (`run`, `weak-labels`, `--baseline` exits 1 on any regression).
> - Labelling guide and format: `apps/api/eval/discovery/README.md`. Tests: `__tests__/discovery-eval.test.ts`.
> - **Still needed before D2:** label 25–40 recordings, fetch their manifests into `eval/discovery/data/`, and commit the first baseline reports.

- **Golden set:** 25–40 recordings across podcast, Just Chatting, gameplay and multi-speaker formats, 1–4 h each, in English plus Hindi/Nepali (the code already handles Devanagari).
  - **Labels:** 5–15 best moments per recording, with start/end, setup/payoff and "stands alone? y/n", from 2 labellers per recording plus agreement.
  - **Extra signal:** existing `ReviewEvent` approve/reject decisions and edited trims (`ClipVersion`) as weak labels.
- **Metrics** (pure `services/discovery-metrics.ts`):
  - recall@k of labelled moments (temporal IoU ≥ 0.5);
  - precision@k against labels;
  - start/end boundary error in seconds;
  - standalone rate;
  - duplicate rate (same topic / overlap);
  - judge–human agreement;
  - $/recording and wall time.
- **Runner:** `apps/api/scripts/discovery-eval/` runs the analyzer offline on cached audio and transcripts, writes a JSON report and compares with the last baseline.
- **Tests:** metric functions (IoU matching, recall@k, boundary error).
- **Baseline:** today's pipeline numbers, recorded before anything else changes.

> **Status of D1-D8 (2026-12-02).** D2-D8 are built behind switches and off by default. With nothing set, analysis, rendering and publishing behave as before, except for D6's corrected limits.
>
> | Phase | Status | Where | Switch |
> |---|---|---|---|
> | D1 | **Blocked**: needs the replay / fast-pipeline work committed in the shared checkout first | | |
> | D2 | Built | `engines/discovery/topic-segments.ts`, `candidates.ts` | `DISCOVERY_CASCADE=on` |
> | D3 | Built | `candidates.ts` (TF-IDF MMR), `judge.ts`; new score dimensions story, shareability, reaction, visual | same |
> | D4 | Built, except the optional Gemini video look | `judge.ts`, `cascade.ts` | same |
> | D5 | Built, with chat connectors (Twitch EventSub and Kick webhooks, signature-checked, counts only, `node dist/chat-subscribe.js`); YAMNet inference untested here; chat used for Twitch and Kick only | `audio-events.ts`, `scripts/audio-events.py`, `services/chat-activity.ts`, `services/chat-connectors.ts` | `AUDIO_EVENTS_ENABLED=true`, `TWITCH_EVENTSUB_SECRET`, Kick app webhook URL |
> | D6 | Built; length variants not built | limits in `integrations/publishing.ts`; posts only to destinations a clip fits | always on |
> | D7 | Built with auto-fix: black or silent edges of an automatic clip are trimmed and it renders again, once; other issues go to review | `engines/editing/clip-qa.ts`, wired in `render-clip.ts` | `CLIP_QA_ENABLED=true` |
> | D8 | Built | tiers and dollar cost in `cascade.ts`, `GET /api/v1/admin/analysis-costs` | `DISCOVERY_MODEL_PRICES` |
>
> Notes on the D2-D5 rows:
> - **D2:** shared analyses propose clips of 10 s to `DISCOVERY_MAX_CLIP_SEC` (default 90).
> - **D4:** both-order tournament; the payoff gate caps a strong hook with no story at 50.
> - **D5:** an EventSub / Kick webhook client that posts counts to `/api/v1/integrations/chat-activity` still has to be written.
>
> The eval runner has `--mode CASCADE`, to measure the cascade on the golden set before switching it on.

### D1. Land and reconcile the parallel work (prerequisite; Medium)

- Land the shared checkout's replay / fast-pipeline work and the ranking branch (Phases 0–3). Reconcile:
  - Total Value vs strength sort;
  - `clipBudget()` vs `ceil(dur/600)`;
  - the refine block;
  - migration ordering (20261214/15 are dated before 20261216+; rename them).
- Make fast refine (parallel, top-N) apply to Whisper-sourced recordings as well as captioned ones.
- **Exit:** a single branch passes all tests, and the D0 baseline is recorded on it.

### D2. Topic segments and wider candidate recall (High)

- **`engines/editing/topic-segments.ts`** (new): lexical-cohesion segmentation over cues (TextTiling-style, with depth scores at pause boundaries). An LLM fallback runs only when cohesion is flat. The output is segment spans in the manifest.
- **Candidate generation** (`recording-analysis.ts`, `llm-highlights.ts`):
  - sentence windows inside each segment, at the creator's length band;
  - windows around audio-event, replay and chat peaks;
  - LLM proposals with more slots (about 100/hour total).
  - Hold the full pool (150–400) as a `candidates.json` artifact in shared analysis storage, not DB rows.
- **Length:** remove the hard-coded 10–60 s and use the creator's / workspace length band, up to the destination maximum (≤180 s).
- **Tests:** segmentation on fixtures (known topic shifts), candidate counts scale with length, quiet high-transcript moments survive.
- **Metric:** recall@50 of labelled moments ≥ +15 points over baseline.

### D3. Shortlist: cheap rubric, MMR, per-topic cap (High)

- **`engines/editing/shortlist.ts`** (new):
  - **Scoring:** a small model scores each candidate on the 7 dimensions with evidence quotes. Rubric options are shuffled per call to blunt option-order bias.
  - **Signal features** are added in: reaction from laughter, chat and replay; pace; energy.
  - **Selection:** MMR on embeddings (λ ≈ 0.7), at most 2 per topic segment, plus a time-overlap rule.
- **`SCORE_DIMENSIONS`** gains `story`, `shareability`, `reaction` and `visual` (shared `scoring.ts`, web `lib/scoring.ts`, `ScoringProfile` schema accepts new keys). Phase 2 ranking picks them up automatically.
- **Replace** `dropNearDuplicates` word overlap with embedding similarity + MMR, keeping the overlap guard.
- **Tests:** MMR picks diverse items, topic cap, rubric parsing and shuffling, cost logging.
- **Metric:** duplicate rate ≤ 5%; recall@shortlist ≥ 90% of D2's recall@50.

### D4. Context-aware deep evaluation and tournament (High)

- **`integrations/llm-evaluate.ts`** (new): for each shortlisted candidate, send the model ±60 s of transcript with markers plus the signals. It returns:
  - setup start and payoff end (line numbers);
  - "stands alone?" with reasons;
  - the 7 scores with quoted evidence;
  - dead-air or needs-context flags.
- **Boundaries:** apply the returned bounds through `snapToSentences` and `padToPauses`, with `extendForContext` / `flowCheck` as a check.
- **Optional video look** (`MULTIMODAL_EVAL=gemini`): Gemini looks at the top 15–25 segments for `visual` and reaction evidence. Paid plans only.
- **Tournament:** a setwise or pairwise tournament over the top 10, both orders. The final order is wins plus the Q score. Apply the payoff gate.
- **Schema:** `Highlight.reasonsJson` holds the evidence. `Highlight.rankedBy` adds `CASCADE`.
- **Tests:**
  - parser with a fixed fake model;
  - boundary application;
  - payoff gate;
  - position-swap consistency computed and logged;
  - a provider failure falls back to D3 order.
- **Metric:** precision@10 +10 points; boundary error ≤ 2 s median; standalone rate ≥ 85%.

### D5. Audio events and live chat (Medium)

- **`scripts/audio-events.py`** (new sidecar, YAMNet): laughter, applause, cheering and screaming per 1 s, added to the analysis signals. When the ASR is ElevenLabs Scribe, use its audio-event tags instead.
- **Live chat** for monitored Twitch (EventSub `channel.chat.message`, needs the broadcaster's `channel:bot` grant) and Kick (`chat.message.sent` webhook):
  - stored as per-10-s counts (`ChatActivity` rows or a JSON artifact per stream);
  - z-scored against the channel baseline;
  - windows start about 30 s before a spike.
- **No VOD chat scraping:** there is no official API and the terms-of-service risk is real.
- **Tests:** event bucketing, z-score, peak windows.
- **Metric:** recall gain on gameplay / Just Chatting subsets.

### D6. Platform-specific ranking and editing (Medium)

- **Fix `PLATFORM_PUBLISHING_LIMITS`:** Shorts and Reels go to 180 s (verify Reels against Meta's API docs before shipping). Keep the vertical requirement.
- **Per-destination platform fit** in Total Value:
  - length fit to the destination;
  - TikTok: a payoff or hook in the first 3–6 s;
  - X: landscape allowed.
  - Pick the best clips per route rather than posting every clip to every route.
- **Length variants:** use the existing ClipVersion/format machinery to render a destination-specific trim or format when it beats the default (for example a 45 s cut for Shorts and a 75 s cut for TikTok).
- **Tests:** per-route selection, limit validation, variant creation.

### D7. Rendered-clip QA and auto-correction (Medium)

- **`engines/editing/clip-qa.ts`** (new), run after `produceClipMedia`:
  - ffmpeg `blackdetect`, `silencedetect`, `ebur128` (loudness target);
  - speaker visible: YuNet on 1 fps samples, face in at least X% of frames for talking layouts;
  - caption accuracy: WER of caption words against the precise transcript slice;
  - starts and ends at a pause or sentence end;
  - first frame has a face or text;
  - optional 5-frame VLM check (paid).
- **Auto-fix loop:**
  - reframe WIDE when the speaker is lost;
  - re-snap the boundary when it cuts mid-sentence;
  - recaption with the precise model when WER is above threshold.
  - Otherwise NEEDS_REVIEW with named reasons in `qualityIssue`.
- **Framing:** do not ship the vision crop decider until its benchmark passes. Its first runs failed.
- **Tests:** each detector on fixture videos (generated with ffmpeg), the fix-loop state machine.
- **Metric:** share of clips reaching review with a visible defect ≤ 2%.

### D8. Cost, speed and plan tiers (Small–Medium)

- **Cost tracking:** `AnalysisCost` gains `usd` per stage, and `realtimeFactor` is already there. Add an admin view of $/recording and minutes per recording-hour.
- **Plan tiers:** FREE uses the cheap cascade and skips the video look and full tournament. STARTER and above get everything.
- **Hosted ASR:** offer Groq turbo for speed and cost, with diarization from the existing pass.
- **Tests:** cost arithmetic, tier selection.

### Later: performance learning

- Ranking Phases 0–3 (already built) learn from real outcomes once D0–D4 make the candidates good.
- The new dimensions feed `RankingWeights` with no extra work.

---

## 6. How this serves the other priorities

- **Fast processing:**
  - draft moments and first pass give early clips;
  - parallel refine for all recordings (D1);
  - parallel stage calls (D3/D4);
  - Groq ASR option (D8).
- **Reliable rendering:** QA and auto-fix (D7) on top of the existing 3 attempts, WIDE retry and decode check.
- **Captions and framing:** caption WER check and recaption (D7); speaker-visible check before any automatic crop changes.
- **Platform-specific editing:** D6.
- **Publishing reliability:** already strong (5 attempts, reconcile, stale release). D6 removes out-of-date limit failures.
- **Affordable costs:** cascade plus tiers (D8), about $0.20–1.20 per 2 h at list prices.
- **Onboarding and free-to-paid:**
  - The replay-first flow (other session) shows the top clip fast.
  - Better discovery makes that first clip the "aha".
  - FREE gets the cheap cascade (same candidates, fewer judge passes). The upgrade pitch is "deeper evaluation + per-platform versions", not hiding clips.
  - Measure with the existing ConversionEvent and retention report.

---

## 7. Risks

| Risk | Likelihood | Impact | Mitigation |
|---|---|---|---|
| Merge collisions with the uncommitted replay / fast-pipeline work | High | High | D1 first; nothing in `recording-analysis.ts` / `source-automation.ts` before it lands |
| No ground truth, so "better" is opinion | High | High | D0 golden set + metrics gate every phase |
| LLM judge bias (position, verbosity), unstable scores | Medium | Medium | Shuffled rubric options, both-order pairs, evidence quotes, temperature 0, logged agreement |
| Cost creep from more candidates and judges | Medium | Medium | Cascade, per-tier models, $ logged per stage, budget alarms |
| Latency regressions on 4 h recordings | Medium | Medium | Stage calls in parallel, cap funnel sizes, first pass / draft moments unchanged |
| Chat needs broadcaster grants and is live-only | High | Low | Optional signal; never required for discovery |
| Provider and model churn (names and prices changing; some double on 2027-01-01) | High | Low | Env-configured providers, cost table checked quarterly |
| Visual crop decisions harm clips | Medium | High | Crop decider stays off until its benchmark passes |
| Non-English (Hindi/Nepali) quality | Medium | Medium | Golden set includes them; lexical segmentation fallback per language |

---

## 8. Complexity

| Phase | Size | Rough effort |
|---|---|---|
| D0 | Medium | 3–5 days + labelling time |
| D1 | Medium | 2–4 days |
| D2 | High | 1–1.5 weeks |
| D3 | High | 1 week |
| D4 | High | 1–1.5 weeks |
| D5 | Medium | 1 week (chat needs app review / grants) |
| D6 | Medium | 4–6 days |
| D7 | Medium | 1 week |
| D8 | Small–Medium | 2–3 days |

**Order:** D0 → D1 → D2 → D3 → D4 is the discovery milestone. D7 and D6 next. D5 and D8 run alongside.

---

## Sources

[ewb]: https://arxiv.org/abs/2606.12300
[momentseeker]: https://arxiv.org/abs/2502.12558
[lvb]: https://arxiv.org/abs/2407.15754
[videoagent]: https://arxiv.org/abs/2403.10517
[umt]: https://arxiv.org/abs/2203.12745
[otani]: https://arxiv.org/abs/1903.11328
[qvh]: https://arxiv.org/abs/2107.09609v2
[univtg]: https://arxiv.org/abs/2307.16715
[zheng]: https://arxiv.org/abs/2306.05685
[shi]: https://arxiv.org/html/2406.07791v9
[xu]: https://arxiv.org/html/2602.02219
[prp]: https://arxiv.org/abs/2306.17563
[setwise]: https://arxiv.org/pdf/2310.09497v1.pdf
[rulers]: https://arxiv.org/html/2601.08654
[quantile]: https://arxiv.org/pdf/2611.00447
[frugal]: https://arxiv.org/abs/2305.05176
[konvens]: https://fis.uni-bamberg.de/handle/uniba/114487
[treeseg]: https://arxiv.org/abs/2407.12028
[urfunny]: https://aclanthology.org/D19-1211/
[mmr]: https://www.cs.cmu.edu/~jgc/publication/MMR_DiversityBased_Reranking_SIGIR_1998.pdf
[fu]: https://aclanthology.org/D17-1102/
[lightor]: https://www.microsoft.com/en-us/research/uploads/prod/2020/02/icde20lightor.pdf
[gillick]: https://www.isca-archive.org/interspeech_2021/gillick21_interspeech.html
[ytshorts]: https://support.google.com/youtube/answer/15424877?hl=en
[reels3]: https://www.deccanherald.com/technology/instagram-extends-reels-duration-from-90-seconds-to-3-minutes-3363553
[igoriginal]: https://techcrunch.com/2022/04/20/instagram-ranking-system-recommend-original-content/
[tiktokads]: https://ads.tiktok.com/help/article/creative-best-practices
[opus]: https://help.opus.pro/docs/article/virality-score
[vizard]: https://vizard.ai/tools/ai-highlights
[twitchauto]: https://blog.twitch.com/en/2026/05/30/everything-we-announced-at-twitchcon-rotterdam-2026/
[gpricing]: https://aistudio.google.com/docs/pricing
[gvideo]: https://aistudio.google.com/docs/video-understanding
[gres]: https://aistudio.google.com/docs/media-resolution
[cpricing]: https://platform.claude.com/docs/en/about-claude/pricing
[openai]: https://developers.openai.com/api/docs/pricing
[groq]: https://console.groq.com/docs/speech-to-text
[deepgram]: https://deepgram.com/pricing
[assembly]: https://www.assemblyai.com/pricing
[eleven]: https://elevenlabs.io/pricing/api
[fasterwhisper]: https://github.com/SYSTRAN/faster-whisper
[yamnet]: https://huggingface.co/qualcomm/YamNet
[blazeface]: https://developers.google.com/edge/mediapipe/solutions/vision/face_detector
[ffmpeg]: https://ffmpeg.org/ffmpeg-filters.html
[twitchchat]: https://dev.twitch.tv/docs/chat/
[twitchvod]: https://discuss.dev.twitch.tv/t/vod-chat-for-helix/33269
[kick]: https://docs.kick.com/events/event-types
[ytchat]: https://developers.google.com/youtube/v3/live/docs/liveChatMessages/list

**Long-video discovery:**
- [ExtremeWhenBench (2026)][ewb]
- [MomentSeeker][momentseeker]
- [LongVideoBench][lvb]
- [VideoAgent][videoagent]
- [UMT][umt]
- [Otani et al.][otani]
- [QVHighlights][qvh]
- [UniVTG][univtg]

**Judging:**
- [Zheng et al.][zheng]
- [Shi et al.][shi]
- [Xu et al.][xu]
- [PRP][prp]
- [Setwise][setwise]
- [RULERS][rulers]
- [Quantile calibration][quantile]
- [FrugalGPT][frugal]

**Boundaries and diversity:**
- [KONVENS 2025][konvens]
- [TreeSeg][treeseg]
- [UR-FUNNY][urfunny]
- [MMR][mmr]

**Streams:**
- [Fu et al. 2017][fu]
- [Lightor][lightor]
- [Gillick et al. (laughter)][gillick]
- [Twitch chat][twitchchat]
- [Twitch VOD chat thread][twitchvod]
- [Kick events][kick]
- [YouTube live chat][ytchat]

**Platforms:**
- [YouTube Shorts length][ytshorts]
- [Reels 3 min][reels3]
- [Instagram originality][igoriginal]
- [TikTok creative (ads)][tiktokads]

**Competitors:**
- [OpusClip][opus]
- [Vizard][vizard]
- [Twitch Auto Clips][twitchauto]

**Costs:**
- [Gemini pricing][gpricing]
- [Gemini video][gvideo]
- [Gemini media resolution][gres]
- [Claude pricing][cpricing]
- [OpenAI pricing][openai]
- [Groq][groq]
- [Deepgram][deepgram]
- [AssemblyAI][assembly]
- [ElevenLabs][eleven]
- [faster-whisper][fasterwhisper]
- [YAMNet][yamnet]
- [BlazeFace][blazeface]
- [FFmpeg filters][ffmpeg]

---

## Methodology

- **Research tracks:** three run in parallel.
  - Detection methods, judging, boundaries, platforms and competitors.
  - Costs, models and QA tooling, from official pricing and docs pages.
  - A code map of the worktree and of the shared checkout's uncommitted work.
- **Sources:** about 60 searches and deep reads; about 70 unique sources.
- **Abstracts:** many paper figures come from abstracts and were not checked in the full text.
- **Prices:** official pages read on 2026-12-01, which showed no "last updated" dates. Some Gemini Flash prices change on 2027-01-01.
- **Estimates:** cost totals and stage times are arithmetic from list prices, labelled as estimates.
- **Injected instructions:** no source contained text aimed at the agent.
