-- Who can see uploads on accounts whose platform supports it (YouTube): public, unlisted or private.
ALTER TABLE "SocialAccount" ADD COLUMN "visibility" TEXT NOT NULL DEFAULT 'public';
-- Why a plan limit held a recording back, so it can resume automatically after an upgrade.
ALTER TABLE "ChannelVideo" ADD COLUMN "planHold" TEXT;
-- Worker liveness for the in-app pipeline status.
CREATE TABLE "WorkerHeartbeat" (
  "id" TEXT NOT NULL,
  "seenAt" TIMESTAMP(3) NOT NULL,
  "activeTasks" INTEGER NOT NULL DEFAULT 0,
  CONSTRAINT "WorkerHeartbeat_pkey" PRIMARY KEY ("id")
);
-- Recordings held back before planHold existed carry only the message; mark them so they can resume.
UPDATE "ChannelVideo" SET "planHold" = 'RECORDING_LENGTH'
  WHERE "planHold" IS NULL AND "clipJobId" IS NULL AND "automationError" LIKE '%longer than the plan allows%';
UPDATE "ChannelVideo" SET "planHold" = 'ANALYSIS_HOURS'
  WHERE "planHold" IS NULL AND "clipJobId" IS NULL
    AND ("automationError" LIKE '%exceeds the analysis hours left%' OR "automationError" LIKE '%hours of recording analysis are used up%');
-- Recordings that were analyzed but produced no clips used to show no reason.
UPDATE "ChannelVideo" SET "automationError" = 'No moment in this video matched the creator''s rules, so nothing was clipped. Edit the creator''s rules to clip videos like this.'
  WHERE "detectionStatus" = 'SKIPPED' AND "automationError" IS NULL AND "analysisCostJson" <> '{}';
-- Autopilot: approve compliant clips nobody reviewed within this many hours (NULL = never).
ALTER TABLE "Workspace" ADD COLUMN "autoApproveAfterHours" INTEGER;
