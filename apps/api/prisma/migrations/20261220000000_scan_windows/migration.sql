-- One window of a recording scan shared by every idle worker (engines/editing/shared-scan.ts).
CREATE TABLE "ScanWindow" (
    "id" TEXT NOT NULL,
    "analysisKey" TEXT NOT NULL,
    "windowIndex" INTEGER NOT NULL,
    "rank" INTEGER NOT NULL,
    "status" TEXT NOT NULL DEFAULT 'QUEUED',
    "leaseUntil" TIMESTAMP(3),
    "owner" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "ScanWindow_pkey" PRIMARY KEY ("id")
);

CREATE UNIQUE INDEX "ScanWindow_analysisKey_windowIndex_key" ON "ScanWindow"("analysisKey", "windowIndex");
CREATE INDEX "ScanWindow_status_leaseUntil_idx" ON "ScanWindow"("status", "leaseUntil");
