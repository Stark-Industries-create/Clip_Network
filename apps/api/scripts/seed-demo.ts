/**
 * Fills the sample projects new workspaces can try (engines/editing/demo-projects.ts).
 *
 *   npx tsx scripts/seed-demo.ts <channelVideoId> [<channelVideoId> …]
 *
 * Copies each recording and its ready clips into one read-only workspace, "Clip Network samples", made
 * on the first run. The copies point at the same stored videos, so keep the source clips (do not archive
 * or delete them). Prints the DEMO_WORKSPACE_ID to set on the API.
 */
import { PrismaClient } from '@prisma/client';

const SLUG = 'clip-network-samples';

async function main() {
  const videoIds = process.argv.slice(2);
  if (!videoIds.length) throw new Error('Pass one or more recording (ChannelVideo) ids to copy.');
  const prisma = new PrismaClient();
  try {
    const demo = await prisma.workspace.upsert({
      where: { slug: SLUG }, update: {},
      create: { name: 'Clip Network samples', slug: SLUG, planTier: 'FREE', monthlyClipLimit: 0 },
    });
    for (const videoId of videoIds) {
      const source = await prisma.channelVideo.findUnique({ where: { id: videoId }, include: { creator: true } });
      if (!source) throw new Error(`No recording ${videoId}.`);
      const clips = await prisma.clipJob.findMany({
        where: { sourceVideoId: source.id, executionStatus: 'COMPLETED', outputMp4Path: { not: null }, archivedAt: null },
      });
      if (!clips.length) throw new Error(`Recording ${videoId} has no ready clips.`);
      const { creator } = source;
      const demoCreator = await prisma.creatorAccount.upsert({
        where: { workspaceId_handle: { workspaceId: demo.id, handle: creator.handle } },
        update: {},
        create: {
          workspaceId: demo.id, handle: creator.handle, displayName: creator.displayName, platform: creator.platform,
          channelUrl: creator.channelUrl, avatarUrl: creator.avatarUrl, autoMonitorEnabled: false, watchNewRecordings: false,
        },
      });
      const video = await prisma.channelVideo.upsert({
        where: { creatorId_externalVideoId: { creatorId: demoCreator.id, externalVideoId: source.externalVideoId } },
        update: {},
        create: {
          workspaceId: demo.id, creatorId: demoCreator.id, externalVideoId: source.externalVideoId, title: source.title,
          videoUrl: source.videoUrl, thumbnailUrl: source.thumbnailUrl, durationSec: source.durationSec,
          publishedAt: source.publishedAt, detectionSource: 'DEMO_SAMPLE', detectionStatus: 'CLIPPED',
        },
      });
      // Seeded before: leave it as it is.
      if (await prisma.clipJob.count({ where: { sourceVideoId: video.id } })) {
        console.log(`"${source.title}" is already a sample project.`);
        continue;
      }
      for (const clip of clips) {
        const { id: _id, workspaceId: _ws, creatorId: _c, sourceVideoId: _v, createdAt: _at, updatedAt: _up, ...fields } = clip;
        await prisma.clipJob.create({
          data: { ...fields, workspaceId: demo.id, creatorId: demoCreator.id, sourceVideoId: video.id },
        });
      }
      console.log(`Copied ${clips.length} clips of "${source.title}".`);
    }
    console.log(`DEMO_WORKSPACE_ID=${demo.id}`);
  } finally {
    await prisma.$disconnect();
  }
}

main().catch((error: unknown) => {
  console.error(error instanceof Error ? error.message : error);
  process.exit(1);
});
