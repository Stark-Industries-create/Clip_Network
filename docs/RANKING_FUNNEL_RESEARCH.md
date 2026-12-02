# Ranking funnel research: a Meta-style retrieval → ranking → value pipeline for Clip Network

*Written 2026-12-01. About 60 sources. Overall confidence: Medium. Meta's systems and the platform APIs are well documented. The claims that vendor "virality scores" work, and the data thresholds for per-creator learning, are not.*

Code references are function names plus `file:line`. Line numbers come from the working tree on `feat/m8-fast-pipeline` on 2026-12-01, and the engine files listed are identical on `main`. Schema line numbers come from `main` after the Prisma 7 upgrade.

---

## Executive summary

1. **The Meta analogy works for the shape of the pipeline, not its scale.**
   - Meta's Andromeda narrows "tens of millions" of ads to "a few thousand" ([Meta Engineering, 2024-12-02][andromeda]).
   - A Clip Network recording produces tens of candidate windows, and a creator publishes tens of clips a month.
   - What carries over: a cheap recall stage, a learned value stage, an explicit value formula with penalties, and deliberate exploration. What does not carry over: anything that needs a large model or a per-user sequence.
2. **Clip Network already has stages 1 and 3 in rough form.**
   - Retrieval: `planTranscriptionWindows`, `selectHighlights`, the LLM picks in `llm-highlights.ts`, and `selectActionMoments`.
   - A weighted score: `scoreHighlight` and `weightedScore`.
   - Pre-filtering on campaign and creator constraints.
   - Within a recording, render order already follows the score, because `createdAt` is offset by score (`source-automation.ts:813`).
   - What is missing is the **feedback loop**: nothing reads `PostMetricSnapshot` back into scoring.
3. **Today's outcome data cannot support the proposal's stage 2.**
   - `PostMetricSnapshot` stores views, likes, comments and shares.
   - Watch time is only filled for Facebook. `completionRatePct` is always 0 for live posts. YouTube shares are hard-coded to 0.
   - There are no saves, no hook-hold and no retention data. Hook hold and watch percentage are available from YouTube Analytics, Instagram and X, but need new scopes and fields (§5).
   - **Measurement has to come first.**
4. **Per-creator data is small, so learned weights should be shrunk, not switched on.**
   - The textbook structure is partial pooling, global → workspace → creator, with credibility weight Z = n/(n+K) ([SOA][soa], [Bühlmann][buhlmann]).
   - No public source gives a "posts needed before learned weights beat rules" number for noisy engagement data. The nearest data point is GroupLens: about 4 explicit ratings ([GroupLens][grouplens]), which does not transfer to view counts.
   - Treat the threshold as something to measure in shadow mode.
5. **Use Thompson sampling with logged propensities, not a fixed 10–15% slot.**
   - No source supports a typical 10–15% exploration budget. The one documented production system used ε = 33% ([Microsoft Decision Service][msds]).
   - Thompson sampling holds up under the 24–72 h delayed rewards Clip Network has ([Chapelle & Li 2011][chapelle]; [Wu & Wager 2022][wuwager]).
   - Logging the selection probability makes offline evaluation possible later ([Dudík et al.][dudik]).
6. **The proposal's suggested storage needs correcting.**
   - Campaign pre-filtering belongs in `packages/shared/src/campaigns.ts`, not `packages/clip-engine`, which only builds FFmpeg renders.
   - Creative DNA belongs on `Highlight` (before render) and `ClipVersion` (as published). `ClipDraft` is the editor's unsaved draft.
   - JSON columns in this codebase are `String`. Name the new one `creativeSignalsJson` to match.

---

## 1. What is publicly known about Meta's ad delivery stack

### 1.1 Andromeda (retrieval)

- **Purpose.** Andromeda is the first stage of delivery. It narrows "tens of millions" of candidate ads to "a few thousand" for later ranking ([Meta Engineering, 2024-12-02][andromeda]). **High**
- **How it works.**
  - Runs on NVIDIA Grace Hopper (with MTIA mentioned), with precomputed ad embeddings in local memory.
  - Uses a multi-layer hierarchical index trained jointly with the retrieval model. Meta says this beats two-tower and approximate nearest-neighbour retrieval.
  - Results claimed at launch: **+6% recall and +8% ad quality on selected segments**, 10,000× model capacity, and over 3× end-to-end QPS ([same post][andromeda]). **High**
- **Diversity.** The launch post names a future autoregressive loss intended to produce more diverse candidates: "Increased ad diversity can improve people's experience with ads" ([same post][andromeda]). This is the only Meta statement on diversity in ad retrieval that we found. **High**
- **2026 follow-up.**
  - A GPU co-design post claims **+2.4% Facebook conversions since 2025**, a retrieval mixture-of-experts using about 300× fewer FLOPs, and over 1B ads/s in production ([Meta Engineering, 2026-10-28][andromeda2]). **High**
  - The post also cites a separate figure of more than 10B ads/s on a single GH200. That is model inference on one chip, not the production figure, so do not quote the two interchangeably.

### 1.2 GEM (Generative Ads Recommendation Model)

- **Launch.**
  - Meta calls GEM the "central brain" of ads ranking. It is built on Wukong and InterFormer.
  - Claimed: **+5% ad conversions on Instagram and +3% on Facebook Feed in Q2 2025** ([Meta Engineering, 2025-11-10][gem]). **High**
  - Knowledge reaches smaller vertical models through distillation (a "Student Adapter"), representation learning and parameter sharing. Meta claims this is 2× as effective as standard distillation ([same post][gem]). **High**
- **Sequence-modelling follow-up.** Claims cumulative **+6% Instagram conversions, +3% Facebook conversions and +3.5% Facebook ad clicks**, with log-linear scaling against compute ([Meta Engineering, 2026-08-05][gemseq]). **High**
- **October 2026 figures.** A later Meta post reportedly claims an 18.9% conversion lift and a 12% CTR lift, with no baseline given, and a new "Kunlun" architecture. We only saw this through [PPC Land, 2026-10-14][ppcland]. **Medium; Meta's original not read.**
- **Lattice.**
  - The earlier unified model architecture ([Meta AI, 2023-05-11][lattice]) is described in [arXiv 2512.09200][latticepaper].
  - Meta for Business attributes almost +12% ad quality and up to +6% conversions to it ([Meta, 2025-03-27][metabiz]). **High**
