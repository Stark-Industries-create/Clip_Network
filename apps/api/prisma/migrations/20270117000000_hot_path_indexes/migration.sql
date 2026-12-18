-- Indexes for the lists the app polls: the calendar's post list (workspace, newest first), pipeline status and
-- recordings lists (workspace, newest first), "has a moment to pick" lookups of highlights by recording, and the
-- notification bell's newest-first list. Generated with prisma migrate diff.
-- CreateIndex
CREATE INDEX "PublishPost_workspaceId_createdAt_idx" ON "PublishPost"("workspaceId", "createdAt");

-- CreateIndex
CREATE INDEX "ChannelVideo_workspaceId_detectedAt_idx" ON "ChannelVideo"("workspaceId", "detectedAt");

-- CreateIndex
CREATE INDEX "Highlight_channelVideoId_idx" ON "Highlight"("channelVideoId");

-- CreateIndex
CREATE INDEX "Notification_userId_workspaceId_createdAt_idx" ON "Notification"("userId", "workspaceId", "createdAt");

