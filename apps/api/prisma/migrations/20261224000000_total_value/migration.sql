-- Total Value ordering and exploration (docs/RANKING_FUNNEL_RESEARCH.md, Phase 3).
ALTER TABLE "ClipJob" ADD COLUMN "priority" DOUBLE PRECISION;

ALTER TABLE "Workspace" ADD COLUMN "explorationLevel" TEXT NOT NULL DEFAULT 'LOW';
