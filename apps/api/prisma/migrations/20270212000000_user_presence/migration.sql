-- When each signed-in person last used the app: the admin console's "Online now".
CREATE TABLE "UserPresence" (
    "userId" TEXT NOT NULL,
    "seenAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "UserPresence_pkey" PRIMARY KEY ("userId")
);

CREATE INDEX "UserPresence_seenAt_idx" ON "UserPresence"("seenAt");

ALTER TABLE "UserPresence" ADD CONSTRAINT "UserPresence_userId_fkey" FOREIGN KEY ("userId") REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE;
