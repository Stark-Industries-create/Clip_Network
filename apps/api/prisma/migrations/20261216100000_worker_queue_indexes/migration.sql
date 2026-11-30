-- Indexes for the worker's hot polling queries (services/worker-pool.ts, services/queue-metrics.ts): which
-- workspaces have ready work (EXISTS per kind), least recently served first, and their running jobs.

-- CreateIndex
CREATE INDEX "ChannelVideo_detectionStatus_nextAutomationAttemptAt_idx" ON "ChannelVideo"("detectionStatus", "nextAutomationAttemptAt");

-- CreateIndex
CREATE INDEX "ChannelVideo_workspaceId_detectionStatus_idx" ON "ChannelVideo"("workspaceId", "detectionStatus");

-- CreateIndex
CREATE INDEX "ClipJob_executionStatus_updatedAt_idx" ON "ClipJob"("executionStatus", "updatedAt");

-- CreateIndex
CREATE INDEX "ClipJob_workspaceId_executionStatus_idx" ON "ClipJob"("workspaceId", "executionStatus");

-- CreateIndex
CREATE INDEX "ClipVersion_renderStatus_updatedAt_idx" ON "ClipVersion"("renderStatus", "updatedAt");

-- CreateIndex
CREATE INDEX "PublishPost_workspaceId_status_idx" ON "PublishPost"("workspaceId", "status");

-- CreateIndex
CREATE INDEX "PublishPost_status_publishedAt_idx" ON "PublishPost"("status", "publishedAt");

-- CreateIndex
CREATE INDEX "Workspace_lastServedAt_idx" ON "Workspace"("lastServedAt");
