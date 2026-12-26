/*
 * The commercial plans, as plain data.
 * This file must not import zod (or anything that does): it is part of the `@clip-network/shared/client` entry,
 * which browser pages import so the validation library stays out of their bundles.
 */

export const PLAN_TIERS = ['FREE', 'STARTER', 'PRO', 'ENTERPRISE'] as const;
export type PlanTier = (typeof PLAN_TIERS)[number];

export interface SaasPlanDefinition {
  id: PlanTier;
  name: string;
  tagline: string;
  priceMonthlyUsd: number;
  /** Price when billed yearly: ten months for twelve (two months free). */
  priceYearlyUsd: number;
  monthlyClipLimit: number;
  /** Hours of recordings the worker analyzes per billing period. */
  monthlyAnalysisHours: number;
  /** Longest single recording analyzed, in hours. */
  maxRecordingHours: number;
  /** Hours of one video that one run checks; the next run takes the next stretch. Null is all of it, part after part. */
  maxRunHours: number | null;
  /** Jobs (analysis, render, publish) one workspace may run at the same time. */
  workerConcurrency: number;
  maxCreators: number;
  maxSocialAccounts: number;
  apiKeysAllowed: number;
  features: readonly string[];
  /**
   * Clips made while a YouTube broadcast is still live (docs/LIVE_CLIPPING_PLAN.md), when the server also has
   * LIVE_CLIPPING=youtube. Every live window is transcribed (live streams have no captions), so paid plans only.
   */
  liveClipping: boolean;
  /**
   * Work that happens without the person: clipping each new recording of a channel, Autopilot, and posts at a set
   * time. Free makes the same clips, one pasted link at a time.
   */
  automation: boolean;
  /** The first of those on its own: every new recording of a watched channel is clipped. Never on without `automation`. */
  watching: boolean;
  /** The editing styles new clips can use, by id. Null is every style, and the workspace's own. */
  editingStyles: readonly string[] | null;
  /** Clips a month that can be saved and posted in full HD; the others are in standard quality. Null is all of them. */
  hdClips: number | null;
  /** Gigabytes of stored video (uploads and clips) before new uploads are refused. */
  storageGb: number;
  highlighted?: boolean;
}

/**
 * The styles on Free: one for each kind of video people bring most, and one that suits anything. The first is what a
 * clip gets when the style chosen earlier is not on the plan any more.
 */
export const FREE_EDITING_STYLES = ['builtin:viral-pace', 'builtin:podcast-premium', 'builtin:gaming', 'builtin:clean-minimal'] as const;

export const SAAS_PLANS: Record<PlanTier, SaasPlanDefinition> = {
  FREE: {
    id: 'FREE',
    name: 'Free',
    tagline: 'Paste a link and see what we find.',
    priceMonthlyUsd: 0,
    priceYearlyUsd: 0,
    monthlyClipLimit: 10,
    monthlyAnalysisHours: 2,
    maxRecordingHours: 2,
    maxRunHours: 1,
    workerConcurrency: 1,
    maxCreators: 5,
    maxSocialAccounts: 1,
    apiKeysAllowed: 1,
    liveClipping: false,
    automation: false,
    watching: false,
    editingStyles: FREE_EDITING_STYLES,
    hdClips: 3,
    storageGb: 5,
    features: [
      'Clip any video you paste or upload, an hour at a time',
      `${FREE_EDITING_STYLES.length} editing styles`,
      '3 clips a month in full HD, no watermark',
      'The rest in standard quality, with our watermark',
      'Post to one account when you are ready',
    ],
  },
  STARTER: {
    id: 'STARTER',
    name: 'Starter',
    tagline: 'For one person clipping a few channels.',
    priceMonthlyUsd: 29,
    priceYearlyUsd: 290,
    monthlyClipLimit: 100,
    monthlyAnalysisHours: 40,
    maxRecordingHours: 6,
    maxRunHours: null,
    workerConcurrency: 1,
    maxCreators: 10,
    maxSocialAccounts: 10,
    apiKeysAllowed: 3,
    liveClipping: true,
    automation: true,
    watching: true,
    editingStyles: null,
    hdClips: null,
    storageGb: 25,
    features: [
      'Every clip in full HD, no watermark',
      'Every editing style, and your own',
      'Whole streams up to 6 hours, new ones clipped automatically',
      'Autopilot and scheduled posts',
      'Ahead of Free in the queue',
    ],
  },
  PRO: {
    id: 'PRO',
    name: 'Pro',
    tagline: 'For agencies clipping many creators.',
    priceMonthlyUsd: 99,
    priceYearlyUsd: 990,
    monthlyClipLimit: 500,
    monthlyAnalysisHours: 200,
    maxRecordingHours: 12,
    maxRunHours: null,
    workerConcurrency: 2,
    maxCreators: 50,
    maxSocialAccounts: 50,
    apiKeysAllowed: 10,
    highlighted: true,
    liveClipping: true,
    automation: true,
    watching: true,
    editingStyles: null,
    hdClips: null,
    storageGb: 100,
    features: [
      'Everything in Starter',
      'Makes 2 clips at a time',
      'Ahead of Starter in the queue',
    ],
  },
  ENTERPRISE: {
    id: 'ENTERPRISE',
    name: 'Enterprise',
    tagline: 'For networks that need up to 1,500 clips a month.',
    priceMonthlyUsd: 299,
    priceYearlyUsd: 2990,
    monthlyClipLimit: 1500,
    monthlyAnalysisHours: 500,
    maxRecordingHours: 24,
    maxRunHours: null,
    workerConcurrency: 4,
    maxCreators: 500,
    maxSocialAccounts: 500,
    apiKeysAllowed: 50,
    liveClipping: true,
    automation: true,
    watching: true,
    editingStyles: null,
    hdClips: null,
    storageGb: 250,
    features: [
      'Everything in Pro',
      'Makes 4 clips at a time',
      'First in the queue',
    ],
  },
};

/**
 * The Free plan changed on 25 December 2026. Workspaces that existed by then were told in the app and keep the
 * earlier limits until the month resets on 1 January 2027; anyone who signed up later has the new ones at once.
 */
export const FREE_PLAN_CHANGE = {
  signedUpBefore: Date.parse('2026-12-26T00:00:00Z'),
  at: Date.parse('2027-01-01T00:00:00Z'),
};

/**
 * Free as it was before FREE_PLAN_CHANGE, except for watching channels: that ended at once, because its recordings
 * filled the queue and kept videos people had pasted waiting for days. Autopilot and posting times stay until the change.
 */
export const PREVIOUS_FREE_PLAN: SaasPlanDefinition = {
  ...SAAS_PLANS.FREE, monthlyAnalysisHours: 5, maxRunHours: 2, maxCreators: 2, maxSocialAccounts: 2, automation: true, editingStyles: null, hdClips: null,
};

/** The plan a workspace has now, by its stored tier and when it signed up. An unknown tier gets Free. */
export function planFor(workspace: { planTier?: string | null; createdAt?: Date | string | null } | null | undefined, now = new Date()): SaasPlanDefinition {
  const plan = SAAS_PLANS[(workspace?.planTier ?? 'FREE') as PlanTier] ?? SAAS_PLANS.FREE;
  if (plan.id !== 'FREE' || !workspace?.createdAt) return plan;
  const early = new Date(workspace.createdAt).getTime() < FREE_PLAN_CHANGE.signedUpBefore;
  return early && now.getTime() < FREE_PLAN_CHANGE.at ? PREVIOUS_FREE_PLAN : plan;
}