- **HSTU / generative recommenders.**
  - The paper is "Actions Speak Louder than Words" ([arXiv 2402.17152][hstu], ICML 2024). It claims up to 65.8% NDCG over baselines and +12.4% in online A/B tests at 1.5 trillion parameters. **High**
  - **None of the Meta ads posts we read explicitly says HSTU is used in ads production**, so do not equate "GEM" with "HSTU".

### 1.3 Total Value auction

- **What Meta's auction page says.** The auction "looks at a number of factors", not just the highest bid. Estimated action rates and ad quality "measure ad relevance". Ad quality partly comes from "assessments of low-quality attributes in the ad" ([Meta ad auction page][auction]). **High**
- **The formula.**
  - The commonly quoted form is **Total Value = Advertiser Bid × Estimated Action Rate + User Value (ad quality)**.
  - We found it only in reproductions of older Meta material, such as a [bid-strategy PDF][bidpdf]. That PDF lists negative feedback, post-click experience and **ad repetition** as parts of user value.
  - Other secondary sources write it as Bid × EAR × Quality. **The exact current wording is unverified (Medium/Low).**
- **Implication for Clip Network.** Our "Total Value" is a design choice inspired by Meta's, not a copy of a known formula. Choose its terms on their merits (§7.3).

### 1.4 What changed for advertisers (Andromeda era)

- **Meta's own position.** Meta says the focus has shifted "from niche targeting to creative diversification" ([Meta for Business, 2025-04-22][creativediv]). **High** This is the primary source behind "creative is the new targeting".
- **Near-duplicate creatives.**
  - The claim is that Meta treats near-duplicate creatives as one ad. Practitioners call this "Entity IDs", and some quote a ~60% similarity threshold ([Silverback][silverback], [nikhil.pro][nikhil]).
  - **Meta has not confirmed it.** A Meta spokesperson declined to describe "how our ranking models represent individual creative assets" ([Marketing Brew, 2026-09-28][mbrew]).
  - Confidence: **Low**, except the spokesperson quote.
- **Faster creative fatigue.** Practitioners report that Andromeda wears out creative faster, and that too many creatives for the budget slows learning ([AdExchanger, 2026-01-28][adexchanger]). **Medium, opinion**
- **Fatigue and frequency.** No Meta engineering source on ads ranking describes fatigue or frequency modelling. The closest Meta analogue is Instagram notification ranking, which multiplies relevance by a diversity demotion factor between 0 and 1 ([InfoQ, 2025-09][infoq]). **Medium**

**Takeaway.** The lessons that transfer are structural:
- A cheap high-recall stage, then a learned ranker, then a value formula.
- Penalise near-duplicate creative and repetition.
- Creative diversity is itself a signal.

Meta's scale-driven machinery (hierarchical indices, GPU co-design, distillation) does not transfer.

---

## 2. How short-form clipping products rank clips

| Product | What it says it scores | Evidence it predicts performance |
|---|---|---|
| OpusClip | Virality score 0–99 from Hook, Flow, Value and Trend; ClipAnything also checks prompt match ([help centre][opushelp]) | None published. Help text is hedged ("suggest a greater chance"). The blog claims training on "hundreds of thousands of (clip, performance) pairs" ([Opus blog][opusblog], **Low**). A reviewer says scores only rank clips within the same source video, and users report low-scored clips beating high-scored ones ([review][marc], **Medium**) |
| Klap | 0–100; claims clips above 80 are "statistically much more likely" to perform ([Klap][klap]) | No method published. **Low** |
| Vizard | Multi-dimensional score in model v2 ([Vizard][vizard]) | Weights not public. **Medium** |
| Descript | No virality score; clip finding is driven by a prompt ([Descript][descript]) | — |
| Eklipse | Game events, audio spikes and chat velocity; Just Chatting content falls back to chat and audio ([Eklipse][eklipse]) | Vendor claim only. **Medium** |
| Twitch Auto Clips (2026-05-30) | "Chat activity, vocal inflection, and on-screen events" ([Twitch blog][twitch]) | Reports that 85% of tester streams produced a shareable clip. That measures clip production, not performance. **High** |
| Submagic, Munch, Medal, StreamLadder | No technical documentation found | — |

**We found no public evidence that any vendor's virality score predicts real views or retention.** (High confidence that none was found.) Clip Network's `Highlight.reasonsJson` already uses the same hook/flow/value/trend headline grades (see the schema comment), so we are at parity with the market leader's public description. The differentiator would be a score **validated against each creator's own outcomes**, which no competitor publishes.

**Academic work on highlight signals:**
- **Fu et al., EMNLP 2017.** On 321 League of Legends esports videos, F-scores on the English and Chinese sets were: chat alone 43.2 / 39.7, video alone 72.2 / 69.2, chat plus video 74.7 / 70.0 ([arXiv 1707.08559][fu]). **High** Chat velocity is a useful *added* signal but weak on its own.
- **Lightor (ICDE 2020).** Estimates highlight positions from timestamped chat, then refines them from viewer interaction. It claims 123× fewer training examples than a deep baseline ([arXiv 1910.12201][lightor]). **High**
- **Practitioner recipe for chat spikes.** Count messages per 10 s window, flag windows several times above the channel's own baseline, and start the clip about 30 s before the spike, because chat reacts late ([OpusClip][opuschat]). **Medium, single source**
- **YouTube "Most replayed".** Segment values are relative to the peak segment. The ~50K-view threshold is folklore from scraper documentation, and the graph is not shown on Shorts ([MacRumors][macrumors], [vidIQ][vidiq]). **Medium; the threshold is Low** Clip Network already uses this via yt-dlp `%(heatmap)j` (`recording-analysis.ts:451`, peaks above 0.7 at `:467-471`).

---

## 3. Cold start: how much data before learned weights beat rules

| Evidence | Finding | Confidence |
|---|---|---|
| GroupLens (MovieLens) | Personalized algorithms needed 2–3 ratings to beat a global average and at least 4 to beat a user-adjusted average. Item-item CF needed 13 or more and was still worse at 19 ([GroupLens][grouplens]) | Medium. Explicit ratings, not noisy view counts. Do not transfer the number |
| Credibility theory / empirical Bayes | Weight on the entity's own estimate Z = n/(n+K), with K = within-entity variance ÷ between-entity variance, estimated from data ([SOA][soa], [Bühlmann][buhlmann]) | High |
| Stratified K | One pooled K can be badly wrong across size strata. In one case Z was 0.16 with the pooled K and 0.85 with the stratum's own K ([arXiv 2606.08692][stratk]) | Low, single preprint |
| Multilevel models | Stay usable with 1–2 observations per group when there are many groups. With 459 groups, estimates held up even when 90% of groups had one observation. Group-level variance is what suffers when there are few groups ([PMC3706628][pmc], [Gelman][gelman]) | High |
| A/B arithmetic | n ≈ 16σ²/δ² per arm. Detecting a 10% relative lift on a 5% rate needs about 30K per arm ([arXiv 2305.16459][abss], [Evan Miller][evanmiller]) | High (the arithmetic is ours) |

