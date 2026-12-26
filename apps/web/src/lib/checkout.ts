import { apiRequest, type PlanDef } from '@/lib/saas-types';
import type { BillingInterval } from '@/lib/upgrade';

export type CheckoutResult =
  /** The payment page is loading in this tab. */
  | { kind: 'leaving' }
  /** An existing subscription is being changed; the plan follows when the payment provider confirms it. */
  | { kind: 'changing'; message: string }
  | { kind: 'same'; message: string }
  | { kind: 'failed'; message: string };

/** Starts a plan's checkout, or changes the subscription a paying workspace already has. */
export async function startCheckout(token: string | null, planTier: PlanDef['id'], interval: BillingInterval): Promise<CheckoutResult> {
  try {
    const res = await apiRequest<{ checkoutUrl?: string; planChange?: boolean; message?: string }>('/api/v1/billing/checkout', {
      method: 'POST', token, body: { planTier, interval },
    });
    const said = typeof res.json.error === 'string' ? res.json.error : null;
    if (res.ok && res.json.data?.checkoutUrl) {
      // The provider's own page; it sends the customer back to the billing page when they are done.
      window.location.assign(res.json.data.checkoutUrl);
      return { kind: 'leaving' };
    }
    if (res.ok && res.json.data?.planChange) return { kind: 'changing', message: res.json.data.message ?? 'Changing your plan.' };
    if (res.status === 409) return { kind: 'same', message: said ?? 'You already have this plan.' };
    return { kind: 'failed', message: !res.ok && said ? said : 'Could not change your plan. Contact support to upgrade.' };
  } catch {
    return { kind: 'failed', message: 'Could not reach billing. Try again.' };
  }
}
