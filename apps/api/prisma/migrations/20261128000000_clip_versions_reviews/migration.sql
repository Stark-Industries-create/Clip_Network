-- AlterTable
ALTER TABLE "ClipJob" ADD COLUMN     "currentVersion" INTEGER NOT NULL DEFAULT 1,
ADD COLUMN     "thumbnailKey" TEXT;

-- AlterTable
ALTER TABLE "PublishPost" ADD COLUMN     "clipVersion" INTEGER;

-- AlterTable
ALTER TABLE "ComplianceResult" ADD COLUMN     "clipVersion" INTEGER NOT NULL DEFAULT 1;

-- CreateTable
CREATE TABLE "ClipVersion" (
    "id" TEXT NOT NULL,
    "workspaceId" TEXT NOT NULL,
    "clipId" TEXT NOT NULL,
    "version" INTEGER NOT NULL,
    "kind" TEXT NOT NULL DEFAULT 'EDIT',
    "editSpecJson" TEXT NOT NULL DEFAULT '{}',
    "captionsJson" TEXT,
    "renderStatus" TEXT NOT NULL DEFAULT 'QUEUED',
    "renderAttempts" INTEGER NOT NULL DEFAULT 0,
    "errorMessage" TEXT,
    "outputKey" TEXT,
    "thumbnailKey" TEXT,
    "durationSec" DOUBLE PRECISION NOT NULL,
    "createdById" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "ClipVersion_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "ReviewEvent" (
    "id" TEXT NOT NULL,
    "workspaceId" TEXT NOT NULL,
    "clipId" TEXT NOT NULL,
    "clipVersion" INTEGER NOT NULL,
    "actorId" TEXT,
    "action" TEXT NOT NULL,
    "notes" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "ReviewEvent_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "ClipVersion_workspaceId_renderStatus_idx" ON "ClipVersion"("workspaceId", "renderStatus");

-- CreateIndex
CREATE UNIQUE INDEX "ClipVersion_clipId_version_key" ON "ClipVersion"("clipId", "version");

-- CreateIndex
CREATE INDEX "ReviewEvent_clipId_createdAt_idx" ON "ReviewEvent"("clipId", "createdAt");

-- CreateIndex
CREATE INDEX "ReviewEvent_workspaceId_createdAt_idx" ON "ReviewEvent"("workspaceId", "createdAt");

-- AddForeignKey
ALTER TABLE "ClipVersion" ADD CONSTRAINT "ClipVersion_workspaceId_fkey" FOREIGN KEY ("workspaceId") REFERENCES "Workspace"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ClipVersion" ADD CONSTRAINT "ClipVersion_clipId_fkey" FOREIGN KEY ("clipId") REFERENCES "ClipJob"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ReviewEvent" ADD CONSTRAINT "ReviewEvent_workspaceId_fkey" FOREIGN KEY ("workspaceId") REFERENCES "Workspace"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ReviewEvent" ADD CONSTRAINT "ReviewEvent_clipId_fkey" FOREIGN KEY ("clipId") REFERENCES "ClipJob"("id") ON DELETE CASCADE ON UPDATE CASCADE;

