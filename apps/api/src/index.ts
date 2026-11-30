import { createPrismaClient } from './db.js';
import { buildServer } from './server.js';
import { startBackgroundMonitorScheduler } from './integrations/scheduler.js';

import { reconcileSubmittedPosts } from './engines/distribution/publish-clip.js';

import { assertProductionConfig } from './production-config.js';
import { loadPlatformSettings } from './platform-settings.js';
import { isLiveEmailConfigured } from './integrations/email.js';
import { installProcessErrorHandlers } from './services/error-monitor.js';

assertProductionConfig('api');
installProcessErrorHandlers('api');
const prisma = createPrismaClient('api');
const app = buildServer(prisma);

const port = Number(process.env['PORT'] ?? 4100);
const host = process.env['HOST'] ?? '0.0.0.0';

let stopMonitoring: (() => Promise<void>) | undefined;

prisma.$connect()
  .then(() => loadPlatformSettings(prisma))
  .then(() => {
    // The Resend key may be stored (encrypted) in the Control Center instead of the environment, so a
    // missing key is a loud warning rather than a startup failure; sends report delivered: false meanwhile.
    if (process.env['NODE_ENV'] === 'production' && !isLiveEmailConfigured()) {
      console.warn('No Resend API key is configured (environment or Control Center): verification, reset and billing emails will NOT be sent.');
    }
  })
  .then(() => app.listen({ port, host }))
  .then(() => {
    console.log(`@clip-network/api listening on http://${host}:${port}`);
    stopMonitoring = startBackgroundMonitorScheduler(prisma, async (workspaceId) => {
      await prisma.creatorAccount.updateMany({
        where: { workspaceId, autoMonitorEnabled: true },
        data: { lastPolledAt: new Date() },
      });
      await reconcileSubmittedPosts(prisma, workspaceId);
    });
  })
  .catch((err) => {
    console.error(err);
    process.exit(1);
  });

async function shutdown() {
  try {
    await Promise.all([app.close(), stopMonitoring?.()]);
  } finally {
    await prisma.$disconnect();
  }
}

process.once('SIGTERM', () => void shutdown().catch(() => { process.exitCode = 1; }));
process.once('SIGINT', () => void shutdown().catch(() => { process.exitCode = 1; }));
