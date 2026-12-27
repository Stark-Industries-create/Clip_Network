import { writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createPrismaClient } from './db.js';
import { startBackgroundMonitorScheduler } from './integrations/scheduler.js';
import { scanWorkspaceChannels } from './engines/editing/channel-monitor.js';

import { getSourceConnectorConfig, syncSourceConnectorSubscriptions } from './integrations/source-connector.js';
import { hostedTranscriptionOff, hostedTranscriptionOrNull } from './integrations/hosted-transcription.js';
import { getHighlightLlmConfig } from './integrations/llm-highlights.js';
import { getS3StorageConfig } from './integrations/storage.js';
import { publishClipPost, reconcileSubmittedPosts, releaseHeldPosts } from './engines/distribution/publish-clip.js';
import { createRecordingAnalyzer } from './engines/editing/recording-analysis.js';
import { releaseRunningAnalyses, setAsideUnasked } from './engines/editing/source-automation.js';
import { createScanHelper } from './engines/editing/shared-scan.js';
import { failExhaustedRenders, releaseRunningRenders } from './engines/editing/render-clip.js';
import { failExhaustedVersionRenders } from './engines/editing/clip-versions.js';
import { startEditorFrameLoop } from './engines/editing/editor-frames.js';
import { refreshMissingPictures } from './engines/editing/recording-pictures.js';
import { refreshWaitingCaptions } from './engines/trends/refresh-captions.js';
import { discoverRecordings } from './engines/editing/recording-sources.js';
import { parseWorkerQueues, SHUTDOWN_DEADLINE_MS, startWorkerPool, sweepStaleTempDirs } from './services/worker-pool.js';
import { watchingAllowed } from './billing-period.js';
import { autoApproveClips, logSafeError, recordWorkerHeartbeat, resumePlanHolds } from './engines/distribution/pipeline.js';
import { checkYouTubeSourceTools, youTubeLiveState } from './engines/editing/youtube-source.js';
import { ensureDefaultCampaigns, runCampaignEngine } from './engines/campaign/service.js';
import { pruneEngineEvents } from './engines/events.js';
import { runRankingFit } from './services/ranking-weights.js';
import { pruneRankingData } from './services/ranking-retention.js';
import { listenForWork } from './services/work-notify.js';
import { runNotificationPass } from './services/notifications.js';
import { runDeletionPass } from './services/data-deletion.js';
import { runApprovalReminders } from './services/approval-reminder.js';
import { runLifecycleEmails } from './services/lifecycle-emails.js';
import { runReferralRewards } from './services/referrals.js';
import { queueMetrics, recordWorkerStages, stageSummary } from './services/queue-metrics.js';
import { startMediaRetention } from './services/media-retention.js';
import { startUptimePings } from './services/uptime-ping.js';
import { installProcessErrorHandlers, reportError } from './services/error-monitor.js';

import { assertProductionConfig } from './production-config.js';
import { loadPlatformSettings, refreshPlatformSettings } from './platform-settings.js';

