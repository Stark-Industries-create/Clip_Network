import type { FastifyInstance } from 'fastify';
import type { PrismaClient } from '@prisma/client';
import { SharedRateLimiter } from './services/rate-limit.js';
import { cleanPath } from './services/signup-attribution.js';
import { SITE_STEPS, type SiteStep } from './services/journey-funnel.js';

/** Steps counted per address per day. One visit sends at most four, so this only stops a script. */
export const PUBLIC_STEPS_PER_DAY = 100;

/**
 * Counts how far visitors get on the public pages before they have an account (admin analytics, "Public site").
 * A step holds its name and the page it happened on. No address, cookie or identifier is stored, and the pasted link
 * is never sent here. The browser sends each step once per tab session (apps/web/src/lib/site-steps.ts).
 */
export function registerPublicStepRoutes(app: FastifyInstance, prisma: PrismaClient) {
  const limiter = new SharedRateLimiter(prisma, 'public-steps', PUBLIC_STEPS_PER_DAY, 86_400_000);

  app.post('/api/v1/public/steps', { bodyLimit: 2048 }, async (request, reply) => {
    reply.header('Cache-Control', 'no-store');
    const body = (request.body ?? {}) as { step?: unknown; page?: unknown };
    if (typeof body.step !== 'string' || !(SITE_STEPS as readonly string[]).includes(body.step)) {
      return reply.status(400).send({ success: false, error: 'Unknown step.' });
    }
    if (!(await limiter.check(request.ip)).allowed) return reply.status(429).send({ success: false, errorCode: 'RATE_LIMITED', error: 'Too many requests.' });
    const page = cleanPath(body.page);
    await prisma.conversionEvent.create({ data: { eventName: body.step as SiteStep, metadataJson: JSON.stringify(page ? { page } : {}) } });
    return { success: true };
  });
}