**Inference (not sourced):**

- **No per-creator switch-over point.** A creator with 20–60 posted clips will never support significance tests on individual weights. Do not build a hard "switch to learned weights at N posts" gate.
- **Blend instead.** Effective weight = Z·creator + (1−Z)·parent, where parent is the workspace level, whose own parent is the global level. With noisy view-based outcomes, K is probably tens of clips, so creator-level weights stay mostly prior-driven for the first month or two of posting.
- **Pool across creators at the global level.** That is where the statistical power is: thousands of posts give enough data to learn which **dimensions** matter at all. Per-creator learning should only adjust them.
- **Learn per-destination (platform) effects globally and per workspace only.** Creator × destination cells will almost always be too small.
- **Measure K from data and recompute it in the weight-update job.** Validate in shadow mode (§7, Phase 2) before letting learned weights move anything.

---

## 4. Exploration strategies

- **Thompson sampling (TS) is competitive and robust.**
  - Chapelle & Li found TS highly competitive with UCB and ε-greedy on simulations, Yahoo news and display ads ([NIPS 2011][chapelle]). **High**
  - Their delay experiments are widely cited as showing TS copes better than UCB when updates are delayed or batched ([Wu & Wager 2022][wuwager]). **Medium** We could not read the paper's delay tables.
- **Delayed rewards.** Wu & Wager found TS matches or beats algorithms designed specifically for delayed feedback ([arXiv 2202.12431][wuwager]). In display ads, conversion delays run hours to days ([arXiv 1807.02089][delayads]). **Medium-High** Clip Network's rewards arrive at 24 h and 72 h (`post-metrics.ts:19-30`), so batched posterior updates fit.
- **Contextual bandits.**
  - LinUCB gave a 12.5% click lift over a context-free bandit on 33M Yahoo events, measured with offline replay on uniformly random logs ([Li et al. 2010][linucb]). **High**
  - The advantage grew when data was scarcer, which is our regime.
- **Non-stationarity.** Creators and platform algorithms drift. Use discounted or sliding-window posteriors ([Garivier & Moulines][garivier], [discounted TS][dts]). Russo et al. note no algorithm can make regret vanish under drift ([TS tutorial §6.3][russo]). **High/Medium**
- **Exploration budget.**
  - **No sourced norm exists for "10–15%".**
  - Microsoft's Decision Service on MSN used ε-greedy at **33%** with a 10-minute join window and logged (context, action, reward, probability) for every decision ([arXiv 1606.03966][msds]). **High, single source**
  - Azure Personalizer warned that 0% exploration stagnates ([MS Learn][azp]).
  - Recent work argues the rate should be optimised, and that batch size changes the optimal rate ([arXiv 2506.03324][optexp]). **Medium**
- **Offline policy evaluation.** IPS and doubly robust estimators need **logged propensities**; small propensities blow up variance ([Dudík et al. 2011][dudik], [UW notes][uwope]). **High** A deterministic top-k ranker logs no usable propensities, so randomisation and propensity logging must ship *with* exploration, not after it.

**Where exploration helps in Clip Network.** It only matters where it changes what reaches an audience:
- which clips get made under the plan's clip limit (`chooseForWorkspace`)
- which posts take the limited daily slots (`Campaign.maxPostsPerDay`, enforced at `publish-clip.ts:203`)
- for auto-publish workspaces, which clips publish

Exploring in **render order** only changes latency. Exploring in the **review queue order** changes what a human sees first, and is cheap and harmless.

---

## 5. Metrics the platforms actually expose

| | YouTube Shorts | TikTok | Instagram Reels | X |
|---|---|---|---|---|
| **Today's fetcher** (`integrations/post-metrics.ts:87-114`) | Data API `statistics`: views, likes, comments; **shares hard-coded 0** | Display API `video/query`: counts | Graph insights: views, likes, comments, shares | `public_metrics` |
| **Views / reach** | `views` (from 2025-03-31 counts every start *or replay*); `engagedViews` keeps the old definition ([revision history][ytrev]) | `view_count` ([video object][ttobj]) | `views` (replaced `plays` on 2025-04-21), `reach` (estimated) ([IG insights][iginsights], [v22][igv22]) | `impression_count`; media `view_count` ([X metrics][xmetrics]) |
| **Hook hold** | Derivable from the retention curve: `audienceWatchRatio` by `elapsedVideoTimeRatio`, one video per request ([channel reports][ytreports]) | Not in Display API; Business API retention unverified | `reels_skip_rate` is the closest proxy ("in development", estimated) | Rough proxy from `playback_0` vs `playback_25` |
| **Watch %** | `averageViewPercentage`, `averageViewDuration` ([metrics][ytmetrics]) | Business API only: `full_video_watched_rate`, `average_time_watched` (third-party docs, **unverified**: [Adverity][adverity]) | `ig_reels_avg_watch_time` ÷ duration | Quartile funnel `playback_0/25/50/75/100_count` (owner only) |
| **Shares** | `shares` (Analytics API) | `share_count` | `shares` | retweets + quotes |
| **Comments** | yes | yes | yes | `reply_count` |
| **Saves** | **no** | Business API "favorites" (unverified) | `saved` | `bookmark_count` |
| **Extra scope / account** | `yt-analytics.readonly`; `youtube.upload` does not grant it (unverified) | Business account through Business Center for watch metrics; `video.list` for counts (public posts only) | Professional account; `instagram_business_manage_insights` | OAuth user context for non-public / organic metrics |
| **Latency / limits** | Analytics 48–72 h ([data model][ytdm]); low-traffic data may be withheld | — | Up to 48 h delay; kept 2 years; missing values come back as an empty set, not 0 | Non-public metrics only for posts **< 30 days old**; pay-per-use from 2026-02-06 ($0.001 per owned read) ([X pricing][xpricing], [Gigazine][gigazine]) |

**Consequences for the proposal:**