assertProductionConfig('worker');
installProcessErrorHandlers('worker');
const prisma = createPrismaClient('worker');
// Integration credentials saved by a super admin (social logins, email) override the environment.
await loadPlatformSettings(prisma);
setInterval(() => void refreshPlatformSettings(prisma), 30_000).unref();
const automationEnabled = process.env['SOURCE_AUTOMATION_ENABLED'] === 'true';
const storage = getS3StorageConfig();
const connector = getSourceConnectorConfig();
// Transcription for recordings without captions (Twitch, Kick) and for exact clip edges: a hosted
// Whisper API for paid plans and a Free workspace's first video when configured, local whisper otherwise (and as
// the hosted API's fallback; recording-analysis.ts transcriptionRouteFor). Its key can be saved in the admin while
// this runs, so the analyzer asks for it for each recording.
const whisperModel = (process.env['RECORDING_WHISPER_MODEL'] || process.env['YOUTUBE_WHISPER_MODEL'])?.trim() || undefined;
const asr = hostedTranscriptionOrNull();
// Half a configuration saved in the admin must not stop the worker: it runs without the service and says so.
if (!asr && !hostedTranscriptionOff() && (process.env['TRANSCRIPTION_API_URL'] || process.env['TRANSCRIPTION_API_KEY'])) {
  console.warn('Hosted transcription is not used: it needs a valid HTTPS address and an API key');
}
// Optional LLM ranking of viral moments; the rule-based ranking is used without it.
const llm = getHighlightLlmConfig();
const concurrency = Math.min(32, Math.max(1, Number(process.env['WORKER_CONCURRENCY'] ?? 2) || 2));
// Which work this process takes; empty means all (one worker does everything, as before).
const queues = parseWorkerQueues(process.env['WORKER_QUEUES']);
const upkeep = queues.has('upkeep');
const takesTasks = ['publish', 'render', 'analysis', 'metrics'].some((queue) => queues.has(queue as never));
if (automationEnabled && !storage) throw new Error('Source automation requires S3 storage');
if (connector && !automationEnabled) throw new Error('Enable source automation before configuring a connector');
if ((whisperModel || asr) && !automationEnabled) throw new Error('Recording analysis requires source automation');
if (llm && !whisperModel && !asr) throw new Error('LLM ranking needs a transcription source (local whisper model or hosted API)');
if (whisperModel || asr) await checkYouTubeSourceTools(whisperModel);
// Optional faster models for the whole-recording scan; clip edges and captions keep the main model.
const scanModelPath = process.env['WHISPER_SCAN_MODEL']?.trim() || undefined;
const scanModelPathEn = process.env['WHISPER_SCAN_MODEL_EN']?.trim() || undefined;
const analyzer = whisperModel || asr ? createRecordingAnalyzer({ modelPath: whisperModel, scanModelPath, scanModelPathEn, asr: hostedTranscriptionOrNull, llm, prisma }) : undefined;
// An idle worker helps transcribe recordings other workers are analysing (shared-scan.ts).
const helper = storage && whisperModel && queues.has('analysis')
  ? createScanHelper({ prisma, storage, modelPath: whisperModel, scanModelPath, scanModelPathEn }) : undefined;

const log = (event: Record<string, unknown>) =>
  console.log(JSON.stringify({ level: 'info', service: '@clip-network/worker', ...event }));
// Work directories left behind by a worker that was killed mid-render or mid-analysis.
const swept = await sweepStaleTempDirs();
if (swept) log({ event: 'STALE_TMP_SWEPT', removed: swept });

log({ event: 'WORKER_STARTED', intervalMs: Number(process.env['CHANNEL_MONITOR_INTERVAL_MS'] ?? 300_000), concurrency, queues: [...queues], analyzer: !!analyzer,
  localWhisper: !!whisperModel, hostedTranscription: !!asr, llmRanking: !!llm });

// Analysis, rendering and publishing run in a fair, plan-limited pool. Run more worker processes to scale out.
const pool = automationEnabled && storage && takesTasks
  ? startWorkerPool({ prisma, storage, analyzer, helper, queues, concurrency, log, onHeartbeat: (activeTasks) => heartbeat(activeTasks) })
  : undefined;
// New work wakes the pool at once over Postgres LISTEN/NOTIFY; polling stays as the fallback (work-notify.ts).
const stopWorkNotify = pool ? listenForWork(() => pool.wake(), { log }) : null;
// Exact frames for the editor's paused preview, made beside the pool so a person never waits behind renders.
const stopFrames = storage && queues.has('render') ? startEditorFrameLoop({ prisma, storage }) : undefined;

/** Liveness for the container health check (file) and for users (database), with the real number of running tasks. */
async function heartbeat(activeTasks?: number): Promise<void> {
  const active = activeTasks ?? pool?.activeTasks() ?? 0;
  // The database row comes first and the file only after it: a worker that cannot reach the database
  // does no useful work, so its health check must go stale and let Docker restart it.
  try {
    // Lets the app tell users when clipping is stopped rather than just slow.
    await recordWorkerHeartbeat(prisma, active);
  } catch (error) {
    console.error('Worker heartbeat could not be recorded', logSafeError(error));
    return;
  }
  await writeFile(join(tmpdir(), 'clip-network-worker-heartbeat'), String(Date.now()));
}

