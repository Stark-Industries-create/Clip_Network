-- Learned ranking weights, refitted by the upkeep worker and used in shadow mode only
-- (docs/RANKING_FUNNEL_RESEARCH.md, Phase 2).
CREATE TABLE "RankingWeights" (
    "id" TEXT NOT NULL,
    "scope" TEXT NOT NULL,
    "scopeId" TEXT NOT NULL DEFAULT '',
    "platform" TEXT NOT NULL DEFAULT '',
    "workspaceId" TEXT,
    "weightsJson" TEXT NOT NULL,
    "n" INTEGER NOT NULL,
    "k" DOUBLE PRECISION NOT NULL,
    "z" DOUBLE PRECISION NOT NULL,
    "holdoutJson" TEXT NOT NULL DEFAULT '{}',
    "passStreak" INTEGER NOT NULL DEFAULT 0,
    "policyVersion" TEXT NOT NULL,
    "fittedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "RankingWeights_pkey" PRIMARY KEY ("id")
);

CREATE INDEX "RankingWeights_workspaceId_idx" ON "RankingWeights"("workspaceId");

CREATE UNIQUE INDEX "RankingWeights_scope_scopeId_platform_key" ON "RankingWeights"("scope", "scopeId", "platform");

ALTER TABLE "RankingWeights" ADD CONSTRAINT "RankingWeights_workspaceId_fkey" FOREIGN KEY ("workspaceId") REFERENCES "Workspace"("id") ON DELETE CASCADE ON UPDATE CASCADE;
