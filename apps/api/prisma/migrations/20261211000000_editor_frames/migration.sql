-- CreateTable
CREATE TABLE "EditorFrame" (
    "id" TEXT NOT NULL,
    "workspaceId" TEXT NOT NULL,
    "clipId" TEXT NOT NULL,
    "frameKey" TEXT NOT NULL,
    "atSec" DOUBLE PRECISION NOT NULL,
    "status" TEXT NOT NULL DEFAULT 'QUEUED',
    "attempts" INTEGER NOT NULL DEFAULT 0,
    "objectKey" TEXT,
    "errorMessage" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "EditorFrame_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "EditorFrame_frameKey_key" ON "EditorFrame"("frameKey");

-- CreateIndex
CREATE INDEX "EditorFrame_status_createdAt_idx" ON "EditorFrame"("status", "createdAt");

-- CreateIndex
CREATE INDEX "EditorFrame_clipId_idx" ON "EditorFrame"("clipId");

-- AddForeignKey
ALTER TABLE "EditorFrame" ADD CONSTRAINT "EditorFrame_clipId_fkey" FOREIGN KEY ("clipId") REFERENCES "ClipJob"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "EditorFrame" ADD CONSTRAINT "EditorFrame_workspaceId_fkey" FOREIGN KEY ("workspaceId") REFERENCES "Workspace"("id") ON DELETE CASCADE ON UPDATE CASCADE;
