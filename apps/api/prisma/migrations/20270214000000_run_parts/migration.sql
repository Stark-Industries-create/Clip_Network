-- Which parts of a long recording were charged and checked (run-parts.ts). Empty: checked in one go, as before.
ALTER TABLE "ChannelVideo" ADD COLUMN "partsJson" TEXT;
