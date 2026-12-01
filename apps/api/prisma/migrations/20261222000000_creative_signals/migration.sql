-- Creative signals on candidates and posted versions, and a log of ranking decisions
-- (docs/RANKING_FUNNEL_RESEARCH.md, Phase 1). No ranking behaviour changes.
ALTER TABLE "ClipVersion" ADD COLUMN "creativeSignalsJson" TEXT;

ALTER TABLE "Highlight" ADD COLUMN "creativeSignalsJson" TEXT;

CREATE TABLE "RankDecision" (
    "id" TEXT NOT NULL,
    "workspaceId" TEXT NOT NULL,
    "clipId" TEXT NOT NULL,
    "stage" TEXT NOT NULL,
    "policyVersion" TEXT NOT NULL,
    "predictedValue" DOUBLE PRECISION NOT NULL,
    "propensity" DOUBLE PRECISION,
    "explored" BOOLEAN NOT NULL DEFAULT false,
    "featuresJson" TEXT NOT NULL DEFAULT '{}',
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "RankDecision_pkey" PRIMARY KEY ("id")
);

CREATE INDEX "RankDecision_workspaceId_createdAt_idx" ON "RankDecision"("workspaceId", "createdAt");

CREATE INDEX "RankDecision_clipId_idx" ON "RankDecision"("clipId");

ALTER TABLE "RankDecision" ADD CONSTRAINT "RankDecision_workspaceId_fkey" FOREIGN KEY ("workspaceId") REFERENCES "Workspace"("id") ON DELETE CASCADE ON UPDATE CASCADE;

ALTER TABLE "RankDecision" ADD CONSTRAINT "RankDecision_clipId_fkey" FOREIGN KEY ("clipId") REFERENCES "ClipJob"("id") ON DELETE CASCADE ON UPDATE CASCADE;
