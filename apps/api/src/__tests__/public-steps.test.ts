import Fastify from 'fastify';
import type { PrismaClient } from '@prisma/client';
import { describe, expect, it, vi } from 'vitest';
import { PUBLIC_STEPS_PER_DAY, registerPublicStepRoutes } from '../public-steps-routes.js';

function server() {
  const create = vi.fn(async (_args: { data: { eventName: string; metadataJson: string } }) => ({}));
  // No rate-limit table in this test: the shared limiter falls back to counting in this process.
  const prisma = { conversionEvent: { create }, rateLimitBucket: { upsert: () => Promise.reject(new Error('no db')) } } as unknown as PrismaClient;
  const app = Fastify();
  registerPublicStepRoutes(app, prisma);
  const send = (payload: object) => app.inject({ method: 'POST', url: '/api/v1/public/steps', payload, remoteAddress: '203.0.113.7' });
  return { create, send };
}

describe('public site steps', () => {
  vi.spyOn(console, 'warn').mockImplementation(() => undefined);

  it('stores the step and the page without its query, and nothing else that was sent', async () => {
    const { create, send } = server();
    const res = await send({ step: 'LINK_PASTED', page: '/pricing?email=a@b.co#x', link: 'https://youtu.be/abc', ip: '1.2.3.4' });
    expect(res.statusCode).toBe(200);
    expect(create).toHaveBeenCalledWith({ data: { eventName: 'LINK_PASTED', metadataJson: '{"page":"/pricing"}' } });
  });

  it('refuses any other event name, so billing events cannot be made up from outside', async () => {
    const { create, send } = server();
    for (const step of ['SUBSCRIPTION_ACTIVATED', '', null, ['SITE_VISITED']]) expect((await send({ step })).statusCode).toBe(400);
    expect(create).not.toHaveBeenCalled();
  });

  it('stops counting an address that sends too many', async () => {
    const { create, send } = server();
    for (let i = 0; i < PUBLIC_STEPS_PER_DAY; i += 1) await send({ step: 'SITE_VISITED', page: '/' });
    expect((await send({ step: 'SITE_VISITED', page: '/' })).statusCode).toBe(429);
    expect(create).toHaveBeenCalledTimes(PUBLIC_STEPS_PER_DAY);
  });
});
