-- AlterTable
ALTER TABLE "ClipJob" ADD COLUMN     "archivedAt" TIMESTAMP(3);

-- CreateTable
CREATE TABLE "UpkeepCursor" (
    "key" TEXT NOT NULL,
    "at" TIMESTAMP(3) NOT NULL,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "UpkeepCursor_pkey" PRIMARY KEY ("key")
);

