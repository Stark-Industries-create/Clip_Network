-- Live chat message counts per 10-second bucket, a highlight signal (docs/HIGHLIGHT_DISCOVERY_PLAN.md, D5).
CREATE TABLE "ChatActivity" (
    "id" TEXT NOT NULL,
    "platform" TEXT NOT NULL,
    "channel" TEXT NOT NULL,
    "bucketStart" TIMESTAMP(3) NOT NULL,
    "messages" INTEGER NOT NULL,

    CONSTRAINT "ChatActivity_pkey" PRIMARY KEY ("id")
);

CREATE UNIQUE INDEX "ChatActivity_platform_channel_bucketStart_key" ON "ChatActivity"("platform", "channel", "bucketStart");
