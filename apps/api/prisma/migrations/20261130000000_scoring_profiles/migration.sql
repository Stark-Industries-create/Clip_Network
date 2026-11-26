-- CreateTable
CREATE TABLE "ScoringProfile" (
    "id" TEXT NOT NULL,
    "workspaceId" TEXT NOT NULL,
    "durationPreset" TEXT NOT NULL DEFAULT 'AUTO',
    "customMinSec" INTEGER,
    "customMaxSec" INTEGER,
    "weightsJson" TEXT,
    "updatedById" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "ScoringProfile_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "Transcript" (
    "id" TEXT NOT NULL,
    "workspaceId" TEXT NOT NULL,
    "channelVideoId" TEXT NOT NULL,
    "objectKey" TEXT NOT NULL,
    "source" TEXT NOT NULL,
    "language" TEXT,
    "cueCount" INTEGER NOT NULL DEFAULT 0,
    "durationSec" DOUBLE PRECISION NOT NULL DEFAULT 0,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "Transcript_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "Highlight" (
    "id" TEXT NOT NULL,
    "workspaceId" TEXT NOT NULL,
    "channelVideoId" TEXT NOT NULL,
    "clipId" TEXT,
    "startSec" DOUBLE PRECISION NOT NULL,
    "endSec" DOUBLE PRECISION NOT NULL,
    "category" TEXT NOT NULL DEFAULT 'OTHER',
    "scoresJson" TEXT NOT NULL DEFAULT '{}',
    "totalScore" DOUBLE PRECISION NOT NULL DEFAULT 0,
    "rankedBy" TEXT NOT NULL DEFAULT 'RULES',
    "reason" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "Highlight_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "ScoringProfile_workspaceId_key" ON "ScoringProfile"("workspaceId");

-- CreateIndex
CREATE UNIQUE INDEX "Transcript_channelVideoId_key" ON "Transcript"("channelVideoId");

-- CreateIndex
CREATE INDEX "Transcript_workspaceId_idx" ON "Transcript"("workspaceId");

-- CreateIndex
CREATE UNIQUE INDEX "Highlight_clipId_key" ON "Highlight"("clipId");

-- CreateIndex
CREATE INDEX "Highlight_workspaceId_channelVideoId_idx" ON "Highlight"("workspaceId", "channelVideoId");

-- AddForeignKey
ALTER TABLE "ScoringProfile" ADD CONSTRAINT "ScoringProfile_workspaceId_fkey" FOREIGN KEY ("workspaceId") REFERENCES "Workspace"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "Transcript" ADD CONSTRAINT "Transcript_workspaceId_fkey" FOREIGN KEY ("workspaceId") REFERENCES "Workspace"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "Transcript" ADD CONSTRAINT "Transcript_channelVideoId_fkey" FOREIGN KEY ("channelVideoId") REFERENCES "ChannelVideo"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "Highlight" ADD CONSTRAINT "Highlight_workspaceId_fkey" FOREIGN KEY ("workspaceId") REFERENCES "Workspace"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "Highlight" ADD CONSTRAINT "Highlight_channelVideoId_fkey" FOREIGN KEY ("channelVideoId") REFERENCES "ChannelVideo"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "Highlight" ADD CONSTRAINT "Highlight_clipId_fkey" FOREIGN KEY ("clipId") REFERENCES "ClipJob"("id") ON DELETE SET NULL ON UPDATE CASCADE;