- **Hook hold** is measurable on YouTube (retention curve) and roughly on Instagram (skip rate) and X (quartiles). It is not measurable on TikTok without a Business account. It cannot be a universal training target. Make it a platform-specific outcome, stored as nullable.
- **Saves** exist on Instagram and X only.
- **Raw views are confounded by audience size.** A model trained on raw views learns "big creators' clips do well". Normalise each outcome against the creator-on-platform's trailing median (log ratio) before using it for learning.
- **Zero and missing must be distinguishable.** Today `PostMetricSnapshot` defaults every field to 0, and live posts store `completionRatePct = 0`. New outcome fields must be nullable.
- **Timing.** The 24 h / 72 h snapshot stages (`post-metrics.ts:19-30`) work for X's 30-day window. YouTube Analytics numbers for 24 h are often not processed yet, so take the YouTube Analytics read at the 72 h stage, and consider a 7-day stage.

---

## 6. What the codebase has today (mapped against the proposal)

### 6.1 Stage 1: retrieval and filtering

| Proposal | Today | Gap |
|---|---|---|
| Transcript hook patterns | PAYOFF / BOILERPLATE regexes (`source-automation.ts:13,129`), question detection (`:153`), `opensDependent` (`clip-context.ts:23`), clickbait check (`campaigns.ts:111`). The "hook" score comes from the LLM (`llm-highlights.ts:90-120`); picks with hook < 50 are dropped in `picksToHighlights` (`recording-analysis.ts:272`) | No hook-*type* taxonomy (question, bold claim, conflict, reveal, number) |
| Audio energy | RMS peaks via ffmpeg `astats` (`recording-analysis.ts:619-634`), parsed by `readRecordingSignals` (`youtube-source.ts:41`) | Not stored per candidate |
| Chat velocity | **None** | Needs chat ingestion for Twitch and Kick VODs. Availability of VOD chat replay through official APIs was not verified here |
| Platform heatmap | YouTube most-replayed via yt-dlp (`recording-analysis.ts:451,467-471`), used in `planTranscriptionWindows` (`:374`, score at `:392`) | Not stored per candidate |
| Candidate generation | `selectHighlights` (`source-automation.ts:367`), `selectActionMoments` (`:257`), LLM picks across the whole transcript (`llm-highlights.ts:57,170,184`) | Already a multi-signal recall stage |
| Pre-filter on campaign constraints | `evaluateClipCompliance` (`packages/shared/src/index.ts:437-499`) is the filter in analysis (`source-automation.ts:552-558`) and the per-route gate (`:793-794`). Campaign rules (`campaigns.ts:13-28`, `evaluateCampaignRules` `:301`) run **after render** (`engines/campaign/service.ts:205`) | Pre-render checks (DURATION_RANGE, required and banned topics, DUPLICATE_CONTENT) could run in analysis. They belong in `packages/shared`, **not** `packages/clip-engine` |
| Creative DNA | `Highlight.category`, `scoresJson`, `reasonsJson`; `ClipJob.layout`, `captionStyle`; `ClipVersion.editSpecJson` | No consolidated per-candidate signal record |

### 6.2 Stage 2: ranking

- **Weights.**
  - `DEFAULT_SCORE_WEIGHTS` (`packages/shared/src/scoring.ts:99-101`): hook 3; entertainment, information, emotion and context 2; audience, topic, campaign and duration 1.
  - `weightedScore` (`:104`).
  - Manual per-workspace override: `ScoringProfile.weightsJson` (schema `main:782`), merged in `loadChoiceProfile` (`source-automation.ts:1090`).
  - A duplicate of the defaults lives in `apps/web/src/lib/scoring.ts:37`.
- **Scoring.** `scoreHighlight` (`:1032`). `chooseForWorkspace` (`:1052`) ranks by the weighted total **only when weights are customised**, otherwise by a rule rank (`:1065`).
- **Feedback.** **No feedback loop exists.** Nothing reads `PostMetricSnapshot`, `ClipVersion` or `ReviewEvent` into scoring. `ReviewEvent` (APPROVE/REJECT/EDIT) is an unused, free, fast label source: it is available minutes after a clip is made, not 72 h.

### 6.3 Stage 3: value and ordering

Queues are database polling with leases, not a message broker (`worker-pool.ts:317`).

- **Order across workspaces.** Fair scheduling by `lastServedAt` (`worker-pool.ts:119,170`).
- **Order inside a workspace** (`:221-262`):
  1. scheduled-due posts
  2. `readyPosts` (`createdAt` asc, `source-automation.ts:1133`)
  3. `readyClips` (`createdAt` asc, `:1120`)
  4. version renders (`clip-versions.ts:360`)
  5. `readySources`
  6. `dueMetricPosts`
- **Score is already in render order within a recording.** Clips are created in score order and `createdAt` is offset by score (`source-automation.ts:760-762,813`).
- **Penalties.**
  - Quality and compliance: `complianceScore`, `ClipJob.qualityIssue`, logo vision, flow check.
  - Duplicates: `dropNearDuplicates` (`clip-context.ts:174`) and the `selectHighlights` dedupe (`:390-396`).
  - **No topic-fatigue or cross-recording repetition penalty exists.**
- **Periodic jobs** are `setInterval` blocks in `apps/api/src/worker.ts` (campaign engine `:105`, event prune `:136`, queue metrics `:140`, and others), plus `integrations/scheduler.ts:75` for discovery.

---

## 7. Phased plan

Each phase ships on its own and changes no ranking behaviour until a measured gate is passed. Schema changes go in **both** `apps/api/prisma/schema.prisma` and `schema.postgresql.prisma`, plus a Postgres migration in `apps/api/prisma/migrations/<timestamp>_<name>/migration.sql` dated after the newest committed migration (currently `20261220000000_scan_windows`). Following the codebase convention, JSON goes in `String` columns with a `Json` suffix. Tests build a SQLite DB from `schema.prisma` and connect through `prismaClientFor` (`main:apps/api/src/db.ts:49`).

### Phase 0: measure the right outcomes (prerequisite, about 1–2 weeks)

> **Status (2026-12-01): implemented.**
> - Migration `20261221000000_post_metric_outcomes` adds the fields below.
> - It also adds `sharesReported`, so YouTube's placeholder 0 shares can be told apart from real ones, and `stage`, which records the checkpoint a snapshot belongs to.
> - Fetchers: `integrations/post-metrics.ts`.
> - 7-day stage: `engines/distribution/post-metrics.ts`.
> - Outcome scoring: `services/clip-outcomes.ts`.
> - Tests: `__tests__/clip-outcomes.test.ts`.
> - New YouTube connections now request `yt-analytics.readonly`.

