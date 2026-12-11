-- Funnel measurement: where each account came from, and the one reminder sent to approved people who never registered.
ALTER TABLE "User" ADD COLUMN "signupSource" TEXT;
ALTER TABLE "User" ADD COLUMN "signupReferrer" TEXT;
ALTER TABLE "User" ADD COLUMN "signupUtm" TEXT;
ALTER TABLE "User" ADD COLUMN "signupInvite" TEXT;
ALTER TABLE "WaitlistEntry" ADD COLUMN "approvalReminderAt" TIMESTAMP(3);
