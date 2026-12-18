-- Approval links: someone without an account approves one clip, or asks for changes, from a link a team member made.
-- Only the token's hash is stored; a link works once and for seven days.
CREATE TABLE "ClipReviewLink" (
    "id" TEXT NOT NULL,
    "workspaceId" TEXT NOT NULL,
    "clipId" TEXT NOT NULL,
    "tokenHash" TEXT NOT NULL,
    "createdById" TEXT NOT NULL,
    "expiresAt" TIMESTAMP(3) NOT NULL,
    "usedAt" TIMESTAMP(3),
    "decision" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "ClipReviewLink_pkey" PRIMARY KEY ("id")
);

CREATE UNIQUE INDEX "ClipReviewLink_tokenHash_key" ON "ClipReviewLink"("tokenHash");
CREATE INDEX "ClipReviewLink_clipId_idx" ON "ClipReviewLink"("clipId");
CREATE INDEX "ClipReviewLink_workspaceId_idx" ON "ClipReviewLink"("workspaceId");

ALTER TABLE "ClipReviewLink" ADD CONSTRAINT "ClipReviewLink_workspaceId_fkey" FOREIGN KEY ("workspaceId") REFERENCES "Workspace"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "ClipReviewLink" ADD CONSTRAINT "ClipReviewLink_clipId_fkey" FOREIGN KEY ("clipId") REFERENCES "ClipJob"("id") ON DELETE CASCADE ON UPDATE CASCADE;
