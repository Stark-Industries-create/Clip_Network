-- The foreign key made in 20261124000000_source_clips had no ON UPDATE rule; the schema asks for CASCADE.
-- DropForeignKey
ALTER TABLE "ClipJob" DROP CONSTRAINT "ClipJob_sourceVideoId_fkey";

-- AddForeignKey
ALTER TABLE "ClipJob" ADD CONSTRAINT "ClipJob_sourceVideoId_fkey" FOREIGN KEY ("sourceVideoId") REFERENCES "ChannelVideo"("id") ON DELETE SET NULL ON UPDATE CASCADE;
