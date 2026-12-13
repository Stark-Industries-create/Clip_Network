-- Lets a watched channel's Shorts be clipped automatically instead of skipped (off by default, as before).
ALTER TABLE "CreatorAccount" ADD COLUMN "clipShorts" BOOLEAN NOT NULL DEFAULT false;