- **Schema: `PostMetricSnapshot`.** Add nullable fields:
  - `saves Int?`
  - `reach Int?`
  - `avgViewPct Float?`
  - `avgViewSec Float?`
  - `hookHoldPct Float?` (share still watching at about 3 s, or the platform proxy)
  - `skipRatePct Float?`
  - `retentionJson String?` (YouTube curve, X quartiles)
  - `metricsVersion Int @default(1)`

  Keep the existing columns.
- **Fetchers: `integrations/post-metrics.ts`.**
  - **YouTube.** Add the Analytics API read: `views,engagedViews,averageViewPercentage,averageViewDuration,shares,likes,comments`, filtered to the video. Add the retention curve via `elapsedVideoTimeRatio`. Needs the `yt-analytics.readonly` scope, so creators must re-consent. Track that per `SocialAccount.permissionsJson` and fall back to the Data API.
  - **Instagram.** Add `saved`, `reach`, `ig_reels_avg_watch_time`, `reels_skip_rate`.
  - **X.** Add `bookmark_count`, plus `non_public_metrics` and media `playback_*` quartiles while the post is under 30 days old.
  - **TikTok.** Store `share_count` properly. Watch metrics stay null unless the account is a Business account (separate integration, out of scope).
- **Stage.** Add a 7-day snapshot stage to `dueMetricsWhere` (`engines/distribution/post-metrics.ts:19-30`, `metricsStage` 0/1/2 becomes 0/1/2/3). YouTube Analytics data is often not ready at 24 h.
- **Outcome definition.** Add a pure helper `normalizedOutcome(snapshot, baseline)` in a new `services/clip-outcomes.ts`.
  - It returns per-metric log ratios against the creator × platform trailing median of the last 30 posts.
  - It combines them into one reward, with weights documented per platform.
  - Missing metrics drop out; they never become 0.
- **Tests.**
  - Fetcher unit tests with mocked HTTP for each platform: missing fields map to null, and the YouTube fallback works without the Analytics scope.
  - `normalizedOutcome` tests: baseline with fewer than 5 posts falls back to the workspace baseline, and nulls are ignored.
  - A migration test in the existing SQLite pattern.

### Phase 1: creative DNA and decision logging (no behaviour change, about 1 week)

> **Status (2026-12-01): implemented.**
> - Migration `20261222000000_creative_signals`.
> - Signals: `packages/shared/src/creative-signals.ts`. Hook types come from rules on the first 4 seconds of English speech.
> - Written in `analyzeSource` with a `RankDecision` (CHOOSE, `rules-v1`, propensity 1) per new clip.
> - Copied onto `ClipVersion` in `clip-versions.ts`.
> - `replayedOverlap` and `chatVelocityZ` are reserved, not measured: the analysis manifest does not keep heatmap peaks, and chat is not ingested.
> - The LLM prompt does not ask for a hook type yet.

- **Schema.**
  - `Highlight.creativeSignalsJson String?` and `ClipVersion.creativeSignalsJson String?`. The version copy is the *as-published* DNA, since edits change layout, captions and length. `PublishPost.clipVersion` links an outcome to the right version.
  - Do **not** put DNA on `ClipDraft`. It is the per-clip editor draft (`specJson`, one row per clip), not an analysis candidate.
  - New model `RankDecision`:
    - `id`, `workspaceId`, `clipId`
    - `stage`: `CHOOSE | REVIEW | PUBLISH`
    - `policyVersion`
    - `predictedValue Float`, `propensity Float?`, `explored Boolean`
    - `featuresJson`
    - `createdAt`
    - index on `[workspaceId, createdAt]`

    This is the log offline evaluation needs.
- **Signal shape** (`packages/shared/src/creative-signals.ts`, a pure function plus a zod schema):

  ```ts
  { v: 1,
    hookType: 'QUESTION'|'BOLD_CLAIM'|'CONFLICT'|'REVEAL'|'NUMBER'|'STORY_OPEN'|'NONE',
    category,                // existing HIGHLIGHT_CATEGORIES
    topics: string[],        // matched campaign/creator topics + top keywords (keywordsOf)
    layout, captionStyle, durationSec,
    pacingWps,               // words per second in window
    loudPeaks, peakDb,       // from readRecordingSignals
    replayedOverlap,         // 0-1 overlap with heatmap peaks
    chatVelocityZ?: number,  // reserved; null until chat ingestion exists
    signalSources: string[] }
  ```

  `hookType` comes from rules on the first sentence, reusing the PAYOFF and question regexes. When the LLM ranks, it is asked for the type in `llm-highlights.ts` (prompt `:90-120`, parser `:123`).
- **Where to write it.** Compute in `scoreHighlight`'s caller and write next to the `Highlight` row (`source-automation.ts:828-837`). Copy it to `ClipVersion` when a version is created (`clip-versions.ts`). Log a `RankDecision` for every `chooseForWorkspace` call, with deterministic propensity 1 for now.
- **Tests.**
  - `creative-signals.test.ts`: pure classification cases.
  - A `worker-pool.test.ts` extension asserting `Highlight.creativeSignalsJson` is written (next to the `scoresJson` assertion at `:175`).
  - A `RankDecision` row exists per chosen clip.

### Phase 2: learned weights in shadow mode (about 2 weeks, then wait for data)

> **Status (2026-12-01): implemented.**
> - Migration `20261223000000_ranking_weights`.
> - Fitting math: `services/ranking-fit.ts` (weighted ridge pulled toward the parent, Bühlmann K, Z blend, Spearman holdout gate).
> - Job: `services/ranking-weights.ts`.
>   - The upkeep worker checks hourly and refits when the last fit is over 6 h old.
>   - It needs at least 20 measured outcomes.
>   - Review decisions count as ±0.2 labels at a quarter of a measured outcome's weight.
> - Shadow prediction: logged under `learned` in `RankDecision.featuresJson`.
> - Admin view: `GET /api/v1/admin/ranking-weights`.
> - A scope becomes `eligible` after passing the holdout on 2 refits in a row. Nothing ranks by it until Phase 3.
> - Version 1 fits the score dimensions only. Creative-signal effects (hook type, pacing) and per-platform rows are not fitted yet.

- **Schema.** New model `RankingWeights`:
  - `scope`: `GLOBAL | WORKSPACE | CREATOR`
  - `scopeId String?`
  - `platform String?` (null means all)
  - `weightsJson`: per score dimension, plus per categorical DNA effects
  - `n Int`, `k Float`
  - `fittedAt`, `policyVersion`
  - unique `[scope, scopeId, platform]`