// Campaign engine: checks every finished clip against its campaigns within seconds. It runs whether or
// not source automation is on, because manually made clips need a verdict too. Upkeep workers only.
if (upkeep) {
  const createdDefaults = await ensureDefaultCampaigns(prisma);
  if (createdDefaults) log({ event: 'DEFAULT_CAMPAIGNS_CREATED', count: createdDefaults });
}
let campaignPass: Promise<unknown> | undefined;
const campaignTimer = setInterval(() => {
  if (!upkeep || campaignPass || shuttingDown) return;
  campaignPass = runCampaignEngine(prisma, log)
    .then((evaluated) => { if (evaluated) log({ event: 'CLIPS_EVALUATED', count: evaluated }); })
    .catch((error) => { console.error('Campaign engine pass failed', logSafeError(error)); void reportError(error, 'worker', { where: 'campaign-engine' }); })
    .finally(() => { campaignPass = undefined; });
}, 5_000);
// Notifications: clips waiting for review, failed clips and posts, plans nearly used up. In the app for
// everyone who can act on them; emailed per each person's preferences.
let notificationPass: Promise<unknown> | undefined;
const notificationTimer = setInterval(() => {
  if (!upkeep || notificationPass || shuttingDown) return;
  notificationPass = runNotificationPass(prisma)
    .then(({ created, emailed }) => { if (created || emailed) log({ event: 'NOTIFICATIONS', created, emailed }); })
    .catch((error) => { console.error('Notification pass failed', logSafeError(error)); void reportError(error, 'worker', { where: 'notifications' }); })
    .finally(() => { notificationPass = undefined; });
}, 30_000);
// The one reminder to approved waitlist people with no account yet (services/approval-reminder.ts): every 30 minutes.
let reminderPass: Promise<unknown> | undefined;
const reminderTimer = setInterval(() => {
  if (!upkeep || reminderPass || shuttingDown) return;
  reminderPass = runApprovalReminders(prisma)
    .then(({ reminded }) => { if (reminded) log({ event: 'APPROVAL_REMINDERS', reminded }); })
    .catch((error) => { console.error('Approval reminder pass failed', logSafeError(error)); void reportError(error, 'worker', { where: 'approval-reminders' }); })
    .finally(() => { reminderPass = undefined; });
}, 30 * 60_000);
// Onboarding nudges, the Monday summary, unfinished checkouts and win-back emails (services/lifecycle-emails.ts), and referral rewards
// (services/referrals.ts): every 30 minutes, each email and reward at most once.
let lifecyclePass: Promise<unknown> | undefined;
const lifecycleTimer = setInterval(() => {
  if (!upkeep || lifecyclePass || shuttingDown) return;
  lifecyclePass = Promise.all([runLifecycleEmails(prisma), runReferralRewards(prisma)])
    .then(([emails, referrals]) => {
      if (emails.nudges || emails.digests || emails.winbacks || emails.checkouts) log({ event: 'LIFECYCLE_EMAILS', ...emails });
      if (referrals.rewarded) log({ event: 'REFERRAL_REWARDS', ...referrals });
    })
    .catch((error) => { console.error('Lifecycle pass failed', logSafeError(error)); void reportError(error, 'worker', { where: 'lifecycle' }); })
    .finally(() => { lifecyclePass = undefined; });
}, 30 * 60_000);
// Deletions whose grace period is over: upkeep workers, every ten minutes.
let deletionPass: Promise<unknown> | undefined;
const deletionTimer = setInterval(() => {
  if (!upkeep || deletionPass || shuttingDown) return;
  deletionPass = runDeletionPass(prisma, { storage, logAudit: auditFromWorker })
    .then((result) => { if (result.workspaces || result.accounts || result.failed) log({ event: 'DELETIONS', ...result }); })
    .catch((error) => { console.error('Deletion pass failed', logSafeError(error)); void reportError(error, 'worker', { where: 'data-deletion' }); })
    .finally(() => { deletionPass = undefined; });
}, 10 * 60_000);
async function auditFromWorker(action: string, entityType: string, entityId: string, details: unknown, workspaceId?: string, userId?: string) {
  await prisma.auditLog.create({ data: {
    action, entityType, entityId, details: JSON.stringify(details ?? {}), ...(workspaceId ? { workspaceId } : {}), ...(userId ? { userId } : {}),
  } }).catch((error) => console.error('Audit entry could not be written', logSafeError(error)));
}
const pruneTimer = setInterval(() => { if (upkeep) void pruneEngineEvents(prisma).catch(() => undefined); }, 6 * 3_600_000);
pruneTimer.unref();
// Learned ranking weights (shadow mode: logged next to the rule score, not used to rank). Checked hourly;
// runRankingFit refits only when the last fit is over six hours old, so several upkeep replicas do not repeat it.
let rankingPass: Promise<unknown> | undefined;
const rankingTimer = setInterval(() => {
  if (!upkeep || rankingPass || shuttingDown) return;
  rankingPass = runRankingFit(prisma)
    .then((result) => { if (result.status !== 'RECENT') log({ event: 'RANKING_WEIGHTS', ...result }); })
    .catch((error) => { console.error('Ranking weights fit failed', logSafeError(error)); void reportError(error, 'worker', { where: 'ranking-weights' }); })
    .finally(() => { rankingPass = undefined; });
}, 3_600_000);
rankingTimer.unref();
// Ranking data retention, daily (and ten minutes after start, so frequent deploys never skip it): decisions and
// metric snapshots over 90 days old that the workspace's last fit has already used (ranking-retention.ts).
const pruneRanking = () => {
  if (!upkeep || shuttingDown) return;
  void pruneRankingData(prisma)
    .then((result) => { if (result.rankDecisions || result.metricSnapshots) log({ event: 'RANKING_DATA_PRUNED', ...result }); })
    .catch((error) => { console.error('Ranking data pruning failed', logSafeError(error)); void reportError(error, 'worker', { where: 'ranking-retention' }); });
};
setTimeout(pruneRanking, 10 * 60_000).unref();
setInterval(pruneRanking, 24 * 3_600_000).unref();
// Queue health once a minute: every worker logs its own stage times; upkeep workers add the shared queue snapshot
// (depth, oldest wait, running jobs, replicas). The same snapshot is on GET /api/v1/admin/queue.
const queueMetricsTimer = setInterval(() => {
  void (upkeep ? queueMetrics(prisma) : Promise.resolve(null))
    .then((queue) => log({ event: 'QUEUE_METRICS', activeTasks: pool?.activeTasks() ?? 0, concurrency, ...(queue ? { queue } : {}), stages: stageSummary() }))
    .catch((error) => console.error('Queue metrics failed', logSafeError(error)));
  // The same stage times on this worker's heartbeat row, for the admin queue view.
  void recordWorkerStages(prisma).catch((error) => console.error('Stage times could not be saved', logSafeError(error)));
}, 60_000);
queueMetricsTimer.unref();
// Media retention (daily, upkeep workers only) and the external uptime heartbeat (HEALTHCHECK_PING_URL).
// Both timers are unref'd; shutdown exits the process.
if (upkeep) startMediaRetention({ prisma, storage, log, onError: (error) => void reportError(error, 'worker', { where: 'media-retention' }) });
startUptimePings(prisma, log);

