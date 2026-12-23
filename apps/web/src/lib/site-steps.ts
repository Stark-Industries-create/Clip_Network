import { apiRequest } from './saas-types';

/**
 * Counts how far visitors get before they have an account (apps/api/src/public-steps-routes.ts, shown on admin
 * Analytics as "Public site"). Only the step and the page are sent: no link, no identifier. Each step is sent once
 * per tab session; if storage is blocked it is not sent at all, so one person is never counted many times.
 */
export type SiteStep = 'SITE_VISITED' | 'LINK_PASTED' | 'MOMENTS_SHOWN' | 'SIGNUP_OPENED';

export function countSiteStep(step: SiteStep): void {
  try {
    const key = `cn.step.${step}`;
    if (window.sessionStorage.getItem(key)) return;
    window.sessionStorage.setItem(key, '1');
  } catch { return; }
  // keepalive: a pasted link leaves the page straight away. A count that fails is simply lost.
  void apiRequest('/api/v1/public/steps', { method: 'POST', body: { step, page: window.location.pathname }, keepalive: true }).catch(() => undefined);
}
