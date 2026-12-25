import type { PrismaClient } from '@prisma/client';
import { decryptSecret, encryptSecret } from '@clip-network/shared/crypto';
import { CREEM_API_KEY, CREEM_PRODUCT_ID, CREEM_WEBHOOK_SECRET } from './integrations/creem.js';

/**
 * Integration credentials a super admin can enter in the Control Center instead of the server's
 * environment. Saved values are encrypted in the database and applied over `process.env`, so every
 * integration keeps reading its usual variable. Clearing a saved value restores the environment's.
 */
export type SettingField = { key: string; label: string; secret: boolean; pattern?: RegExp; hint?: string;
  /** A switch instead of a text box: one of these, the first when nothing is saved. */
  options?: { value: string; label: string; note: string }[] };
export type SettingGroup = { id: string; title: string; description: string; docsUrl?: string; fields: SettingField[] };

const oauth = (prefix: string, idLabel = 'Client ID', secretLabel = 'Client secret'): SettingField[] => [
  { key: `${prefix}_CLIENT_ID`, label: idLabel, secret: false, pattern: /^[\w.\-:]{4,200}$/ },
  { key: `${prefix}_CLIENT_SECRET`, label: secretLabel, secret: true, pattern: /^\S{8,300}$/ },
];

export const SETTING_GROUPS: SettingGroup[] = [
  {
    id: 'creem', title: 'Creem',
    description: 'Creem takes payments from customers and handles sales tax and VAT for us. In the Creem dashboard, open Developers > API keys, create a key with full access and paste it below (not a test key on the live site: with one, anyone could get a paid plan with a test card). Check connection finds the Starter, Pro and Enterprise products by their price, or adds the missing ones. Connect payment notifications lets Creem tell us when a customer pays.',
    docsUrl: 'https://www.creem.io/dashboard/developers',
    fields: [
      { key: 'CREEM_API_KEY', label: 'API key', secret: true, pattern: CREEM_API_KEY, hint: 'creem_…, or creem_test_… for test mode' },
      { key: 'CREEM_WEBHOOK_SECRET', label: 'Payment updates key (filled in by Connect payment notifications)', secret: true, pattern: CREEM_WEBHOOK_SECRET },
      { key: 'CREEM_PRODUCT_STARTER', label: 'Starter product ID (optional)', secret: false, pattern: CREEM_PRODUCT_ID },
      { key: 'CREEM_PRODUCT_PRO', label: 'Pro product ID (optional)', secret: false, pattern: CREEM_PRODUCT_ID },
      { key: 'CREEM_PRODUCT_ENTERPRISE', label: 'Enterprise product ID (optional)', secret: false, pattern: CREEM_PRODUCT_ID },
      { key: 'CREEM_PRODUCT_STARTER_YEARLY', label: 'Starter yearly product ID (optional)', secret: false, pattern: CREEM_PRODUCT_ID },
      { key: 'CREEM_PRODUCT_PRO_YEARLY', label: 'Pro yearly product ID (optional)', secret: false, pattern: CREEM_PRODUCT_ID },
      { key: 'CREEM_PRODUCT_ENTERPRISE_YEARLY', label: 'Enterprise yearly product ID (optional)', secret: false, pattern: CREEM_PRODUCT_ID },
    ],
  },
  {
    id: 'youtube', title: 'YouTube (Google)', description: 'Lets workspaces connect YouTube channels and post Shorts. Create it in Google Cloud under Credentials: choose "OAuth client" with type "Web application", and turn on "YouTube Data API v3".',
    docsUrl: 'https://console.cloud.google.com/apis/credentials',
    fields: [...oauth('YOUTUBE'), { key: 'YOUTUBE_API_KEY', label: 'YouTube key for comment counts (optional)', secret: true, pattern: /^AIza[\w-]{30,}$/, hint: 'AIza…' }, { key: 'YOUTUBE_MADE_FOR_KIDS', label: 'Uploads are made for kids (optional, default no)', secret: false, pattern: /^(yes|no)$/, hint: 'no' }],
  },
  {
    id: 'google-login', title: 'Sign in with Google',
    description: 'Lets people sign up and log in with their Google account. Leave empty to use the YouTube details above; in that case also add this site\'s Google sign-in address to that Google client.',
    docsUrl: 'https://console.cloud.google.com/apis/credentials', fields: oauth('GOOGLE'),
  },
  { id: 'facebook', title: 'Facebook Pages', description: 'Lets workspaces connect Facebook Pages and post Reels. Create an app at Meta for Developers and add "Facebook Login for Business" to it.', docsUrl: 'https://developers.facebook.com/apps', fields: oauth('FACEBOOK', 'App ID', 'App secret') },
  { id: 'instagram', title: 'Instagram', description: 'Lets workspaces connect Instagram accounts and post Reels. Create an app at Meta for Developers and add "Instagram API" with Instagram login to it.', docsUrl: 'https://developers.facebook.com/apps', fields: oauth('INSTAGRAM', 'Instagram app ID', 'Instagram app secret') },
  {
    id: 'tiktok', title: 'TikTok', description: 'Lets workspaces connect TikTok accounts. Create an app at TikTok for Developers and add "Login Kit" and "Content Posting API". Until TikTok approves the app for direct posting, clips land in the creator\'s TikTok inbox for them to post. After approval, switch direct posting on; accounts connected before then must sign in again.',
    docsUrl: 'https://developers.tiktok.com/apps',
    fields: [...oauth('TIKTOK', 'Client key', 'Client secret'), { key: 'TIKTOK_DIRECT_POST', label: 'Direct posting approved by TikTok (yes or no)', secret: false, pattern: /^(yes|no)$/, hint: 'no' }],
  },
  { id: 'x', title: 'X (Twitter)', description: 'Lets workspaces connect X accounts and post clips. Create an app in the X developer portal, set it up as a "Web App" with OAuth 2.0, and make sure it can upload media.', docsUrl: 'https://developer.x.com/en/portal/dashboard', fields: oauth('X') },
  {
    id: 'email', title: 'Email (Resend)', description: 'Sends sign-up confirmation, password reset and team invite emails.', docsUrl: 'https://resend.com/api-keys',
    fields: [
      { key: 'RESEND_API_KEY', label: 'API key', secret: true, pattern: /^re_\w{8,}$/ },
      { key: 'EMAIL_FROM', label: 'From address', secret: false, pattern: /^[^<>\r\n]{0,80}<?[^\s@<>]+@[^\s@<>]+\.[^\s@<>]+>?$/, hint: 'Clip Network <hello@yourdomain.com>' },
    ],
  },
  {
    id: 'stock-footage', title: 'Stock footage (Pexels)',
    description: 'Free stock video for cutaway shots when a style asks for them and the workspace library has nothing that matches. Pexels footage is free for commercial use.',
    docsUrl: 'https://www.pexels.com/api/',
    fields: [{ key: 'PEXELS_API_KEY', label: 'API key', secret: true, pattern: /^[A-Za-z0-9]{20,100}$/ }],
  },
  {
    id: 'transcription', title: 'Fast transcription (Groq)',
    description: 'Turns speech into text on Groq (or a service that works the same way) instead of on our own server. It is used for paid plans, and for the first video of each Free customer up to the monthly limit below. Groq lists $0.04 an hour of audio, so 250 hours is about $10; paid plans are not part of that limit. The recording\'s audio is sent to the service.',
    docsUrl: 'https://console.groq.com/keys',
    fields: [
      { key: 'TRANSCRIPTION_API_URL', label: 'Service address (starts with https://)', secret: false, pattern: /^https:\/\/[^\s@]+$/, hint: 'https://api.groq.com/openai/v1' },
      { key: 'TRANSCRIPTION_API_KEY', label: 'API key', secret: true, pattern: /^\S{8,300}$/, hint: 'gsk_…' },
      { key: 'FREE_TRANSCRIPTION_HOURS', label: 'Hours a month for Free customers\' first videos (optional, 0 turns it off)', secret: false, pattern: /^\d{1,5}$/, hint: '250' },
      {
        key: 'TRANSCRIPTION_ENABLED', label: 'Use this service', secret: false, pattern: /^(on|off)$/,
        options: [
          { value: 'on', label: 'On', note: 'Used while an address and a key are saved. Without them our own server turns speech into text.' },
          { value: 'off', label: 'Off', note: 'Our own server turns speech into text. A saved key is kept for later.' },
        ],
      },
      {
        key: 'WORKER_PAID_LANE', label: 'Extra place for paying customers', secret: false, pattern: /^(on|always|off)$/,
        options: [
          { value: 'on', label: 'With this service', note: 'Open only while this service is on and answering. Paying customers go first either way.' },
          { value: 'always', label: 'Always', note: 'Their recordings start at once, but two checks then share our server and both can take much longer.' },
          { value: 'off', label: 'Off', note: 'Paying customers still go first, after the check that is running.' },
        ],
      },
    ],
  },
  {
    id: 'logo-vision', title: 'Logo detection',
    description: 'Checks finished clips for brand logos when a campaign has a no-logo rule. Six still pictures from each clip are sent to an AI image service (OpenAI or one that works the same way); video and sound are not sent.',
    docsUrl: 'https://platform.openai.com/docs/guides/vision',
    fields: [
      { key: 'LOGO_VISION_URL', label: 'Service address (starts with https://)', secret: false, pattern: /^https:\/\/[^\s]+$/, hint: 'https://api.openai.com/v1' },
      { key: 'LOGO_VISION_API_KEY', label: 'API key', secret: true, pattern: /^\S{8,300}$/ },
      { key: 'LOGO_VISION_MODEL', label: 'AI model name', secret: false, pattern: /^[\w.:/-]{2,100}$/, hint: 'gpt-4o-mini' },
    ],
  },
  {
    id: 'error-monitoring', title: 'Error monitoring',
    description: 'Sends a report to Sentry (or a service like GlitchTip) whenever something breaks on the site, in clip making or in someone\'s browser, so the team can fix it. Emails, addresses and passwords are removed first.',
    docsUrl: 'https://docs.sentry.io/concepts/key-terms/dsn-explainer/',
    fields: [{ key: 'ERROR_MONITOR_DSN', label: 'Error report address (called DSN in Sentry)', secret: true, pattern: /^https?:\/\/[\w-]+@[\w.:-]+\/(?:[\w-]+\/)*\d+$/, hint: 'https://abc123@o0.ingest.sentry.io/123' }],
  },
];

