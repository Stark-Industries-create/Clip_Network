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
  highlighted?: boolean;
}

export const SAAS_PLANS: Record<PlanTier, SaasPlanDefinition> = {
  FREE: {
    id: 'FREE',
    name: 'Free',
    tagline: 'Try Clip Network on your first channel.',
    priceMonthlyUsd: 0,
    priceYearlyUsd: 0,
    monthlyClipLimit: 10,
    monthlyAnalysisHours: 5,
    maxRecordingHours: 2,
    workerConcurrency: 1,
    maxCreators: 2,
    maxSocialAccounts: 2,
    apiKeysAllowed: 1,
    liveClipping: false,
    features: [
      '5 hours of recordings checked a month',
      'Recordings up to 2 hours long',
      'Every editing style, brand checks and Autopilot',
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
    workerConcurrency: 1,
    maxCreators: 10,
    maxSocialAccounts: 10,
    apiKeysAllowed: 3,
    liveClipping: true,
    features: [
      '40 hours of recordings checked a month',
      'Recordings up to 6 hours long',
      'Every editing style, brand checks and Autopilot',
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
    workerConcurrency: 2,
    maxCreators: 50,
    maxSocialAccounts: 50,
    apiKeysAllowed: 10,
    highlighted: true,
    liveClipping: true,
    features: [
      '200 hours of recordings checked a month',
      'Recordings up to 12 hours long',
      'Makes 2 clips at a time (Free and Starter: 1)',
    ],
  },
  ENTERPRISE: {
    id: 'ENTERPRISE',
    name: 'Enterprise',
    tagline: 'For networks that need up to 5,000 clips a month.',
    priceMonthlyUsd: 299,
    priceYearlyUsd: 2990,
    monthlyClipLimit: 5000,
    monthlyAnalysisHours: 2000,
    maxRecordingHours: 24,
    workerConcurrency: 4,
    maxCreators: 500,
    maxSocialAccounts: 500,
    apiKeysAllowed: 50,
    liveClipping: true,
    features: [
      '2,000 hours of recordings checked a month',
      'Recordings up to 24 hours long',
      'Makes 4 clips at a time',
    ],
  },
};
