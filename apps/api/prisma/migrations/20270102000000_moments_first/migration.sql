-- Moments-first clipping: videos are grouped by kind, analysis stores moments, and a person picks which to render.
ALTER TABLE "ChannelVideo" ADD COLUMN "kind" TEXT NOT NULL DEFAULT 'VIDEO';
ALTER TABLE "Workspace" ADD COLUMN "clipMode" TEXT NOT NULL DEFAULT 'AUTOPILOT';
ALTER TABLE "Highlight" ADD COLUMN "clipDataJson" TEXT;

-- Existing videos: the kind is inferred from what is already known (live state, where it was found, its length).
UPDATE "ChannelVideo" SET "kind" = 'LIVE' WHERE "detectionStatus" IN ('LIVE', 'FINALIZING');
UPDATE "ChannelVideo" SET "kind" = 'STREAM'
  WHERE "kind" = 'VIDEO' AND "detectionSource" IN ('TWITCH_REPLAY_MONITOR', 'KICK_REPLAY_MONITOR');
UPDATE "ChannelVideo" SET "kind" = 'SHORT' WHERE "kind" = 'VIDEO' AND "durationSec" > 0 AND "durationSec" < 180;

-- New workspaces start moments-first (set when they are created). Existing ones that chose automatic approval or
-- posting keep clipping everything automatically; the rest move to moments-first too.
UPDATE "Workspace" SET "clipMode" = 'MOMENTS' WHERE "autoApproveAfterHours" IS NULL AND "autoPublishEnabled" = false;
