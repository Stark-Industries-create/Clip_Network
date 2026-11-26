-- AlterTable
ALTER TABLE "ChannelVideo" ADD COLUMN     "allClipsReadyAt" TIMESTAMP(3),
ADD COLUMN     "analysisFinishedAt" TIMESTAMP(3),
ADD COLUMN     "analysisMs" INTEGER,
ADD COLUMN     "firstClipReadyAt" TIMESTAMP(3),
ADD COLUMN     "realtimeFactor" DOUBLE PRECISION;
