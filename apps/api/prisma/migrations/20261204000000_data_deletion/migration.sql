-- AlterTable
ALTER TABLE "User" ADD COLUMN     "deletionScheduledAt" TIMESTAMP(3);

-- AlterTable
ALTER TABLE "Workspace" ADD COLUMN     "deletionRequestedById" TEXT,
ADD COLUMN     "deletionScheduledAt" TIMESTAMP(3);

