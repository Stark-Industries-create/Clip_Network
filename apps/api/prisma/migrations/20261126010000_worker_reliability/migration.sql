-- When a render finished. Autopilot measures "ready since" from it, so later edits do not restart the window.
ALTER TABLE "ClipJob" ADD COLUMN "completedAt" TIMESTAMP(3);
-- Existing completed clips: their last update is the best estimate of when they finished.
UPDATE "ClipJob" SET "completedAt" = "updatedAt" WHERE "executionStatus" = 'COMPLETED';

-- Failed metrics fetches in a row; scheduled checks stop after a few so a broken post is not retried forever.
ALTER TABLE "PublishPost" ADD COLUMN "metricsFailures" INTEGER NOT NULL DEFAULT 0;
