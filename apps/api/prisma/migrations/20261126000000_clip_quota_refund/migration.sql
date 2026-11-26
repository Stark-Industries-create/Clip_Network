-- When a clip took one of the month's clips. Cleared when a clip that never produced media is refunded.
ALTER TABLE "ClipJob" ADD COLUMN "quotaChargedAt" TIMESTAMP(3);
-- Every existing clip was charged when it was created.
UPDATE "ClipJob" SET "quotaChargedAt" = "createdAt";
