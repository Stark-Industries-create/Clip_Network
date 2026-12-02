-- A creator is one channel on one platform: the same handle may be added for Twitch and for YouTube.
-- The new key is looser than the old one, so existing rows always satisfy it.
DROP INDEX "CreatorAccount_workspaceId_handle_key";
CREATE UNIQUE INDEX "CreatorAccount_workspaceId_platform_handle_key" ON "CreatorAccount"("workspaceId", "platform", "handle");
