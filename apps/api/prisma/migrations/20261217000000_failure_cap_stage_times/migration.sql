-- AlterTable
ALTER TABLE "ChannelVideo" ADD COLUMN     "automationFailures" INTEGER NOT NULL DEFAULT 0;

-- AlterTable
ALTER TABLE "WorkerHeartbeat" ADD COLUMN     "stagesJson" TEXT;
