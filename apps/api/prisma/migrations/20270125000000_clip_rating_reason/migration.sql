-- Why a clip pick was marked bad (CLIP_DISLIKE_REASONS); null when not given. Additive.
ALTER TABLE "ClipJob" ADD COLUMN "ratingReason" TEXT;
