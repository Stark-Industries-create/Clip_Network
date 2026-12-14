-- Weekly cache of related searches for a creator's name, used to put trending terms in clip captions.
CREATE TABLE "SearchTrendSnapshot" (
    "id" TEXT NOT NULL,
    "seed" TEXT NOT NULL,
    "region" TEXT NOT NULL,
    "week" TEXT NOT NULL,
    "source" TEXT NOT NULL,
    "termsJson" TEXT NOT NULL DEFAULT '[]',
    "fetchedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "SearchTrendSnapshot_pkey" PRIMARY KEY ("id")
);

CREATE UNIQUE INDEX "SearchTrendSnapshot_seed_region_week_key" ON "SearchTrendSnapshot"("seed", "region", "week");

CREATE INDEX "SearchTrendSnapshot_seed_region_fetchedAt_idx" ON "SearchTrendSnapshot"("seed", "region", "fetchedAt");
