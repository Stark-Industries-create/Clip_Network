-- When a person asked for a recording by hand. The worker analyses those even while the creator's automatic
-- clipping is off; everything else of that creator keeps waiting.
ALTER TABLE "ChannelVideo" ADD COLUMN "requestedAt" TIMESTAMP(3);

-- Twitch's "still processing" picture (a question mark) was stored as if it were the recording's own. Without it
-- the app shows a frame of a clip instead, and the worker looks up the real picture.
UPDATE "ChannelVideo" SET "thumbnailUrl" = NULL WHERE "thumbnailUrl" LIKE '%/404_processing%';
