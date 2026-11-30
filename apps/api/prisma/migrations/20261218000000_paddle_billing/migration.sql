-- Billing moves from Stripe to Paddle: provider-neutral names for the customer and subscription.
ALTER TABLE "Workspace" RENAME COLUMN "stripeCustomerId" TO "billingCustomerId";
ALTER TABLE "Workspace" RENAME COLUMN "stripeSubscriptionId" TO "billingSubscriptionId";

-- Webhooks find the workspace by subscription or customer.
CREATE INDEX "Workspace_billingSubscriptionId_idx" ON "Workspace"("billingSubscriptionId");
CREATE INDEX "Workspace_billingCustomerId_idx" ON "Workspace"("billingCustomerId");
