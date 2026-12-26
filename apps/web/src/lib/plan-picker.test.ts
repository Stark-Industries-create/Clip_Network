import { describe, expect, it } from 'vitest';
import { onOpenPlans, openPlans, plansLink, type PickerRequest } from './plan-picker';
import { checkoutHref, PLANS_HREF, upgradeHref } from './upgrade';

const origin = 'https://app.example';

describe('plan picker', () => {
  it('opens for every link to the plans, and leaves the billing page and other links alone', () => {
    expect(plansLink(checkoutHref('PRO'), origin)).toEqual({ plan: 'PRO' });
    expect(plansLink(upgradeHref('FREE'), origin)).toEqual({ plan: 'STARTER' });
    expect(plansLink(PLANS_HREF, origin)).toEqual({});
    expect(plansLink('/settings/billing', origin)).toBeNull();
    expect(plansLink('/settings/billing?paid=1', origin)).toBeNull();
    expect(plansLink('/pricing', origin)).toBeNull();
    expect(plansLink('https://elsewhere.example/settings/billing#plans', origin)).toBeNull();
  });

  it('keeps a request made before the page has its picker', () => {
    const seen: PickerRequest[] = [];
    openPlans({ plan: 'PRO' });
    const stop = onOpenPlans((request) => seen.push(request));
    openPlans({ reason: 'No clips left.' });
    stop();
    expect(seen).toEqual([{ plan: 'PRO' }, { reason: 'No clips left.' }]);
  });
});
