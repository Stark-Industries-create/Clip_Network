-- Sequential episodes: connected moments of one recording grouped into a numbered series (ClipSeries).
-- Additive only: one new table and three nullable columns on ClipJob, so existing rows are untouched.
-- AlterTable
ALTER TABLE "ClipJob" ADD COLUMN     "seriesId" TEXT,
ADD COLUMN     "seriesPart" INTEGER,
ADD COLUMN     "seriesTeaser" TEXT;

-- CreateTable
CREATE TABLE "ClipSeries" (
    "id" TEXT NOT NULL,
    "workspaceId" TEXT NOT NULL,
    "creatorId" TEXT NOT NULL,
    "channelVideoId" TEXT,
    "title" TEXT NOT NULL,
    "partCount" INTEGER NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "ClipSeries_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "ClipSeries_workspaceId_idx" ON "ClipSeries"("workspaceId");

-- CreateIndex
CREATE INDEX "ClipSeries_channelVideoId_idx" ON "ClipSeries"("channelVideoId");

-- CreateIndex
CREATE UNIQUE INDEX "ClipJob_seriesId_seriesPart_key" ON "ClipJob"("seriesId", "seriesPart");

-- AddForeignKey
ALTER TABLE "ClipJob" ADD CONSTRAINT "ClipJob_seriesId_fkey" FOREIGN KEY ("seriesId") REFERENCES "ClipSeries"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ClipSeries" ADD CONSTRAINT "ClipSeries_workspaceId_fkey" FOREIGN KEY ("workspaceId") REFERENCES "Workspace"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ClipSeries" ADD CONSTRAINT "ClipSeries_channelVideoId_fkey" FOREIGN KEY ("channelVideoId") REFERENCES "ChannelVideo"("id") ON DELETE SET NULL ON UPDATE CASCADE;

