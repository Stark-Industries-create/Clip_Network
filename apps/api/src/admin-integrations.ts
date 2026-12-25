import type { FastifyInstance } from 'fastify';
import type { PrismaClient } from '@prisma/client';
import { requireSuperAdmin } from './auth.js';
import { getDirectConfig, isDirectProvider } from './integrations/direct-social.js';
import { isLiveEmailConfigured, sendTransactionalEmail } from './integrations/email.js';
import { getGoogleLoginConfig } from './integrations/google-auth.js';
import { checkCreemAccount, createCreemWebhook, ensureCreemPlanProducts, isCreemConfigured } from './integrations/creem.js';
import { hostedTranscriptionOff, hostedTranscriptionSetUp } from './integrations/hosted-transcription.js';
import { SETTING_GROUPS, savePlatformSettings, settingChoice, settingPreview, settingSource, validateSettings } from './platform-settings.js';

type LogAudit = (action: string, entityType: string, entityId: string, details: unknown, workspaceId?: string, userId?: string) => Promise<void>;

/** The API's public origin, for the Creem webhook: PUBLIC_API_URL, else PUBLIC_APP_URL (same origin behind nginx), else the request's host. */
function publicApiOrigin(request: { headers: Record<string, string | string[] | undefined>; protocol: string; hostname: string }) {
  const configured = process.env['PUBLIC_API_URL']?.trim() || process.env['PUBLIC_APP_URL']?.trim();
  if (configured) return new URL(configured).origin;
  const forwarded = request.headers['x-forwarded-proto'];
  const proto = (Array.isArray(forwarded) ? forwarded[0] : forwarded)?.split(',')[0]?.trim() || request.protocol;
  // The Host header keeps the port, which `hostname` drops.
  const forwardedHost = request.headers['x-forwarded-host'];
  const host = (Array.isArray(forwardedHost) ? forwardedHost[0] : forwardedHost)?.split(',')[0]?.trim()
    || (typeof request.headers['host'] === 'string' ? request.headers['host'] : '') || request.hostname;
  return `${proto}://${host}`;
}

function creemError(error: unknown) {
  const message = error instanceof Error ? error.message : '';
  return message.slice(0, 300) || 'Creem rejected the request.';
}

