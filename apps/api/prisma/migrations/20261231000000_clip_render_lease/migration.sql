-- The render lease gets its own column. It lived in updatedAt, so any other write to a clip during a
-- render (a title, a campaign check) voided the lease and the finished render was thrown away.
ALTER TABLE "ClipJob" ADD COLUMN "renderLeaseAt" TIMESTAMP(3);

-- Renders running during the deploy keep the lease they had.
UPDATE "ClipJob" SET "renderLeaseAt" = "updatedAt" WHERE "executionStatus" = 'RUNNING';

-- CreateIndex
CREATE INDEX "ClipJob_executionStatus_renderLeaseAt_idx" ON "ClipJob"("executionStatus", "renderLeaseAt");
