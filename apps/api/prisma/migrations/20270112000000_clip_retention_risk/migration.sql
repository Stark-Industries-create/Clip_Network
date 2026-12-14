-- Where viewers may swipe away, second by second, estimated from each render (speech, silence, picture changes).
ALTER TABLE "ClipJob" ADD COLUMN "retentionRiskJson" TEXT;
