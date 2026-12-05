-- Country codes for the admin globe: looked up on the server, stored as two letters only.
ALTER TABLE "User" ADD COLUMN "signupCountry" TEXT;
ALTER TABLE "Session" ADD COLUMN "country" TEXT;
ALTER TABLE "SubscriptionInvoice" ADD COLUMN "country" TEXT;

-- CreateIndex
CREATE INDEX "Session_createdAt_idx" ON "Session"("createdAt");

-- CreateIndex
CREATE INDEX "SubscriptionInvoice_createdAt_idx" ON "SubscriptionInvoice"("createdAt");
