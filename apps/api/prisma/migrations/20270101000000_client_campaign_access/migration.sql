-- CLIENT members: an agency's customer who sees and approves only the clips of assigned campaigns.
ALTER TABLE "WorkspaceInvite" ADD COLUMN "campaignIdsJson" TEXT NOT NULL DEFAULT '[]';

-- CreateTable
CREATE TABLE "ClientCampaignAccess" (
    "memberId" TEXT NOT NULL,
    "campaignId" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "ClientCampaignAccess_pkey" PRIMARY KEY ("memberId","campaignId")
);

-- CreateIndex
CREATE INDEX "ClientCampaignAccess_campaignId_idx" ON "ClientCampaignAccess"("campaignId");

-- AddForeignKey
ALTER TABLE "ClientCampaignAccess" ADD CONSTRAINT "ClientCampaignAccess_memberId_fkey" FOREIGN KEY ("memberId") REFERENCES "WorkspaceMember"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ClientCampaignAccess" ADD CONSTRAINT "ClientCampaignAccess_campaignId_fkey" FOREIGN KEY ("campaignId") REFERENCES "Campaign"("id") ON DELETE CASCADE ON UPDATE CASCADE;
