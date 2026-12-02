-- AlterTable
ALTER TABLE "CreatorAccount" ADD COLUMN "watchNewRecordings" BOOLEAN NOT NULL DEFAULT true;
ALTER TABLE "CreatorAccount" ADD COLUMN "watchStartedAt" TIMESTAMP(3);

-- AlterTable
ALTER TABLE "ChannelVideo" ADD COLUMN "segmentStartSec" DOUBLE PRECISION;
ALTER TABLE "ChannelVideo" ADD COLUMN "segmentEndSec" DOUBLE PRECISION;
