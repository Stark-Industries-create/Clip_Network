-- When a recording could first be checked, for the wait of paying customers. Empty means: when it was found.
ALTER TABLE "ChannelVideo" ADD COLUMN "readyAt" TIMESTAMP(3);
