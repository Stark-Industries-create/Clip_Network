import type { FastifyInstance } from 'fastify';
import { ClientErrorReportSchema } from '@clip-network/shared';
import { reportError } from './services/error-monitor.js';

/**
 * Crash reports from the web app (its error pages call this). No sign-in needed, since the app shell itself
 * may have failed; rate limited per caller (`COSTLY_ROUTE_LIMITS`). Scrubbed and forwarded to error
 * monitoring when it is set up, otherwise dropped. Always answers the same way so it reveals nothing.
 */
export function registerClientErrorRoutes(app: FastifyInstance) {
  app.post('/api/v1/client-errors', async (request, reply) => {
    const parsed = ClientErrorReportSchema.safeParse(request.body);
    if (!parsed.success) return reply.status(400).send({ success: false, error: 'That report could not be read.' });
    const { name, message, stack, path, digest } = parsed.data;
    const error = new Error(message);
    error.name = name || 'Error';
    const workspace = request.headers['x-workspace-id'];
    await reportError(error, 'web', {
      where: (path ? path.split(/[?#]/)[0] : undefined) || 'unknown page',
      workspaceId: typeof workspace === 'string' ? workspace.slice(0, 64) : null,
      extra: { digest },
    }, stack ? `${error.name}: ${message}\n${stack.split('\n').filter((line) => /@|\bat\b/.test(line)).join('\n')}` : '');
    return reply.status(202).send({ success: true });
  });
}
