/**
 * Fills the sample projects new workspaces can try (engines/editing/demo-projects.ts).
 *
 *   npx tsx scripts/seed-demo.ts <channelVideoId> [<channelVideoId> …]
 *
 * Copies each recording and its ready clips into one read-only workspace, "Clip Network samples", made
 * on the first run (the admin console's Samples page does the same). The copies point at the same stored videos, so keep the source clips (do not archive
 * or delete them). Prints the DEMO_WORKSPACE_ID to set on the API.
 */
import { PrismaClient } from '@prisma/client';
import { copyRecordingToSamples } from '../src/engines/editing/demo-projects.js';

async function main() {
  const videoIds = process.argv.slice(2);
  if (!videoIds.length) throw new Error('Pass one or more recording (ChannelVideo) ids to copy.');
  const prisma = new PrismaClient();
  try {
    let workspaceId = '';
    for (const videoId of videoIds) {
      const result = await copyRecordingToSamples(prisma, videoId);
      workspaceId = result.workspaceId;
      console.log(result.copied ? `Copied ${result.copied} clips of "${result.title}".` : `"${result.title}" is already a sample project.`);
    }
    console.log(`DEMO_WORKSPACE_ID=${workspaceId}`);
  } finally {
    await prisma.$disconnect();
  }
}

main().catch((error: unknown) => {
  console.error(error instanceof Error ? error.message : error);
  process.exit(1);
});
