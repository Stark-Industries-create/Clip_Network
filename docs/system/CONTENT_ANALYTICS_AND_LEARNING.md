# Content analytics and learning

Status: describes the code on branch `feat/engine-sota` as read on 2026-12-19. Anything marked
**Planned** does not exist in code yet.

## Purpose

Analytics closes the loop. It reads how each posted clip performed on the platform, compares it fairly
with the same creator's other posts, shows the creator what worked, and feeds those outcomes back into how
moments are ranked. Learning must be careful: a ranking change that looks better on noisy data can make
every creator's clips worse. So the system learns in **shadow** first and only changes live ranking after
it beats the rules on held-out data.

## What exists today

### Reading metrics

- Platform readers for YouTube, Instagram, Facebook, TikTok and X (`fetchDirectMetrics`,
  apps/api/src/integrations/post-metrics.ts:251), with parsers per platform (post-metrics.ts:65-190).
  Retention curves or quartiles are read where the platform provides them (`parseYouTubeRetention`,
  post-metrics.ts:109; `parseXPlayback`, post-metrics.ts:190). Hook hold is measured at 3 s
  (`HOOK_HOLD_SEC`, post-metrics.ts:40). A missing permission raises `MetricsPermissionError`
  (post-metrics.ts:37) rather than storing zeros.
- Scheduled snapshots at 24 h, 72 h and 7 days (`METRICS_CHECKPOINT_HOURS`,
  apps/api/src/engines/distribution/post-metrics.ts:16); on-demand refreshes reuse anything newer than
  6 h (`METRICS_CACHE_MS`, post-metrics.ts:9); scheduled checks stop after 6 failures in a row
  (`MAX_METRICS_FAILURES`, post-metrics.ts:13). Entry points: `refreshPostMetrics` (post-metrics.ts:74)
  and `refreshStaleMetrics` (post-metrics.ts:155).
- Snapshots are `PostMetricSnapshot` rows (apps/api/prisma/schema.prisma:533). Outcome fields the
  platform did not report stay null, never 0 (schema comment at the outcome fields). `sourceMode` marks
  sandbox data apart from live platform data.

### Reporting

- `buildAnalytics` and `analyticsCsv` (apps/api/src/engines/distribution/analytics.ts:163 and :340),
  served at `GET /api/v1/analytics` and `/api/v1/analytics/export`
  (apps/api/src/engines/distribution/routes.ts:866 and :874), with a manual sync
  (`POST /api/v1/analytics/sync-metrics`, routes.ts:851). Each row says whether its numbers are from the
  platform, a sample, or still waiting (`MetricSource`, analytics.ts:26).
- Web page: apps/web/src/app/analytics/page.tsx.

### Normalizing outcomes

- `OUTCOME_METRICS` (apps/api/src/services/clip-outcomes.ts:10): views, like, comment, share and save
  rates, average view percentage, hook hold, skip rate, combined with `OUTCOME_WEIGHTS`
  (clip-outcomes.ts:18).
- Each post is compared with the same creator's last 30 posts on that platform at the same checkpoint
  (`BASELINE_POSTS`, clip-outcomes.ts:28; minimum 5, :30), so a small creator is not judged against a
  large one (`normalizedOutcome`, clip-outcomes.ts:95; `postOutcome`, clip-outcomes.ts:128).

### Learning (shadow mode)

- `runRankingFit` (apps/api/src/services/ranking-weights.ts:110) fits a ridge regression
  (`fitRidge`, apps/api/src/services/ranking-fit.ts:83; `RIDGE_LAMBDA` = 2, ranking-fit.ts:40) from moment
  scores to normalized outcomes, at three levels (global, workspace, creator) with credibility blending
  toward the parent (`blend`, ranking-fit.ts:109).
- Labels: published posts with a scheduled snapshot, plus approve or reject decisions at a quarter weight
  (ranking-weights.ts:20-22). At least 20 measured outcomes overall before anything is written
  (`MIN_GLOBAL_OUTCOMES`, ranking-weights.ts:15). Labels older than a year are ignored.
- Refit at most every 6 h (`REFIT_EVERY_MS`, ranking-weights.ts:17), checked hourly by the upkeep worker
  (apps/api/src/worker.ts:172-180).