/** Settings switched from their own admin page rather than Connected services: saved and applied the same way. */
export const SWITCH_FIELDS: SettingField[] = [
  { key: 'WAITLIST_MODE', label: 'Waitlist', secret: false, pattern: /^(on|off)$/, hint: 'on or off' },
];

const FIELDS = new Map([...SETTING_GROUPS.flatMap((group) => group.fields), ...SWITCH_FIELDS].map((field) => [field.key, field] as const));

const baseEnv = new Map<string, string | undefined>();
const applied = new Set<string>();
let lastLoad = 0;

function apply(values: Map<string, string>) {
  for (const key of FIELDS.keys()) {
    if (!baseEnv.has(key)) baseEnv.set(key, process.env[key]);
    const value = values.get(key);
    if (value !== undefined) {
      process.env[key] = value;
      applied.add(key);
    } else if (applied.has(key)) {
      const original = baseEnv.get(key);
      if (original === undefined) delete process.env[key]; else process.env[key] = original;
      applied.delete(key);
    }
  }
}

/** Reads saved settings into `process.env`. Rows that fail to decrypt are skipped. */
export async function loadPlatformSettings(prisma: PrismaClient) {
  const rows = await prisma.platformSetting.findMany();
  const values = new Map<string, string>();
  for (const row of rows) {
    if (!FIELDS.has(row.key)) continue;
    try { values.set(row.key, decryptSecret(row.encryptedValue)); } catch { console.warn('Platform setting could not be decrypted', row.key); }
  }
  apply(values);
  lastLoad = Date.now();
}

