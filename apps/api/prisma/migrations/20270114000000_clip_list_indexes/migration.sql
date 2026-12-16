-- Clip list speed: the review queue and status filters (workspace, review state, render state) and the
-- newest-first list (workspace, made at). Plain CREATE INDEX: the table is small, and migrate deploy runs
-- each migration in a transaction, where CONCURRENTLY is not allowed. IF NOT EXISTS keeps a rerun harmless.
CREATE INDEX IF NOT EXISTS "ClipJob_workspaceId_approvalStatus_executionStatus_idx" ON "ClipJob"("workspaceId", "approvalStatus", "executionStatus");

CREATE INDEX IF NOT EXISTS "ClipJob_workspaceId_createdAt_idx" ON "ClipJob"("workspaceId", "createdAt");