- Holdout: Spearman rank correlation on the last 60 days, fitted without them
  (`spearman`, ranking-fit.ts:134; `RankingWeights.holdoutJson`, schema.prisma:1111 model). A scope is
  "eligible" after beating the rules on 2 refits in a row (`LIVE_AFTER_PASSES`, ranking-weights.ts:24).
- **Nothing ranks by the learned weights yet.** `shadowPrediction` (ranking-weights.ts:162) is logged
  next to the rule score when moments are chosen (apps/api/src/engines/editing/source-automation.ts:1221
  and :1245). The schema comment on `RankingWeights` says the same.
- Decisions are logged as `RankDecision` rows (schema.prisma:1089) at CHOOSE, REVIEW and PUBLISH with
  policy version, predicted value and propensity.
- Offline policy evaluation with IPS, SNIPS and doubly robust estimators compares LIVE, GREEDY and
  RULES_ONLY policies on logged decisions (apps/api/src/services/policy-eval.ts, header lines 4-18;
  `estimate`, policy-eval.ts:45).
- Exploration when posting slots are scarce: Thompson sampling at the workspace's exploration level, with
  propensities logged (`rankPostsForPublishing`,
  apps/api/src/engines/distribution/publish-clip.ts:619).

## Gaps

1. **Learned weights never go live.** Eligibility is computed, but there is no switch that ranks by an
   eligible scope. This is intentional so far, and needs an explicit, reversible rollout.
2. **Strategy and category are not in the features.** The learner sees score dimensions only. It cannot
   learn "FUNNY clips do well for this creator on TikTok" because the ask is not stored per clip (see
   CONTENT_GENERATION_MODES.md gap 5).
3. **Platform-specific fits are unused.** `RankingWeights.platform` exists, but fits are written with
   `platform: ''` only (ranking-weights.ts:133).
4. **Edit treatment is not learned.** Style, hook choice and sound plan are not features, so analytics
   cannot say which treatment helps.
5. **Creators see numbers, not lessons.** The analytics page lists results; it does not yet explain
   patterns ("clips that open on a question held 12% more viewers at 3 s") with their uncertainty.

## Target design

- Every clip carries its features: score dimensions, category, strategy, style id, duration, hook line
  position, platform.
- Outcomes stay normalized per creator and platform.
- Learning runs in shadow, is evaluated off-policy, and is promoted per scope behind a flag with an
  automatic rollback if the live outcome falls below the rules baseline.
- Creator-facing insights are short statements with a sample size and a confidence label, never
  promises of reach.

## Phased plan

1. **Store strategy, category and style per clip (Planned).** Additive fields, written at clip creation.
2. **Add them as features (Planned).** One-hot category and mode in `featuresOf`
   (ranking-fit.ts:46); keep ridge regularization.
3. **Per-platform fits (Planned).** Write `platform` scopes when each has enough labels.
4. **Promotion switch (Planned).** A per-workspace flag that ranks by an eligible scope, off by default,
   with automatic fallback to rules when the holdout fails on the next refit. Audit each switch.
5. **Insights (Planned).** Three to five plain statements per creator, each with sample size, shown only
   when the difference holds on the holdout.

## Risks and safeguards

- **Overfitting and noise.** Minimum label counts, credibility blending, holdout tests and the two-pass
  rule before eligibility.
- **Feedback loops.** Exploration with logged propensities keeps the data usable for off-policy checks;
  exploration only reorders already-approved posts and never posts more than the caps allow.
- **No artificial engagement.** We measure engagement; we never create it. No buying views, likes or
  comments, and no posting from accounts the creator does not own.
- **Honest reporting.** Missing platform fields stay null; sandbox numbers are labelled as samples.
- **Privacy.** Metrics are per post and per workspace; no viewer-level data is stored.

## How we will measure it

- Spearman correlation between predicted value and normalized outcome on the holdout, per scope.
- Off-policy estimate of LEARNED versus RULES_ONLY versus LIVE (policy-eval.ts).
- Share of posts with a 24 h, 72 h and 7 day snapshot taken on time.
- Metrics fetch failure rate and accounts needing reconnect for metrics.
- After promotion: median normalized outcome of promoted workspaces against their own pre-promotion
  baseline.
