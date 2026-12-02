-- Wake workers the moment there is work (apps/api/src/services/work-notify.ts): NOTIFY clip_work with the
-- table name whenever a row becomes something a worker picks up. Notifications with the same payload inside one
-- transaction are delivered once, so bulk writes cost one wake-up. Polling remains the fallback.
CREATE OR REPLACE FUNCTION clip_network_notify_work() RETURNS trigger AS $$
BEGIN
  PERFORM pg_notify('clip_work', TG_TABLE_NAME);
  RETURN NULL;
END;
$$ LANGUAGE plpgsql;

-- A recording ready for analysis.
CREATE TRIGGER "ChannelVideo_notify_work"
  AFTER INSERT OR UPDATE OF "detectionStatus", "nextAutomationAttemptAt" ON "ChannelVideo"
  FOR EACH ROW WHEN (NEW."detectionStatus" = 'DETECTED')
  EXECUTE FUNCTION clip_network_notify_work();

-- A clip to render, or an approved clip whose posts can go out.
CREATE TRIGGER "ClipJob_notify_work"
  AFTER INSERT OR UPDATE OF "executionStatus", "approvalStatus" ON "ClipJob"
  FOR EACH ROW WHEN (NEW."executionStatus" = 'QUEUED' OR NEW."approvalStatus" = 'APPROVED')
  EXECUTE FUNCTION clip_network_notify_work();

-- An edited version to render.
CREATE TRIGGER "ClipVersion_notify_work"
  AFTER INSERT OR UPDATE OF "renderStatus" ON "ClipVersion"
  FOR EACH ROW WHEN (NEW."renderStatus" = 'QUEUED')
  EXECUTE FUNCTION clip_network_notify_work();

-- A post waiting to go out (now or at its scheduled time).
CREATE TRIGGER "PublishPost_notify_work"
  AFTER INSERT OR UPDATE OF "status", "scheduledFor" ON "PublishPost"
  FOR EACH ROW WHEN (NEW."status" IN ('AWAITING_APPROVAL', 'SCHEDULED'))
  EXECUTE FUNCTION clip_network_notify_work();
