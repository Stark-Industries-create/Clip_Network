-- AlterTable
ALTER TABLE "Workspace" ADD COLUMN     "defaultEditingStyleId" TEXT;

-- AlterTable
ALTER TABLE "CreatorAccount" ADD COLUMN     "editingStyleId" TEXT;

-- AlterTable
ALTER TABLE "ClipJob" ADD COLUMN     "editingStyleId" TEXT,
ADD COLUMN     "styleJson" TEXT;

-- CreateTable
CREATE TABLE "EditingStyle" (
    "id" TEXT NOT NULL,
    "workspaceId" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "description" TEXT,
    "specJson" TEXT NOT NULL,
    "instructions" TEXT,
    "createdById" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "EditingStyle_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "EditingStyle_workspaceId_name_key" ON "EditingStyle"("workspaceId", "name");

-- AddForeignKey
ALTER TABLE "EditingStyle" ADD CONSTRAINT "EditingStyle_workspaceId_fkey" FOREIGN KEY ("workspaceId") REFERENCES "Workspace"("id") ON DELETE CASCADE ON UPDATE CASCADE;

