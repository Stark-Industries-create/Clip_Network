export type EmailTemplateKind =
  | 'VERIFY_EMAIL'
  | 'PASSWORD_RESET'
  | 'WORKSPACE_INVITE'
  | 'SUBSCRIPTION_ACTIVATED'
  | 'PAYMENT_FAILED'
  | 'SUBSCRIPTION_CANCELLED'
  | 'ACTIVITY';

export interface RenderedEmail {
  subject: string;
  html: string;
  text: string;
}

export function isLiveEmailConfigured(): boolean {
  return Boolean(process.env['RESEND_API_KEY']?.trim());
}

type EmailParams = {
  recipientName?: string;
  actionUrl?: string;
  planName?: string;
  workspaceName?: string;
  /** ACTIVITY: the subject and headline, the message, and the button label. */
  headline?: string;
  message?: string;
  actionLabel?: string;
};

function escapeHtml(value: string): string {
  return value
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

/**
 * Names and workspace names are user-supplied, so the HTML part is rendered from escaped values
 * (otherwise a sign-up could inject links into mail sent from our domain). Subject and text keep
 * the raw values because they are plain text.
 */
export function renderBrandedEmail(kind: EmailTemplateKind, params: EmailParams): RenderedEmail {
  const plain = renderEmailParts(kind, params);
  const escaped: EmailParams = {};
  for (const [key, value] of Object.entries(params) as [keyof EmailParams, string | undefined][]) {
    if (typeof value === 'string') escaped[key] = escapeHtml(value);
  }
  return { subject: plain.subject, text: plain.text, html: renderEmailParts(kind, escaped).html };
}

function renderEmailParts(kind: EmailTemplateKind, params: EmailParams): RenderedEmail {
  const name = params.recipientName ?? 'there';
  const wrapHtml = (headline: string, bodyHtml: string, ctaLabel?: string, ctaUrl?: string) => `
    <!doctype html>
    <html>
      <body style="margin:0;padding:32px;background:#09090B;color:#FAFAFA;font-family:Inter,Arial,sans-serif;">
        <div style="max-width:520px;margin:0 auto;border:1px solid #27272A;border-radius:8px;background:#111114;padding:28px;">
          <div style="font-size:12px;letter-spacing:0.08em;text-transform:uppercase;color:#D4FF00;margin-bottom:12px;">
            CLIP NETWORK
          </div>
          <h1 style="margin:0 0 12px 0;font-size:20px;line-height:1.3;color:#FAFAFA;">${headline}</h1>
          <div style="font-size:14px;line-height:1.6;color:#A1A1AA;">${bodyHtml}</div>
          ${
            ctaLabel && ctaUrl
              ? `<div style="margin-top:24px;"><a href="${ctaUrl}" style="display:inline-block;padding:10px 18px;background:#D4FF00;color:#09090B;text-decoration:none;font-weight:600;font-size:13px;border-radius:6px;">${ctaLabel}</a></div>`
              : ''
          }
          <div style="margin-top:28px;padding-top:16px;border-top:1px solid #27272A;font-size:11px;color:#71717A;">
            Clip Network — Turn streams into clips and post them everywhere.
          </div>
        </div>
      </body>
    </html>
  `;

  switch (kind) {
    case 'VERIFY_EMAIL':
      return {
        subject: 'Verify your Clip Network email address',
        html: wrapHtml(
          'Verify your email',
          `<p>Hi ${name},</p><p>Confirm your email address to finish setting up your account.</p>`,
          'Verify Email',
          params.actionUrl,
        ),
        text: `Hi ${name},\n\nVerify your Clip Network email address: ${params.actionUrl ?? ''}\n`,
      };
    case 'PASSWORD_RESET':
      return {
        subject: 'Reset your Clip Network password',
        html: wrapHtml(
          'Password reset requested',
          `<p>Hi ${name},</p><p>We received a request to reset your password. This link expires in 60 minutes. If you did not request this, you can safely ignore this message.</p>`,
          'Reset Password',
          params.actionUrl,
        ),
        text: `Hi ${name},\n\nReset your Clip Network password (expires in 60 minutes): ${params.actionUrl ?? ''}\n`,
      };
    case 'WORKSPACE_INVITE':
      return {
        subject: `You have been invited to ${params.workspaceName ?? 'a Clip Network workspace'}`,
        html: wrapHtml(
          `Join ${params.workspaceName ?? 'Clip Network'}`,
          `<p>Hi ${name},</p><p>You have been invited to collaborate on <strong>${params.workspaceName ?? 'a Clip Network workspace'}</strong>. Accept your invitation below to access creators, clips, and distribution workflows.</p>`,
          'Accept Invitation',
          params.actionUrl,
        ),
        text: `You were invited to join ${params.workspaceName ?? 'Clip Network'}: ${params.actionUrl ?? ''}\n`,
      };
    case 'SUBSCRIPTION_ACTIVATED':
      return {
        subject: `Clip Network ${params.planName ?? ''} plan activated`,
        html: wrapHtml(
          `${params.planName ?? 'Paid'} plan active`,
          `<p>Workspace <strong>${params.workspaceName ?? ''}</strong> has been upgraded to the <strong>${params.planName ?? ''}</strong> plan. Your updated monthly clip and creator quotas are active immediately.</p>`,
          'Open Billing',
          params.actionUrl,
        ),
        text: `Workspace ${params.workspaceName ?? ''} is now active on the ${params.planName ?? ''} plan.\n`,
      };
    case 'PAYMENT_FAILED':
      return {
        subject: 'Action required: Clip Network payment failed',
        html: wrapHtml(
          'Payment could not be processed',
          `<p>A recent invoice for <strong>${params.workspaceName ?? ''}</strong> failed. Update your payment method in Billing to avoid service interruption.</p>`,
          'Update Payment Method',
          params.actionUrl,
        ),
        text: `Payment failed for workspace ${params.workspaceName ?? ''}. Update your payment method: ${params.actionUrl ?? ''}\n`,
      };
    case 'SUBSCRIPTION_CANCELLED':
      return {
        subject: 'Clip Network subscription cancelled',
        html: wrapHtml(
          'Subscription cancelled',
          `<p>Your subscription for <strong>${params.workspaceName ?? ''}</strong> has been cancelled and reverted to the Free tier quota.</p>`,
        ),
        text: `Your subscription for ${params.workspaceName ?? ''} has been cancelled and reverted to Free.\n`,
      };
    case 'ACTIVITY':
      return {
        subject: params.headline ?? 'Something in Clip Network needs you',
        html: wrapHtml(
          params.headline ?? 'Something needs you',
          `<p>Hi ${name},</p><p>${params.message ?? ''}</p>${params.workspaceName ? `<p>Workspace: <strong>${params.workspaceName}</strong></p>` : ''}`,
          params.actionLabel ?? 'Open Clip Network',
          params.actionUrl,
        ),
        text: `Hi ${name},\n\n${params.message ?? ''}\n\n${params.actionUrl ?? ''}\n`,
      };
  }
}

/**
 * Dispatches transactional email via Resend REST API when RESEND_API_KEY is configured.
 * Never logs raw verification/reset tokens!
 */
export async function sendTransactionalEmail(params: {
  to: string;
  kind: EmailTemplateKind;
  recipientName?: string;
  actionUrl?: string;
  planName?: string;
  workspaceName?: string;
  headline?: string;
  message?: string;
  actionLabel?: string;
}): Promise<{ delivered: boolean; mode: 'RESEND_LIVE' | 'SANDBOX_LOG'; providerId?: string; error?: string }> {
  const rendered = renderBrandedEmail(params.kind, params);
  const apiKey = process.env['RESEND_API_KEY']?.trim();
  const from = process.env['EMAIL_FROM']?.trim() || 'Clip Network <noreply@clipnetwork.io>';

  if (!apiKey) {
    // Production must never pretend mail went out: the key can be added later in the Control Center
    // (it is read from the encrypted platform settings into the environment), so report the failure loudly.
    if (process.env['NODE_ENV'] === 'production') {
      console.error(`Email not sent (${params.kind}): no Resend API key is configured. Add one in the Control Center or RESEND_API_KEY.`);
      return { delivered: false, mode: 'SANDBOX_LOG' };
    }
    return { delivered: true, mode: 'SANDBOX_LOG' };
  }

  const maxAttempts = 3;
  for (let attempt = 1; attempt <= maxAttempts; attempt += 1) {
    try {
      const res = await fetch('https://api.resend.com/emails', {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${apiKey}`,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({
          from,
          to: [params.to],
          subject: rendered.subject,
          html: rendered.html,
          text: rendered.text,
        }),
      });
      if (res.ok) {
        const body = (await res.json().catch(() => ({}))) as { id?: string };
        return { delivered: true, mode: 'RESEND_LIVE', ...(body.id ? { providerId: body.id } : {}) };
      }
      // Retry only on transient 5xx / 429 rate-limit responses
      if (res.status < 500 && res.status !== 429) {
        // Resend says why (an unverified sending domain, a wrong key); the admin's test email shows it.
        const body = (await res.json().catch(() => null)) as { message?: unknown } | null;
        const reason = typeof body?.message === 'string' ? body.message.slice(0, 300) : `Resend answered ${res.status}.`;
        return { delivered: false, mode: 'RESEND_LIVE', error: reason };
      }
    } catch {
      // Transient network error — retry below
    }
    if (attempt < maxAttempts) {
      await new Promise((resolve) => setTimeout(resolve, 250 * attempt));
    }
  }
  return { delivered: false, mode: 'RESEND_LIVE' };
}
