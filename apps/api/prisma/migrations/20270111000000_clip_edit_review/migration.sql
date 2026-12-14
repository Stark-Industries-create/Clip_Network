-- Editorial checks measured from each render's edit plan (hook, framing, visual change, ending, caption pace).
ALTER TABLE "ClipJob" ADD COLUMN "editReviewJson" TEXT;