- **Job.** Add a `ranking-weights` periodic job to the **upkeep** worker as a `setInterval` in `worker.ts`, every 6 h, guarded the same way as the other periodic jobs. Do not run it in metrics: metrics should only fetch.
  - It reads posts with a 72 h or 7 d snapshot, joins their `Highlight.scoresJson` and `creativeSignalsJson`, and computes `normalizedOutcome`.
  - It fits a ridge regression (closed form, no ML dependency) from score dimensions to outcome. First globally, then per workspace and per creator, shrunk toward the parent with Z = n/(n+K). K is estimated from the variance between and within creators.
  - It also adds `ReviewEvent` approve and reject as a second, fast, low-weight label.
- **Shadow scoring.** `scoreHighlight` computes both the rule total and the learned prediction and logs both in `RankDecision.featuresJson`. Ranking still uses rules.
- **Gate for going live (per scope).** On a holdout of the scope's posts from the last 60 days, the Spearman correlation of learned prediction with realised outcome beats the rule total by a set margin, over at least 2 refits. Publish the comparison in the admin routes (`admin-routes.ts`).
- **Expectation (inference).** The global level passes first, after hundreds to low thousands of measured posts. Creator levels mostly ride on their parents.
- **Tests.**
  - Pure fitter tests on synthetic data: recovers known weights, and shrinkage pulls a 3-post creator close to the parent while a 200-post creator stays near its own fit.
  - Job test on SQLite: writes `RankingWeights` rows and is idempotent.
  - The gate function, with a fixture where learned wins and one where it loses.

### Phase 3: Total Value ordering and exploration (about 2 weeks)

> **Status (2026-12-01): implemented, with these differences from the plan below.**
> - **Formula and fatigue:** `packages/shared/src/total-value.ts`, migration `20261224000000_total_value`.
> - **Engagement input:** the learned prediction only for a scope marked `eligible` by Phase 2, otherwise rule total ÷ 100.
> - **Choose step (`analyzeSource`):** every candidate is valued, then clips are made in Thompson-sampled order.
>   - Sampling only matters when the monthly quota cannot fit every candidate. Otherwise the order is deterministic and propensity is 1.
>   - Only the upper half by value is sampled.
>   - `RankDecision` logs policy `total-value-v1`, the Monte Carlo propensity, `explored`, and the value breakdown.
> - **Exploration:** `Workspace.explorationLevel`, OFF / LOW (default, sd 0.03) / NORMAL (sd 0.08), with no settings screen yet. There is no uncertainty-scaled posterior yet.
> - **Ordering:**
>   - `ClipJob.priority` holds the Total Value.
>   - `readyClips` renders highest first, except that clips waiting over 30 minutes go first, oldest first.
>   - `readyPosts` posts highest first, so the best clips take a campaign's daily slots.
> - **Completed afterwards:**
>   - The review list (`GET /api/v1/clips`) is ordered by Total Value, newest first among equals, unvalued last.
>   - When a creator's ready posts compete for a campaign's `maxPostsPerDay`, Thompson sampling decides which take today's slots (`rankPostsForPublishing`). Clips under the compliance floor (70) or without a value are never sampled. Each winner is logged as a `PUBLISH` RankDecision (`publish-ts-v1`) with its Monte Carlo propensity, once a day.
>   - Offline evaluation (`services/policy-eval.ts`, `GET /api/v1/admin/policy-eval`) compares the live policy with no-exploration and rules-only on logged decisions and their measured outcomes: IPS, SNIPS and doubly robust estimates, plus effective sample size.
> - **Limitation:** only candidates that became clips are logged. So rules-only can only re-rank what was chosen, and its estimate reports a `coverage`.

- **Formula** (pure, `packages/shared/src/total-value.ts`):

  ```
  TotalValue = PredEngagement × PlatformFit + CampaignValue − Penalty − Fatigue
  ```

  - **PredEngagement.** The shrunk learned prediction once the gate passes, otherwise `weightedScore` / 100.
  - **PlatformFit.** Duration, aspect and layout fit per destination platform, using the existing `durationFitScore` and learned per-platform effects.
  - **CampaignValue.** The existing campaign dimension, plus a bonus when a campaign has unused `maxPostsPerDay` slots.
  - **Penalty.** Compliance shortfall below 100, `qualityIssue`, logo flags. Hard disqualifiers stay filters, not penalties.
  - **Fatigue.** λ·Σ exp(−Δdays/τ) over this creator's posts in the last 14 days that share `category` or a topic. This also covers the "Entity ID" idea: near-duplicates across recordings decay each other.
- **Where it is used.**
  1. `chooseForWorkspace` picks the top clips under plan limits by sampled Total Value.
  2. Render order within a workspace: the `createdAt` offset (`:813`) is replaced by a nullable `ClipJob.priority Float?` with a new index `[workspaceId, executionStatus, priority]`. `readyClips` orders by `priority desc, createdAt asc`.
     - Keep `lastServedAt` fairness across workspaces unchanged.
     - Add an age boost so low-value clips cannot starve.
  3. The review queue sorts by Total Value in the API (`engines/editing/routes.ts` clip lists), not by `createdAt desc`.
  4. `readyPosts` and the daily cap: when posts compete for `maxPostsPerDay`, the higher Total Value posts first.
- **Exploration.** Thompson sampling over each candidate's posterior (Gaussian on PredEngagement, variance from the fit) at the CHOOSE and PUBLISH stages.
  - Log the propensity as a Monte Carlo estimate with 200 draws.
  - Workspace setting `explorationLevel`: off / low / normal. Default is "low" for auto-publish workspaces and "normal" when review is required.
  - Add a hard floor: never explore below the compliance threshold or into a clip the rules rank in the bottom half.
  - Do **not** reserve a fixed 10–15% of slots; TS explores in proportion to uncertainty.
  - Use a discount factor (half-life about 30 days) on the training data for drift.
- **Tests.**
  - Total Value unit tests: fatigue decay, penalties, disqualifiers stay filtered.
  - `readyClips` ordering test with priority, age boost and fairness preserved (extend `worker-pool.test.ts` and `worker-queue.test.ts`).
  - TS with a seeded RNG: the propensity estimate matches its analytic value in a 2-arm case.
  - Exploration never selects a disqualified clip.
