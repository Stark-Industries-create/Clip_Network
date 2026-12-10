-- Live clipping (docs/LIVE_CLIPPING_PLAN.md): clips made while a YouTube broadcast is still live, window by window.
ALTER TABLE "ChannelVideo" ADD COLUMN "liveClipping" BOOLEAN NOT NULL DEFAULT false;
ALTER TABLE "ChannelVideo" ADD COLUMN "liveStartedAt" TIMESTAMP(3);
ALTER TABLE "ChannelVideo" ADD COLUMN "liveCoveredSec" DOUBLE PRECISION NOT NULL DEFAULT 0;
ALTER TABLE "ChannelVideo" ADD COLUMN "liveChargedSec" DOUBLE PRECISION NOT NULL DEFAULT 0;
ALTER TABLE "ChannelVideo" ADD COLUMN "vodOffsetSec" DOUBLE PRECISION NOT NULL DEFAULT 0;
ALTER TABLE "ClipJob" ADD COLUMN "liveWindowIndex" INTEGER;

-- One row per analysed window: its lease, status and charge.
CREATE TABLE "LiveWindow" (
    "id" TEXT NOT NULL,
    "workspaceId" TEXT NOT NULL,
    "sourceId" TEXT NOT NULL,
    "index" INTEGER NOT NULL,
    "startSec" DOUBLE PRECISION NOT NULL,
    "endSec" DOUBLE PRECISION NOT NULL,
    "status" TEXT NOT NULL DEFAULT 'PENDING',
    "leaseUntil" TIMESTAMP(3),
    "manifestKey" TEXT,
    "chargedSec" DOUBLE PRECISION NOT NULL DEFAULT 0,
    "clipsMade" INTEGER NOT NULL DEFAULT 0,
    "attempts" INTEGER NOT NULL DEFAULT 0,
    "error" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "LiveWindow_pkey" PRIMARY KEY ("id")
);

CREATE UNIQUE INDEX "LiveWindow_sourceId_index_key" ON "LiveWindow"("sourceId", "index");
CREATE INDEX "LiveWindow_status_leaseUntil_idx" ON "LiveWindow"("status", "leaseUntil");
CREATE INDEX "LiveWindow_workspaceId_status_idx" ON "LiveWindow"("workspaceId", "status");

ALTER TABLE "LiveWindow" ADD CONSTRAINT "LiveWindow_sourceId_fkey" FOREIGN KEY ("sourceId") REFERENCES "ChannelVideo"("id") ON DELETE CASCADE ON UPDATE CASCADE;