/** Re-reads settings at most once per `maxAgeMs`, so every process sees admin changes quickly. */
export async function refreshPlatformSettings(prisma: PrismaClient, maxAgeMs = 30_000) {
  if (Date.now() - lastLoad < maxAgeMs) return;
  await loadPlatformSettings(prisma).catch(() => { lastLoad = Date.now(); });
}

export function settingSource(key: string): 'ADMIN' | 'ENVIRONMENT' | 'MISSING' {
  if (applied.has(key)) return 'ADMIN';
  return (baseEnv.has(key) ? baseEnv.get(key) : process.env[key])?.trim() ? 'ENVIRONMENT' : 'MISSING';
}

/** The choice in force for a setting with options: what is set, else the first. */
export function settingChoice(field: SettingField) {
  const value = process.env[field.key]?.trim().toLowerCase();
  return field.options?.find((option) => option.value === value)?.value ?? field.options?.[0]?.value ?? null;
}

/** A short, non-secret preview of a value for the admin screen. */
export function settingPreview(key: string) {
  const value = process.env[key]?.trim();
  if (!value) return null;
  if (!FIELDS.get(key)?.secret) return value;
  const prefix = /^[a-z]+_(live_|test_)?/i.exec(value)?.[0] ?? '';
  return `${prefix}…${value.slice(-4)}`;
}

/** Returns the first invalid field's error, or null when every non-empty value matches its format. */
export function validateSettings(values: Record<string, unknown>): string | null {
  for (const [key, value] of Object.entries(values)) {
    const field = FIELDS.get(key);
    if (!field) return `Unknown setting ${key}.`;
    if (value !== null && typeof value !== 'string') return `${field.label} must be text.`;
    const text = (value ?? '').trim();
    if (text.length > 500) return `${field.label} is too long.`;
    if (text && field.pattern && !field.pattern.test(text)) return `${field.label} does not look right${field.hint ? ` (expected ${field.hint})` : ''}.`;
  }
  return null;
}

/** Saves validated values (empty clears the saved value) and applies them to this process. */
export async function savePlatformSettings(prisma: PrismaClient, values: Record<string, string | null>, userId: string) {
  for (const [key, raw] of Object.entries(values)) {
    if (!FIELDS.has(key)) continue;
    const value = raw?.trim();
    if (!value) await prisma.platformSetting.deleteMany({ where: { key } });
    else {
      const encryptedValue = encryptSecret(value);
      await prisma.platformSetting.upsert({
        where: { key }, update: { encryptedValue, updatedById: userId }, create: { key, encryptedValue, updatedById: userId },
      });
    }
  }
  await loadPlatformSettings(prisma);
}