- **Evaluation.** After about 4 weeks, run IPS or doubly robust estimates from `RankDecision` comparing the live policy with the rules-only policy.

### Phase 4: optional, only when the data justifies it

- **Lightweight reranker.** For example, a gradient-boosted model exported as JSON trees and evaluated in Node, on the top 20–30 candidates per recording, using the DNA, score dimensions and creator features. Ship it only if it beats Phase 2's ridge model on the same holdout. With small data, ridge with shrinkage is likely to stay competitive (inference).
- **Chat velocity.** Ingest Twitch and Kick chat for watched channels (live capture, or VOD replay where an official API allows), as messages per 10 s z-scored against the channel's own baseline, with the window started about 30 s before the spike ([OpusClip][opuschat]). Feed it into `planTranscriptionWindows` and `chatVelocityZ`. Expect it to add value on top of the transcript and audio, not replace them ([Fu et al.][fu]).
- **TikTok Business API** watch metrics, once the field names and scopes are checked in TikTok's own portal.

### Risks and open questions

- **Re-consent friction.** YouTube Analytics and Instagram insights scopes need creators to re-authorise. Without them, Phase 2 trains only on counts.
- **Goodhart.** Learning from raw views pushes toward clickbait. Hook-hold and watch-percentage terms, the existing clickbait check (`campaigns.ts:111`), and compliance penalties counter it. Keep a human-review signal in the loop.
- **Shorts view definition.** Shorts `views` changed definition on 2025-03-31. Use `engagedViews` for any YouTube training data that crosses that date.
- **Migration ordering (other session's work).** The uncommitted `20261214000000_replay_first_run` and `20261215000000_draft_moments` migrations sort *before* already-committed migrations. This is worth fixing before they land, and is separate from this plan.

---

## Key takeaways

- Build **measurement first** (Phase 0). Without hook hold, watch percentage and saves, stage 2 learns from views alone, and views mostly measure audience size.
- Add creative DNA and decision logging next. They cost little, change nothing, and every later phase needs them.
- Make learned weights **hierarchical and shrunk**, and validate them in shadow mode. Do not hard-switch per creator.
- Use **Thompson sampling with logged propensities** over a fixed exploration slot. Explore where it changes what gets made or published, not in render order.
- Make Total Value a transparent formula with fatigue and duplicate penalties. Meta's own formula is only partly public, so justify each term on its merits.

---

## Sources

**Meta**

[andromeda]: https://engineering.fb.com/2024/12/02/production-engineering/meta-andromeda-advantage-automation-next-gen-personalized-ads-retrieval-engine/
[andromeda2]: https://engineering.fb.com/2026/10/28/ml-applications/meta-andromeda-next-gen-ads-retrieval-gpu-co-design/
[gem]: https://engineering.fb.com/2025/11/10/ml-applications/metas-generative-ads-model-gem-the-central-brain-accelerating-ads-recommendation-ai-innovation/
[gemseq]: https://engineering.fb.com/2026/08/05/ml-applications/from-user-sequences-to-scaling-laws-a-multi-stage-architecture-for-metas-ads-ranking/
[ppcland]: https://ppc.land/meta-says-its-gem-ads-model-lifted-conversions-18-9-across-its-apps/
[lattice]: https://ai.meta.com/blog/ai-ads-performance-efficiency-meta-lattice/
[latticepaper]: https://arxiv.org/abs/2512.09200
[metabiz]: https://www.facebook.com/business/news/ai-innovation-in-metas-ads-ranking-driving-advertiser-performance
[hstu]: https://arxiv.org/abs/2402.17152
[auction]: https://www.facebook.com/business/ads/ad-auction
[bidpdf]: https://static1.squarespace.com/static/5b09e91c96e76f85aa85aefe/t/5b10a8d8562fa7f0109f13e4/1527818473730/FB_BidStrategy.pdf
[creativediv]: https://www.facebook.com/business/news/the-creative-advantage-unlocking-the-power-of-diversification-with-meta-andromeda
[silverback]: https://www.silverbackstrategies.com/blog/creative-is-the-new-targeting-how-to-master-entity-ids-and-unlock-scale/
[nikhil]: https://nikhil.pro/meta-ads-creative-similarity-explained/
[mbrew]: https://www.marketingbrew.com/stories/meta-ad-creative-diversification-best-practices-advertiser-approach
[adexchanger]: https://www.adexchanger.com/data-driven-thinking/what-metas-andromeda-update-actually-changes-and-what-it-doesnt/
[infoq]: https://www.infoq.com/news/2025/09/instagram-notification-ranking

1. [Meta Andromeda (2024-12-02)][andromeda]: retrieval stage, +6% recall, +8% ad quality.
2. [Andromeda GPU co-design (2026-10-28)][andromeda2]: +2.4% Facebook conversions, retrieval mixture-of-experts.
3. [GEM (2025-11-10)][gem]: +5% Instagram and +3% Facebook Feed conversions; knowledge transfer.
4. [Multi-stage sequence modeling (2026-08-05)][gemseq]: cumulative GEM gains, scaling.
5. [PPC Land (2026-10-14)][ppcland]: secondary report of the 18.9% GEM claim.
6. [Lattice (2023)][lattice] and [arXiv 2512.09200][latticepaper].
7. [Meta for Business (2025-03-27)][metabiz]: Lattice and GEM summary figures.
8. [HSTU, arXiv 2402.17152][hstu]: generative recommenders.
9. [Meta ad auction][auction] and the [bid-strategy PDF][bidpdf]: Total Value components (formula unverified).
10. [Creative diversification (2025-04-22)][creativediv].
11. [Silverback][silverback] and [nikhil.pro][nikhil]: "Entity ID" claims (Low).
12. [Marketing Brew (2026-09-28)][mbrew]: Meta spokesperson declines to give detail.
13. [AdExchanger (2026-01-28)][adexchanger]: practitioner view of fatigue.
14. [InfoQ (2025-09)][infoq]: Instagram notification diversity demotion.

**Clipping products and highlight detection**

[opushelp]: https://help.opus.pro/docs/article/virality-score
[opusblog]: https://www.opus.pro/blog/viral-moment-detection-api
[marc]: https://marcandrews.com/?p=6263
[klap]: https://klap.app/tools/viral-clip-generator
[vizard]: https://vizard.ai/blog/meet-vizard-model-v2-full-context-clips-that-the-algorithm-actually-rewards
[descript]: https://www.descript.com/clips
[eklipse]: https://blog.eklipse.gg/tools/twitch-clip-generator.html
[twitch]: https://blog.twitch.com/en/2026/05/30/everything-we-announced-at-twitchcon-rotterdam-2026/
[fu]: https://ar5iv.labs.arxiv.org/html/1707.08559
[lightor]: https://arxiv.org/abs/1910.12201v1
[opuschat]: https://www.opus.pro/mcp/inspiration/clip-the-moments-your-live-chat-exploded
[macrumors]: https://www.macrumors.com/2022/05/19/youtube-rolls-out-most-replayed-feature/
[vidiq]: https://vidiq.com/blog/post/most-replayed-scenes-youtube-video/

15. [OpusClip virality score][opushelp], [Opus blog][opusblog], [independent review][marc].
16. [Klap][klap], [Vizard][vizard], [Descript][descript], [Eklipse][eklipse].
17. [Twitch Auto Clips (2026-05-30)][twitch].
18. [Fu et al. 2017][fu]: chat versus video highlight prediction.
19. [Lightor (ICDE 2020)][lightor].
20. [Chat-spike recipe][opuschat].
21. [Most replayed: MacRumors][macrumors] and [vidIQ][vidiq].

**Cold start and statistics**

[grouplens]: https://grouplens.org/blog/recommending-for-new-users-is-surprisingly-difficult/
[soa]: https://www.soa.org/Files/Edu/2018/2018-stam-23-18.pdf
[buhlmann]: https://en.wikipedia.org/wiki/B%C3%BChlmann_model
[stratk]: https://arxiv.org/pdf/2606.08692
[pmc]: https://pmc.ncbi.nlm.nih.gov/articles/PMC3706628
[gelman]: https://statmodeling.stat.columbia.edu/2019/02/08/fitting-multilevel-models-number-groups-small/
[abss]: https://ar5iv.labs.arxiv.org/html/2305.16459
[evanmiller]: https://www.evanmiller.org/how-not-to-run-an-ab-test.html

22. [GroupLens new-user study][grouplens].
23. [SOA credibility note][soa] and the [Bühlmann model][buhlmann].
24. [Stratified credibility preprint][stratk].
25. [Multilevel models with sparse groups][pmc] and [Gelman (2019)][gelman].
26. [A/B sample size][abss] and [Evan Miller][evanmiller].

**Bandits and exploration**

[chapelle]: https://papers.nips.cc/paper/2011/hash/e53a0a2978c28872a4505bdb51db06dc-Abstract.html
[wuwager]: https://arxiv.org/pdf/2202.12431
[delayads]: https://ar5iv.labs.arxiv.org/html/1807.02089
[linucb]: https://arxiv.org/abs/1003.0146
[russo]: https://arxiv.org/abs/1707.02038v3
[garivier]: https://www.arxiv.org/abs/0805.3415
[dts]: https://arxiv.org/abs/2305.10718
[msds]: https://ar5iv.arxiv.org/html/1606.03966
[azp]: https://learn.microsoft.com/en-us/azure/ai-services/personalizer/concepts-exploration
[optexp]: https://arxiv.org/abs/2506.03324
[dudik]: https://icml.cc/imls/conferences/2011/papers/554_icmlpaper.pdf
[uwope]: https://courses.cs.washington.edu/courses/cse599m/19sp/notes/off_policy.pdf

27. [Chapelle & Li 2011][chapelle]: Thompson sampling evaluation.
28. [Wu & Wager 2022][wuwager]: TS under delay.
29. [Delayed conversions in display ads][delayads].
30. [LinUCB, Li et al. 2010][linucb].
31. [Russo et al. TS tutorial][russo].
32. [Garivier & Moulines][garivier] and [discounted TS][dts].
33. [Microsoft Decision Service][msds]: ε = 33%, logged propensities.
34. [Azure Personalizer exploration][azp].
35. [Optimising the exploration rate][optexp].
36. [Dudík et al. 2011][dudik] and [UW off-policy notes][uwope].

**Platform APIs**

[ytmetrics]: https://developers.google.com/youtube/analytics/metrics
[ytreports]: https://developers.google.com/youtube/analytics/channel_reports
[ytrev]: https://developers.google.com/youtube/analytics/revision_history
[ytdm]: https://developers.google.com/youtube/analytics/data_model
[ytvideos]: https://developers.google.com/youtube/v3/docs/videos
[ttobj]: https://developers.tiktok.com/doc/tiktok-api-v2-video-object
[ttlist]: https://developers.tiktok.com/doc/tiktok-api-v2-video-list
[ttscopes]: https://developers.tiktok.com/doc/tiktok-api-scopes
[ttbiz]: https://ads.tiktok.com/help/article/marketing-api
[adverity]: https://docs.adverity.com/reference/connectors/connector-tiktok-business.html
[iginsights]: https://developers.facebook.com/docs/instagram-platform/reference/instagram-media/insights
[igv22]: https://developers.facebook.com/docs/graph-api/changelog/version22.0
[xmetrics]: https://docs.x.com/x-api/fundamentals/metrics
[xpricing]: https://docs.x.com/x-api/getting-started/pricing
[gigazine]: https://gigazine.net/gsc_news/en/20260209-x-api-pay-per-use

37. YouTube: [Analytics metrics][ytmetrics], [channel reports (retention)][ytreports], [revision history][ytrev], [data model (latency)][ytdm], [Data API videos][ytvideos].
38. TikTok: [video object][ttobj], [video list][ttlist], [scopes][ttscopes], [API for Business][ttbiz], [Adverity connector (Business fields, unverified)][adverity].
39. Instagram: [media insights][iginsights], [Graph API v22 changelog][igv22].
40. X: [metrics][xmetrics], [pricing][xpricing], [Gigazine (pay-per-use)][gigazine].

---

## Methodology

- **How the research was done.** About 75 web searches and page fetches across four parallel research tracks: Meta's stack; clipping products and highlight detection; cold start and exploration; platform APIs.
- **Sources preferred.** Primary sources: Meta Engineering, official developer docs, and peer-reviewed or arXiv papers.
- **Pages we could not read.** Meta's Business Help Center pages and TikTok's API for Business portal could not be fetched. Claims from them are marked unverified.
- **Confidence labels.** High: primary or peer-reviewed. Medium: reputable secondary. Low: single vendor or blog.
- **Codebase.** Mapped by reading the source on `feat/m8-fast-pipeline` (the engine files are identical on `main`) and the `main` Prisma schema.
- **Injected instructions.** No source contained instructions aimed at the agent.
