import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

// The Stripe SDK is replaced: these tests check the parameters checkout sends to it.
const stripeApi = vi.hoisted(() => ({
  sessionsCreate: vi.fn(async () => ({ id: 'cs_test_1', url: 'https://checkout.stripe.test/cs_test_1' })),
  customersCreate: vi.fn(async () => ({ id: 'cus_new' })),
}));
vi.mock('stripe', () => ({
  default: class FakeStripe {
    checkout = { sessions: { create: stripeApi.sessionsCreate } };
    customers = { create: stripeApi.customersCreate };
  },
}));

import { createStripeCheckoutSession } from '../integrations/stripe.js';

const ENV_KEYS = ['STRIPE_SECRET_KEY', 'STRIPE_PRICE_PRO', 'STRIPE_AUTOMATIC_TAX'] as const;

describe('Stripe checkout and Stripe Tax', () => {
  const saved: Partial<Record<typeof ENV_KEYS[number], string | undefined>> = {};
  const params = {
    workspaceId: 'ws_1', workspaceName: 'Tax Studio', customerEmail: 'owner@tax.test',
    planTier: 'PRO' as const, publicAppUrl: 'https://app.example.com',
  };

  beforeEach(() => {
    for (const key of ENV_KEYS) saved[key] = process.env[key];
    process.env['STRIPE_SECRET_KEY'] = 'sk_test_tax';
    process.env['STRIPE_PRICE_PRO'] = 'price_pro_test';
    stripeApi.sessionsCreate.mockClear();
    stripeApi.customersCreate.mockClear();
  });

  afterEach(() => {
    for (const key of ENV_KEYS) {
      if (saved[key] === undefined) delete process.env[key];
      else process.env[key] = saved[key];
    }
  });

  it('sends no tax parameters when STRIPE_AUTOMATIC_TAX is unset or off', async () => {
    delete process.env['STRIPE_AUTOMATIC_TAX'];
    await createStripeCheckoutSession({ ...params, existingCustomerId: 'cus_existing' });
    process.env['STRIPE_AUTOMATIC_TAX'] = 'false';
    await createStripeCheckoutSession({ ...params, existingCustomerId: 'cus_existing' });
    expect(stripeApi.sessionsCreate).toHaveBeenCalledTimes(2);
    for (const [args] of stripeApi.sessionsCreate.mock.calls as unknown as [Record<string, unknown>][]) {
      expect(args).toMatchObject({ mode: 'subscription', customer: 'cus_existing', line_items: [{ price: 'price_pro_test', quantity: 1 }] });
      expect(args).not.toHaveProperty('automatic_tax');
      expect(args).not.toHaveProperty('tax_id_collection');
      expect(args).not.toHaveProperty('billing_address_collection');
      expect(args).not.toHaveProperty('customer_update');
    }
  });

  it('turns on automatic tax, tax ID and address collection when STRIPE_AUTOMATIC_TAX=true', async () => {
    process.env['STRIPE_AUTOMATIC_TAX'] = 'true';
    const result = await createStripeCheckoutSession({ ...params, existingCustomerId: 'cus_existing' });
    expect(result).toEqual({ checkoutUrl: 'https://checkout.stripe.test/cs_test_1', sessionId: 'cs_test_1', customerId: 'cus_existing' });
    expect(stripeApi.sessionsCreate).toHaveBeenCalledWith(expect.objectContaining({
      customer: 'cus_existing',
      automatic_tax: { enabled: true },
      tax_id_collection: { enabled: true },
      billing_address_collection: 'required',
      customer_update: { address: 'auto', name: 'auto' },
    }));
  });

  it('updates the address of a customer it just created too', async () => {
    process.env['STRIPE_AUTOMATIC_TAX'] = 'true';
    await createStripeCheckoutSession(params);
    expect(stripeApi.customersCreate).toHaveBeenCalledTimes(1);
    expect(stripeApi.sessionsCreate).toHaveBeenCalledWith(expect.objectContaining({
      customer: 'cus_new', automatic_tax: { enabled: true }, customer_update: { address: 'auto', name: 'auto' },
    }));
  });
});
