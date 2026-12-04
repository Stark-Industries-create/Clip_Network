-- YouTube analyses made with spoken language "auto" before the caption fix could have read an auto-dubbed
-- track (for example Arabic captions on an English video). Marking them PENDING makes the next request for
-- that recording analyse it again (sharedAnalysis reuses only READY rows); clips already made are unchanged.
UPDATE "RecordingAnalysis" SET "status" = 'PENDING', "leaseUntil" = NULL
  WHERE "platform" = 'YOUTUBE' AND "spokenLanguage" = 'auto' AND "status" = 'READY';
