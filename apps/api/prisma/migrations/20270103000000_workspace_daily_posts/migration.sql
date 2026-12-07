-- A workspace-wide posting pace: at most this many posts per platform per UTC day (empty = no limit).
ALTER TABLE "Workspace" ADD COLUMN "maxPostsPerDay" INTEGER;
