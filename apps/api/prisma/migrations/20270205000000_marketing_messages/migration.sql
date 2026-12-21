-- In-app messages written in admin (Marketing), and who saw, clicked or closed each in-app placement.
CREATE TABLE "Announcement" (
    "id" TEXT NOT NULL,
    "message" TEXT NOT NULL,
    "actionLabel" TEXT,
    "actionPath" TEXT,
    "audience" TEXT NOT NULL DEFAULT 'EVERYONE',
    "goal" TEXT NOT NULL DEFAULT 'CLICK',
    "status" TEXT NOT NULL DEFAULT 'DRAFT',
    "startedAt" TIMESTAMP(3),
    "endedAt" TIMESTAMP(3),
    "createdById" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "Announcement_pkey" PRIMARY KEY ("id")
);

CREATE INDEX "Announcement_status_idx" ON "Announcement"("status");

CREATE TABLE "MarketingImpression" (
    "id" TEXT NOT NULL,
    "placement" TEXT NOT NULL,
    "userId" TEXT NOT NULL,
    "workspaceId" TEXT NOT NULL,
    "seenAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "clickedAt" TIMESTAMP(3),
    "dismissedAt" TIMESTAMP(3),

    CONSTRAINT "MarketingImpression_pkey" PRIMARY KEY ("id")
);

CREATE UNIQUE INDEX "MarketingImpression_placement_userId_key" ON "MarketingImpression"("placement", "userId");
CREATE INDEX "MarketingImpression_placement_seenAt_idx" ON "MarketingImpression"("placement", "seenAt");
CREATE INDEX "MarketingImpression_workspaceId_idx" ON "MarketingImpression"("workspaceId");

ALTER TABLE "MarketingImpression" ADD CONSTRAINT "MarketingImpression_userId_fkey" FOREIGN KEY ("userId") REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "MarketingImpression" ADD CONSTRAINT "MarketingImpression_workspaceId_fkey" FOREIGN KEY ("workspaceId") REFERENCES "Workspace"("id") ON DELETE CASCADE ON UPDATE CASCADE;
