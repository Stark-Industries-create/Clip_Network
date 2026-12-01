-- Invariants the code keeps (property-tested in properties.test.ts and property-models.test.ts), now also refused
-- by the database itself, so a future bug fails loudly instead of storing a negative quota or a broken counter.
ALTER TABLE "Workspace" ADD CONSTRAINT "Workspace_clipsUsedThisPeriod_nonnegative" CHECK ("clipsUsedThisPeriod" >= 0);
ALTER TABLE "Workspace" ADD CONSTRAINT "Workspace_analysisSecondsUsed_nonnegative" CHECK ("analysisSecondsUsed" >= 0);
ALTER TABLE "Workspace" ADD CONSTRAINT "Workspace_monthlyClipLimit_nonnegative" CHECK ("monthlyClipLimit" >= 0);
ALTER TABLE "SubscriptionInvoice" ADD CONSTRAINT "SubscriptionInvoice_amountCents_nonnegative" CHECK ("amountCents" >= 0);
ALTER TABLE "ClipJob" ADD CONSTRAINT "ClipJob_renderAttempts_nonnegative" CHECK ("renderAttempts" >= 0);
ALTER TABLE "ClipVersion" ADD CONSTRAINT "ClipVersion_renderAttempts_nonnegative" CHECK ("renderAttempts" >= 0);
ALTER TABLE "ChannelVideo" ADD CONSTRAINT "ChannelVideo_automationFailures_nonnegative" CHECK ("automationFailures" >= 0);
ALTER TABLE "ChannelVideo" ADD CONSTRAINT "ChannelVideo_analysisProgress_fraction" CHECK ("analysisProgress" IS NULL OR ("analysisProgress" >= 0 AND "analysisProgress" <= 1));
