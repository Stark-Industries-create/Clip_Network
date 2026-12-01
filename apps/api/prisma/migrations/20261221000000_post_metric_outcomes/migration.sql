-- Outcome fields for ranking (docs/RANKING_FUNNEL_RESEARCH.md, Phase 0). All nullable: a metric the
-- platform did not report stays null instead of 0. `stage` ties a snapshot to its 24 h / 72 h / 7 day checkpoint.
ALTER TABLE "PostMetricSnapshot"
    ADD COLUMN "saves" INTEGER,
    ADD COLUMN "reach" INTEGER,
    ADD COLUMN "avgViewSec" DOUBLE PRECISION,
    ADD COLUMN "avgViewPct" DOUBLE PRECISION,
    ADD COLUMN "hookHoldPct" DOUBLE PRECISION,
    ADD COLUMN "skipRatePct" DOUBLE PRECISION,
    ADD COLUMN "retentionJson" TEXT,
    ADD COLUMN "sharesReported" BOOLEAN NOT NULL DEFAULT true,
    ADD COLUMN "stage" INTEGER,
    ADD COLUMN "metricsVersion" INTEGER NOT NULL DEFAULT 1;
