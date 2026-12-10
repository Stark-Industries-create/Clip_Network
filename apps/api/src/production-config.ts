import { invalidLiveClippingSettings } from './engines/editing/live-windows.js';

type Service = 'api' | 'worker';

/** Reject invalid production settings before opening sockets or claiming jobs. */
export function assertProductionConfig(service: Service, env = process.env) {
  if (env.NODE_ENV !== 'production') return;
  const invalid: string[] = [];
  const value = (name: string) => env[name]?.trim() ?? '';
  const requireValue = (name: string) => {
    if (!value(name) || /^(replace|change|example|your)[_-]/i.test(value(name))) invalid.push(name);
  };
  const checkUrl = (name: string, protocols: string[], originOnly = false) => {
    try {
      const url = new URL(value(name));
      if (!protocols.includes(url.protocol) || !url.hostname ||
        (originOnly && (url.username || url.password || url.pathname !== '/' || url.search || url.hash))) invalid.push(name);
    } catch { invalid.push(name); }
  };

  checkUrl('DATABASE_URL', ['postgres:', 'postgresql:']);
  // 64 hex characters, and not the old published example key or any short repeating pattern.
  if (!/^[a-f0-9]{64}$/i.test(value('ENCRYPTION_MASTER_KEY')) || /^(.{1,32})\1+$/i.test(value('ENCRYPTION_MASTER_KEY'))) {
    invalid.push('ENCRYPTION_MASTER_KEY');
  }
  checkUrl('PUBLIC_APP_URL', ['https:'], true);
  // Optional: the public site's own domain when it is not the app's (e.g. apex site, app subdomain).
  if (value('PUBLIC_SITE_URL')) checkUrl('PUBLIC_SITE_URL', ['https:'], true);
  checkUrl('S3_ENDPOINT', ['https:'], true);
  for (const name of ['S3_BUCKET', 'S3_ACCESS_KEY_ID', 'S3_SECRET_ACCESS_KEY']) requireValue(name);
  // Dodo Payments, social logins and email can instead be entered by a super admin (stored encrypted in the
  // database), so they are optional here; values present in the environment must still be well formed.
  const socialProviders = ['FACEBOOK', 'INSTAGRAM', 'YOUTUBE', 'TIKTOK', 'X'];
  for (const provider of socialProviders) {
    const id = `${provider}_CLIENT_ID`;
    const secret = `${provider}_CLIENT_SECRET`;
    if (value(id) || value(secret)) {
      requireValue(id);
      requireValue(secret);
    }
  }
  // Optional: YouTube uploads are declared "not made for kids" unless this says yes.
  if (value('YOUTUBE_MADE_FOR_KIDS') && !['yes', 'no'].includes(value('YOUTUBE_MADE_FOR_KIDS'))) {
    invalid.push('YOUTUBE_MADE_FOR_KIDS');
  }
  if (service === 'api') {
    if (value('RESEND_API_KEY') || value('EMAIL_FROM')) {
      requireValue('RESEND_API_KEY');
      requireValue('EMAIL_FROM');
    }
    if (value('DODO_API_KEY') && (!/^[\w.-]{20,300}$/.test(value('DODO_API_KEY')) || value('DODO_API_KEY').startsWith('pdl_'))) invalid.push('DODO_API_KEY');
    if (value('DODO_WEBHOOK_SECRET') && !value('DODO_WEBHOOK_SECRET').startsWith('whsec_')) invalid.push('DODO_WEBHOOK_SECRET');
    if (value('DODO_ENVIRONMENT') && !['test', 'live'].includes(value('DODO_ENVIRONMENT'))) invalid.push('DODO_ENVIRONMENT');
    for (const name of ['DODO_PRODUCT_STARTER', 'DODO_PRODUCT_PRO', 'DODO_PRODUCT_ENTERPRISE']) {
      if (value(name) && !/^[A-Za-z0-9_-]{4,80}$/.test(value(name))) invalid.push(name);
    }
    if (value('SOURCE_CONNECTOR_WORKSPACE_ID') || value('SOURCE_CONNECTOR_INGRESS_TOKEN')) {
      requireValue('SOURCE_CONNECTOR_WORKSPACE_ID');
      if (value('SOURCE_CONNECTOR_INGRESS_TOKEN').length < 32) invalid.push('SOURCE_CONNECTOR_INGRESS_TOKEN');
    }
  } else {
    const intervalMs = Number(env.CHANNEL_MONITOR_INTERVAL_MS ?? 300_000);
    if (!Number.isSafeInteger(intervalMs) || intervalMs < 30_000) invalid.push('CHANNEL_MONITOR_INTERVAL_MS');
    if (value('SOURCE_CONNECTOR_SUBSCRIPTIONS_URL') || value('SOURCE_CONNECTOR_ADMIN_TOKEN')) {
      requireValue('SOURCE_CONNECTOR_WORKSPACE_ID');
      requireValue('SOURCE_CONNECTOR_ADMIN_TOKEN');
      checkUrl('SOURCE_CONNECTOR_SUBSCRIPTIONS_URL', ['https:']);
      if (value('SOURCE_AUTOMATION_ENABLED') !== 'true') invalid.push('SOURCE_AUTOMATION_ENABLED');
    }
    const concurrency = Number(env.WORKER_CONCURRENCY ?? 2);
    if (!Number.isSafeInteger(concurrency) || concurrency < 1 || concurrency > 32) invalid.push('WORKER_CONCURRENCY');
    // Optional providers: all-or-nothing, and only over HTTPS (transcripts and audio leave the worker).
    if (value('TRANSCRIPTION_API_URL') || value('TRANSCRIPTION_API_KEY')) {
      requireValue('TRANSCRIPTION_API_KEY');
      checkUrl('TRANSCRIPTION_API_URL', ['https:']);
    }
    if (value('HIGHLIGHT_LLM_URL') || value('HIGHLIGHT_LLM_API_KEY') || value('HIGHLIGHT_LLM_MODEL')) {
      requireValue('HIGHLIGHT_LLM_API_KEY');
      requireValue('HIGHLIGHT_LLM_MODEL');
      checkUrl('HIGHLIGHT_LLM_URL', ['https:']);
    }
    // Auto-publish is now a per-workspace setting; the old single-workspace switches must not linger silently.
    for (const removed of ['SOURCE_AUTOMATION_PUBLISH_WORKSPACE_ID', 'YOUTUBE_AUTO_CLIP_WORKSPACE_ID']) {
      if (value(removed)) invalid.push(`${removed} (replaced by workspace settings; remove it)`);
    }
  }

  // Live clipping (docs/LIVE_CLIPPING_PLAN.md): off or youtube, and window settings inside their ranges.
  invalid.push(...invalidLiveClippingSettings(env));
  // Live segments are fetched by Node through the same proxy as yt-dlp; only an http(s) proxy can carry them, and from
  // the server's own address YouTube refuses the stream (signed URLs are tied to the address that asked).
  const firstProxy = (value('YTDLP_PROXY').split(/[\s,]+/)[0] ?? '').toLowerCase();
  if (value('LIVE_CLIPPING').toLowerCase() === 'youtube' && !/^https?:\/\//.test(firstProxy)) {
    invalid.push('LIVE_CLIPPING (needs YTDLP_PROXY to start with an http(s) proxy, such as http://warp:1080)');
  }

  if (invalid.length) throw new Error(`Invalid production ${service} settings: ${[...new Set(invalid)].join(', ')}`);
  // YouTube refuses this server's own address ("Sign in to confirm you're not a bot"), so every YouTube request goes
  // through YTDLP_PROXY (the warp service by default). Going direct is allowed for a test but never silent.
  const proxy = value('YTDLP_PROXY');
  if (proxy && proxy.trim().toLowerCase() === 'off') {
    console.warn(`WARNING (${service}): YTDLP_PROXY=off. YouTube requests leave from this server's own address, which ` +
      'YouTube bot-checks; remove the setting to go through the warp service.');
  }
  // Not fatal (a super admin can also enter the DSN in Admin > Integrations), but loud: without it crashes are only in the logs.
  if (!value('ERROR_MONITOR_DSN')) {
    console.warn(`${'!'.repeat(72)}\nWARNING (${service}): ERROR_MONITOR_DSN is not set. Crashes and failed background passes are NOT ` +
      `reported anywhere but this log.\nSet it in .env.production (or Admin > Integrations > Error monitoring) before launch.\n${'!'.repeat(72)}`);
  }
}