// Discovery is cheap (listings only), so it runs for every workspace on an interval. Upkeep workers only;
// the others still report that they are alive.
const aliveTimer = upkeep ? undefined : setInterval(() => void heartbeat(), 60_000);
const stopDiscovery = !upkeep ? async () => { if (aliveTimer) clearInterval(aliveTimer); } : startBackgroundMonitorScheduler(prisma, async (workspaceId) => {
  const result = await scanWorkspaceChannels({
    prisma,
    workspaceId,
    connectorManaged: connector?.workspaceId === workspaceId,
    ...(analyzer ? { discoverReplays: discoverRecordings, checkLive: youTubeLiveState } : {}),
  });
  await reconcileSubmittedPosts(prisma, workspaceId);
  // Automatic posts the posting pause held: sent once posting is on again (does nothing while paused).
  const released = await releaseHeldPosts(prisma, (postId, ws) => publishClipPost(prisma, postId, ws), 25, workspaceId);
  if (released) log({ event: 'HELD_POSTS_RELEASED', workspaceId, count: released });
  const exhausted = await failExhaustedRenders(prisma, workspaceId) + await failExhaustedVersionRenders(prisma, workspaceId);
  if (exhausted) log({ event: 'RENDERS_GIVEN_UP', workspaceId, count: exhausted });
  if (!await watchingAllowed(prisma, workspaceId)) {
    const aside = await setAsideUnasked(prisma, workspaceId);
    if (aside) log({ event: 'UNASKED_RECORDINGS_SET_ASIDE', workspaceId, count: aside });
  }
  // An upgrade, Creem payment or new month may have made room for recordings a plan limit held back.
  const resumed = await resumePlanHolds(prisma, workspaceId);
  if (resumed) log({ event: 'PLAN_HOLDS_RESUMED', workspaceId, resumed });
  // Autopilot: approve clips nobody reviewed in time; the publishing step then posts them.
  const autoApproved = await autoApproveClips(prisma, workspaceId);
  if (autoApproved.length) log({ event: 'CLIPS_AUTO_APPROVED', workspaceId, count: autoApproved.length });
  if (result) log({ event: 'WORKSPACE_SCAN_TICK', workspaceId, creatorsScanned: result.creatorsScanned, detected: result.detectedVideos.length });
}, connector ? () => syncSourceConnectorSubscriptions(prisma, connector) : undefined,
async ({ failedWorkspaces }) => {
  if (failedWorkspaces) log({ event: 'DISCOVERY_TICK_PARTIAL', failedWorkspaces });
  await heartbeat();
  // Not awaited: a slow platform must not hold up the next check or a shutdown.
  if (analyzer) {
    void refreshMissingPictures(prisma)
      .then((found) => { if (found) log({ event: 'RECORDING_PICTURES_FOUND', count: found }); })
      .catch((error) => console.error('Recording pictures could not be refreshed', logSafeError(error)));
    void refreshWaitingCaptions(prisma)
      .then((count) => { if (count) log({ event: 'WAITING_CAPTIONS_REFRESHED', count }); })
      .catch((error) => console.error('Waiting captions could not be refreshed', logSafeError(error)));
  }
});