/** Super admin screens for integration credentials: Creem, social logins and email. */
export function registerAdminIntegrationRoutes(app: FastifyInstance, prisma: PrismaClient, logAudit: LogAudit) {
  app.get('/api/v1/admin/integrations', async (request, reply) => {
    const ctx = await requireSuperAdmin(prisma, request, reply);
    if (!ctx) return;
    const appUrl = process.env['PUBLIC_APP_URL']?.trim() || '';
    let redirectUri = '';
    let googleLoginRedirectUri = '';
    try {
      redirectUri = appUrl ? new URL('/social-accounts', appUrl).href : '';
      googleLoginRedirectUri = appUrl ? new URL('/auth/google', appUrl).href : '';
    } catch { /* reported below */ }
    const apiOrigin = publicApiOrigin(request);
    return {
      success: true,
      data: {
        redirectUri,
        googleLoginRedirectUri,
        webhookUrl: `${apiOrigin}/api/v1/billing/webhook/creem`,
        encryptionReady: /^[a-f0-9]{64}$/i.test(process.env['ENCRYPTION_MASTER_KEY'] ?? ''),
        groups: SETTING_GROUPS.map((group) => ({
          id: group.id, title: group.title, description: group.description, docsUrl: group.docsUrl ?? null,
          ready: group.id === 'google-login' ? Boolean(getGoogleLoginConfig())
            : isDirectProvider(group.id) ? Boolean(getDirectConfig(group.id))
            : group.id === 'creem' ? isCreemConfigured() && Boolean(process.env['CREEM_WEBHOOK_SECRET']?.trim())
            // The sender address has a default, so the key alone is enough to send.
            : group.id === 'email' ? isLiveEmailConfigured()
            : group.id === 'transcription' ? hostedTranscriptionSetUp()
            : group.fields.every((field) => settingSource(field.key) !== 'MISSING'),
          off: group.id === 'transcription' && hostedTranscriptionOff(),
          fields: group.fields.map((field) => ({
            key: field.key, label: field.label, secret: field.secret, hint: field.hint ?? null,
            source: settingSource(field.key), preview: settingPreview(field.key),
            options: field.options ?? null, choice: settingChoice(field),
          })),
        })),
      },
    };
  });

  app.put('/api/v1/admin/integrations', async (request, reply) => {
    const ctx = await requireSuperAdmin(prisma, request, reply);
    if (!ctx) return;
    const values = (request.body as { values?: unknown } | null)?.values;
    if (!values || typeof values !== 'object' || Array.isArray(values)) {
      return reply.code(400).send({ success: false, error: 'Send the settings to save.' });
    }
    const invalid = validateSettings(values as Record<string, unknown>);
    if (invalid) return reply.code(400).send({ success: false, error: invalid });
    await savePlatformSettings(prisma, values as Record<string, string | null>, ctx.userId);
    // Never log values, only which settings changed.
    await logAudit('ADMIN_INTEGRATIONS_UPDATED', 'PlatformSetting', 'integrations', { keys: Object.keys(values) }, undefined, ctx.userId);
    return { success: true };
  });

  /** Checks the Creem key and finds (or creates) the monthly product of every paid plan. */
  app.post('/api/v1/admin/integrations/creem/verify', async (request, reply) => {
    const ctx = await requireSuperAdmin(prisma, request, reply);
    if (!ctx) return;
    if (!isCreemConfigured()) return reply.code(400).send({ success: false, error: 'Save a Creem API key first.' });
    try {
      const account = await checkCreemAccount();
      const products = await ensureCreemPlanProducts();
      await logAudit('ADMIN_CREEM_VERIFIED', 'PlatformSetting', 'creem', { environment: account.environment }, undefined, ctx.userId);
      return { success: true, data: { account, products } };
    } catch (error) {
      return reply.code(502).send({ success: false, error: creemError(error) });
    }
  });

  /** Sends a test email to the signed-in admin, so a wrong key or an unverified sending domain shows up now. */
  app.post('/api/v1/admin/integrations/email/test', async (request, reply) => {
    const ctx = await requireSuperAdmin(prisma, request, reply);
    if (!ctx) return;
    if (!isLiveEmailConfigured()) return reply.code(400).send({ success: false, error: 'Save a Resend API key first.' });
    const user = await prisma.user.findUnique({ where: { id: ctx.userId }, select: { email: true, name: true } });
    if (!user?.email) return reply.code(400).send({ success: false, error: 'Your account has no email address.' });
    const result = await sendTransactionalEmail({
      to: user.email, kind: 'ACTIVITY', recipientName: user.name ?? undefined,
      headline: 'Test email from Clip Network', message: 'Email is set up: sign-up, password reset and invite emails will be sent from this address.',
    });
    await logAudit('ADMIN_EMAIL_TEST', 'PlatformSetting', 'email', { delivered: result.delivered }, undefined, ctx.userId);
    if (!result.delivered) return reply.code(502).send({ success: false, error: result.error ?? 'Resend did not send the email. Check the key and the from address.' });
    return { success: true, data: { to: user.email } };
  });

  /** Registers the webhook in Creem and saves its signing secret. */
  app.post('/api/v1/admin/integrations/creem/webhook', async (request, reply) => {
    const ctx = await requireSuperAdmin(prisma, request, reply);
    if (!ctx) return;
    const origin = publicApiOrigin(request);
    if (!origin.startsWith('https://')) {
      return reply.code(400).send({
        success: false,
        error: `Creem can only send webhooks to a public HTTPS address; this API is at ${origin}. Set PUBLIC_API_URL or open the admin from the live site.`,
      });
    }
    try {
      const endpoint = await createCreemWebhook(origin);
      await savePlatformSettings(prisma, { CREEM_WEBHOOK_SECRET: endpoint.secret }, ctx.userId);
      await logAudit('ADMIN_CREEM_WEBHOOK_CREATED', 'PlatformSetting', 'creem', { url: endpoint.url, id: endpoint.id }, undefined, ctx.userId);
      return { success: true, data: { url: endpoint.url } };
    } catch (error) {
      return reply.code(502).send({ success: false, error: creemError(error) });
    }
  });
}
