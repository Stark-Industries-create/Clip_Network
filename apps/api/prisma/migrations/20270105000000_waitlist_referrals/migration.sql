-- Waitlist conversion tracking: the country of each sign-up, invite links and the place-in-line page.
ALTER TABLE "WaitlistEntry" ADD COLUMN "country" TEXT;
ALTER TABLE "WaitlistEntry" ADD COLUMN "referralCode" TEXT;
ALTER TABLE "WaitlistEntry" ADD COLUMN "accessToken" TEXT;
ALTER TABLE "WaitlistEntry" ADD COLUMN "referredById" TEXT;
ALTER TABLE "WaitlistEntry" ADD COLUMN "confirmedAt" TIMESTAMP(3);

CREATE UNIQUE INDEX "WaitlistEntry_referralCode_key" ON "WaitlistEntry"("referralCode");
CREATE UNIQUE INDEX "WaitlistEntry_accessToken_key" ON "WaitlistEntry"("accessToken");
CREATE INDEX "WaitlistEntry_referredById_idx" ON "WaitlistEntry"("referredById");
