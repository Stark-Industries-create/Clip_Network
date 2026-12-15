-- The global posting pause: one row; while paused nothing is sent to a social platform.
CREATE TABLE "PostingPause" (
    "id" TEXT NOT NULL DEFAULT 'global',
    "paused" BOOLEAN NOT NULL DEFAULT false,
    "reason" TEXT,
    "changedById" TEXT,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "PostingPause_pkey" PRIMARY KEY ("id")
);