let shuttingDown = false;
async function shutdown(signal: string) {
  if (shuttingDown) {
    // A second signal means "stop now": running tasks' leases expire and another worker retries them.
    log({ event: 'SHUTDOWN_FORCED', signal });
    process.exit(1);
  }
  shuttingDown = true;
  clearInterval(campaignTimer);
  await stopWorkNotify?.();
  clearInterval(notificationTimer);
  clearInterval(deletionTimer);
  clearInterval(reminderTimer);
  clearInterval(lifecycleTimer);
  await campaignPass;
  log({ event: 'SHUTDOWN', signal, activeTasks: pool?.activeTasks() ?? 0 });
  let timer: NodeJS.Timeout | undefined;
  const finished = await Promise.race([
    Promise.all([stopDiscovery(), pool ? pool(SHUTDOWN_DEADLINE_MS) : true, stopFrames?.()]).then(([, drained]) => drained),
    new Promise<false>((resolve) => { timer = setTimeout(() => resolve(false), SHUTDOWN_DEADLINE_MS + 5_000); }),
  ]);
  clearTimeout(timer);
  if (!finished) {
    const [released, releasedRenders] = await Promise.all([releaseRunningAnalyses().catch(() => 0), releaseRunningRenders().catch(() => 0)]);
    log({ event: 'SHUTDOWN_DEADLINE', deadlineMs: SHUTDOWN_DEADLINE_MS, activeTasks: pool?.activeTasks() ?? 0, releasedAnalyses: released, releasedRenders });
  }
  await prisma.$disconnect().catch(() => undefined);
  process.exit(0);
}

process.on('SIGINT', () => void shutdown('SIGINT'));
process.on('SIGTERM', () => void shutdown('SIGTERM'));
