import { SAAS_PLANS } from '@clip-network/shared/client';
import type { PlanDef } from '@/lib/saas-types';

/**
 * The plans as the code defines them, shown while the live list loads or if it cannot be fetched, so the
 * pricing section is never empty. Same source the server serves the live list from.
 */
export const FALLBACK_PLANS: PlanDef[] = Object.values(SAAS_PLANS).map((p) => ({
  id: p.id,
  name: p.name,
  tagline: p.tagline,
  priceMonthlyUsd: p.priceMonthlyUsd,
  monthlyClipLimit: p.monthlyClipLimit,
  monthlyAnalysisHours: p.monthlyAnalysisHours,
  automation: p.automation,
  editingStyles: p.editingStyles,
  hdClips: p.hdClips,
  storageGb: p.storageGb,
  maxCreators: p.maxCreators,
  maxSocialAccounts: p.maxSocialAccounts,
  apiKeysAllowed: p.apiKeysAllowed,
  features: [...p.features],
  highlighted: p.highlighted,
}));
