-- Lifecycle emails (sent once per person and key), user referrals with bonus clips, and public clip share links.
CREATE TABLE "LifecycleEmail" (
    "id" TEXT NOT NULL,
    "userId" TEXT NOT NULL,
    "key" TEXT NOT NULL,
    "sentAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "LifecycleEmail_pkey" PRIMARY KEY ("id")
);
CREATE UNIQUE INDEX "LifecycleEmail_userId_key_key" ON "LifecycleEmail"("userId", "key");

ALTER TABLE "Workspace" ADD COLUMN "referralCode" TEXT;
ALTER TABLE "Workspace" ADD COLUMN "referredByWorkspaceId" TEXT;
ALTER TABLE "Workspace" ADD COLUMN "referralRewardedAt" TIMESTAMP(3);
ALTER TABLE "Workspace" ADD COLUMN "bonusClips" INTEGER NOT NULL DEFAULT 0;
CREATE UNIQUE INDEX "Workspace_referralCode_key" ON "Workspace"("referralCode");

ALTER TABLE "ClipJob" ADD COLUMN "shareToken" TEXT;
CREATE UNIQUE INDEX "ClipJob_shareToken_key" ON "ClipJob"("shareToken");
