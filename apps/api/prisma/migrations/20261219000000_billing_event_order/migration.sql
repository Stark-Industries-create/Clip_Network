-- Paddle delivers webhooks in any order: only an event newer than the last one applied may change the plan.
ALTER TABLE "Workspace" ADD COLUMN     "billingEventAt" TIMESTAMP(3);
