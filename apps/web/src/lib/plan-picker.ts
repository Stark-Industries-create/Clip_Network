import { parsePlanParam, type PaidPlan } from '@/lib/upgrade';

/** What the plan picker opens with: why it opened, and the plan that was asked for. */
export interface PickerRequest { title?: string; reason?: string; plan?: PaidPlan | null }

let listener: ((request: PickerRequest) => void) | null = null;
let waiting: PickerRequest | null = null;

/** Opens the plans over the current page (components/PlanPicker.tsx), at once or as soon as the page has its picker. */
export function openPlans(request: PickerRequest = {}) {
  if (listener) listener(request);
  else waiting = request;
}

export function onOpenPlans(show: (request: PickerRequest) => void) {
  listener = show;
  if (waiting) { show(waiting); waiting = null; }
  return () => { if (listener === show) listener = null; };
}

/**
 * What a link to the plans asks for: `/settings/billing?checkout=pro` a plan, `/settings/billing#plans` any. Null for
 * every other link, the billing page itself included.
 */
export function plansLink(href: string, origin: string): PickerRequest | null {
  let url: URL;
  try { url = new URL(href, origin); } catch { return null; }
  if (url.origin !== origin || url.pathname !== '/settings/billing') return null;
  const plan = parsePlanParam(url.searchParams.get('checkout'));
  return plan ? { plan } : url.hash === '#plans' ? {} : null;
}
