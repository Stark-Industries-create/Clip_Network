-- CreateTable
CREATE TABLE "ClipDraft" (
    "id" TEXT NOT NULL,
    "clipId" TEXT NOT NULL,
    "workspaceId" TEXT NOT NULL,
    "baseVersion" INTEGER NOT NULL,
    "specJson" TEXT NOT NULL,
    "updatedById" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "ClipDraft_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "ClipDraft_clipId_key" ON "ClipDraft"("clipId");

-- CreateIndex
CREATE INDEX "ClipDraft_workspaceId_idx" ON "ClipDraft"("workspaceId");

-- AddForeignKey
ALTER TABLE "ClipDraft" ADD CONSTRAINT "ClipDraft_clipId_fkey" FOREIGN KEY ("clipId") REFERENCES "ClipJob"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ClipDraft" ADD CONSTRAINT "ClipDraft_workspaceId_fkey" FOREIGN KEY ("workspaceId") REFERENCES "Workspace"("id") ON DELETE CASCADE ON UPDATE CASCADE;
