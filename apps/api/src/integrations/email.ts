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

/** A clip as an email shows it: its still frame, title and length, opening the clip's page. */
export interface EmailClip { title: string; durationSec: number; imageUrl: string; url: string }

type EmailParams = {
  recipientName?: string;
  actionUrl?: string;
  planName?: string;
  workspaceName?: string;
  /** ACTIVITY: the subject and headline, the message, and the button label. */
  headline?: string;
  message?: string;
  actionLabel?: string;
  /** The line shown next to the subject in the inbox; the message's first sentence when left out. */
  preview?: string;
  /** Small print under the card, such as why the person gets this email. */
  footnote?: string;
  /** Where the person turns these emails off without signing in. Also sent as the mail app's own Unsubscribe. */
  unsubscribeUrl?: string;
  /** Where an answer goes, for emails that invite one: the From address does not take mail. */
  replyTo?: string;
  /** ACTIVITY: a quieter line at the foot of the card, such as where to get help. */
  note?: string;
  /** Onboarding emails: which step of the setup this is, shown as a short progress bar. */
  progressStep?: number;
  progressTotal?: number;
  progressLabel?: string;
  /** A picture under the button that shows what it leads to. */
  image?: EmailImage;
  /** The person's own clips (at most three), shown instead of `image`. */
  clips?: EmailClip[];
  /** The week in numbers, for the Monday summary, with a line above them. The text part says `message` instead. */
  stats?: EmailStat[];
  statsIntro?: string;
  /** The upgrade email: how much of the plan is used as one big number, and what the next plan costs and adds. */
  offer?: EmailOffer;
};

export interface EmailOffer {
  used: number;
  limit: number;
  planName: string;
  priceUsd: number;
  /** What the plan gives, a few words each. */
  gives: string[];
}

export interface EmailStat { value: string; label: string }

/**
 * Pictures served from the public site (apps/web/public/media/email). The stills are our own style examples; the
 * screenshots show no customer channel or account, only the controls the email points to.
 */
const IMAGES = {
  clips: { path: '/media/email/clips.jpg', width: 1120, height: 620, alt: 'Three finished clips, each in a different editing style' },
  // Photo: Pexels 9072273 (free licence), dimmed around a 9:16 cut to show what the product does.
  streamToClip: { path: '/media/email/stream-to-clip.jpg', width: 1120, height: 600, alt: 'A streamer at his desk, with a phone-shaped clip marked out of the wide shot' },
  clips2: { path: '/media/email/clips-2.jpg', width: 1120, height: 620, alt: 'Three more clips in other editing styles' },
  paste: { path: '/media/email/paste-a-stream.png', width: 810, height: 252, alt: 'The Clip Network box where you paste a stream link to get clips' },
  autoClip: { path: '/media/email/auto-clip.png', width: 381, height: 230, alt: 'The switch that watches a channel for new videos' },
} as const;

export type EmailImage = keyof typeof IMAGES;

/** Where people write to us. An email that names it links it (toParagraphs). */
export const SUPPORT_EMAIL = 'support@clipnetwork.io';

function escapeHtml(value: string): string {
  return value
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

/** Escapes every text in the values, also inside lists (clip titles are user-supplied too). */
function escapeAll<T>(value: T): T {
  if (typeof value === 'string') return escapeHtml(value) as T;
  if (Array.isArray(value)) return value.map(escapeAll) as T;
  if (value && typeof value === 'object') return Object.fromEntries(Object.entries(value).map(([k, v]) => [k, escapeAll(v)])) as T;
  return value;
}

/**
 * Names, workspace names and clip titles are user-supplied, so the HTML part is rendered from escaped values
 * (otherwise a sign-up could inject links into mail sent from our domain). Subject and text keep
 * the raw values because they are plain text.
 */
export function renderBrandedEmail(kind: EmailTemplateKind, params: EmailParams): RenderedEmail {
  const plain = renderEmailParts(kind, params);
  return { subject: plain.subject, text: plain.text, html: renderEmailParts(kind, escapeAll(params)).html };
}

/** The public site, for the logo and footer links. */
function siteBase(): string {
  return (process.env['PUBLIC_SITE_URL']?.trim() || 'https://clipnetwork.io').replace(/\/$/, '');
}

/**
 * The look (docs/EMAIL_DESIGN.md has the research behind it): a white card on warm paper, one headline, one or two
 * sentences, one lime button, and only then a picture. Light first, because Gmail and Outlook recolour mail
 * themselves in dark mode and do it badly to mail that is already dark; Apple Mail gets our own dark colours.
 * Mail apps drop web fonts, so the stacks fall back cleanly.
 */
const INK = '#0B0B0D';
const PAPER = '#F3F2EE';
const CARD = '#FFFFFF';
const LINE = '#E2E0D9';
const BODY = '#46464C';
const MUTED = '#6B6A66';
const LIME = '#BFFA0F';
const SANS = "'IBM Plex Sans',-apple-system,'Segoe UI',Helvetica,Arial,sans-serif";
const DISPLAY = "Archivo,'Helvetica Neue',Helvetica,Arial,sans-serif";
const MONO = "'IBM Plex Mono',Menlo,Consolas,monospace";

/** Dark colours by class. `sel` prefixes each rule: Apple Mail reads the media query, Outlook's apps the attribute. */
const darkCss = (sel: string) => [
  `${sel}.bg{background:#0B0B0D !important}`, `${sel}.card{background:#141417 !important;border-color:#2A2A30 !important}`,
  `${sel}.t{color:#F4F4F5 !important}`, `${sel}.b{color:#B8B8BF !important}`, `${sel}.m{color:#94949C !important}`,
  `${sel}.ln{border-color:#2A2A30 !important}`, `${sel}.on{background:${LIME} !important}`, `${sel}.off{background:#2A2A30 !important}`,
].join('');

interface Layout {
  /** Shown in the inbox list next to the subject. */
  preview: string;
  headline: string;
  /** Paragraphs, already HTML-safe. */
  paragraphs: string[];
  cta?: { label: string; url: string } | undefined;
  /** Spell the link out under the button: for account emails, where the link is the only way on. */
  showLink?: boolean;
  /** A quieter line at the foot of the card, already HTML-safe. */
  note?: string;
  footnote?: string | undefined;
  unsubscribeUrl?: string | undefined;
  progress?: { step: number; total: number; label: string } | undefined;
  image?: EmailImage | undefined;
  clips?: EmailClip[] | undefined;
  stats?: EmailStat[] | undefined;
  offer?: EmailOffer | undefined;
}

/** The card's inner width is 480px; narrower shots keep their own size. Clicking the picture does what the button does. */
function imageHtml(key: EmailImage, href?: string): string {
  const img = IMAGES[key];
  if (!img) return '';
  const width = Math.min(480, img.width);
  const height = Math.round((img.height * width) / img.width);
  const tag = `<img src="${siteBase()}${img.path}" width="${width}" height="${height}" alt="${img.alt}" style="display:block;width:100%;max-width:${width}px;height:auto;border:0;border-radius:6px;">`;
  return `<div style="margin:32px 0 0 0;">${href ? `<a href="${href}" target="_blank" style="text-decoration:none;">${tag}</a>` : tag}</div>`;
}

const clock = (sec: number) => `${Math.floor(Math.round(sec) / 60)}:${String(Math.round(sec) % 60).padStart(2, '0')}`;

/** The person's clips in a row of three. Fewer than three keep the same size and leave the rest of the row empty. */
function clipsHtml(clips: readonly EmailClip[]): string {
  const cells = [0, 1, 2].map((i) => {
    const clip = clips[i];
    const pad = i === 0 ? '0 8px 0 0' : i === 1 ? '0 4px' : '0 0 0 8px';
    if (!clip) return `<td width="33%" style="padding:${pad};font-size:0;">&nbsp;</td>`;
    return `<td width="33%" valign="top" style="padding:${pad};">
      <a href="${clip.url}" target="_blank" style="text-decoration:none;">
        <img src="${clip.imageUrl}" width="149" alt="${clip.title}" class="t" style="display:block;width:100%;max-width:149px;height:auto;border:0;border-radius:6px;font-family:${SANS};font-size:13px;color:${INK};">
        <span class="t" style="display:block;margin-top:10px;font-family:${SANS};font-size:13px;font-weight:600;line-height:1.4;color:${INK};">${clip.title}</span>
        <span class="m" style="display:block;margin-top:2px;font-family:${MONO};font-size:12px;line-height:1.4;color:${MUTED};">${clock(clip.durationSec)}</span>
      </a></td>`;
  }).join('');
  return `<table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0" style="margin:32px 0 0 0;table-layout:fixed;"><tr>${cells}</tr></table>`;
}

/** The week as a short list: what happened on the left, how many on the right. */
function statsHtml(stats: readonly EmailStat[]): string {
  const rows = stats.map((stat) => `<tr>
    <td class="b ln" style="padding:11px 0;border-top:1px solid ${LINE};font-family:${SANS};font-size:15px;line-height:1.4;color:${BODY};">${stat.label}</td>
    <td class="t ln" align="right" style="padding:11px 0;border-top:1px solid ${LINE};font-family:${MONO};font-size:15px;font-weight:600;line-height:1.4;color:${INK};">${stat.value}</td></tr>`).join('');
  return `<table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0" style="margin:8px 0 0 0;">${rows}</table>`;
}

function progressHtml(progress: NonNullable<Layout['progress']>): string {
  const total = Math.max(1, Math.min(6, Math.round(progress.total)));
  const step = Math.max(1, Math.min(total, Math.round(progress.step)));
  const cells = Array.from({ length: total }, (_, i) =>
    `<td width="${Math.floor(100 / total)}%" class="${i < step ? 'on' : 'off'}" style="height:4px;line-height:4px;font-size:0;background:${i < step ? INK : LINE};border-radius:2px;">&nbsp;</td>${i < total - 1 ? '<td width="6" style="font-size:0;">&nbsp;</td>' : ''}`).join('');
  return `<table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0" style="margin:0 0 10px 0;"><tr>${cells}</tr></table>
            <p class="m" style="margin:0 0 24px 0;font-family:${MONO};font-size:12px;line-height:1.4;color:${MUTED};">Step ${step} of ${total}: ${progress.label}</p>`;
}

/** A bar in as many parts as the plan has clips (ten when it has more than twelve). */
function usageBar(used: number, limit: number): string {
  const parts = limit >= 1 && limit <= 12 ? limit : 10;
  const full = Math.max(0, Math.min(parts, Math.floor((used / Math.max(1, limit)) * parts)));
  const cells = Array.from({ length: parts }, (_, i) =>
    `<td class="${i < full ? 'on' : 'off'}" style="height:10px;line-height:10px;font-size:0;background:${i < full ? INK : LINE};border-radius:2px;">&nbsp;</td>${i < parts - 1 ? '<td width="5" style="font-size:0;">&nbsp;</td>' : ''}`).join('');
  return `<table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0" style="margin:20px 0 28px 0;"><tr>${cells}</tr></table>`;
}

/**
 * The upgrade email. Read in one look from the top: the picture, the number, two short lines, one wide button. The
 * price and what it buys follow on a dark card, then the person's own clips and where to ask. The dark card stays
 * dark in both modes, so its colours carry no classes.
 */
function offerHtml(layout: Layout, offer: EmailOffer): string {
  const gap = '<tr><td style="height:16px;line-height:16px;font-size:0;">&nbsp;</td></tr>';
  const card = (inner: string) => `<tr><td class="card" bgcolor="${CARD}" style="background:${CARD};border:1px solid ${LINE};border-radius:6px;overflow:hidden;">${inner}</td></tr>`;
  const heading = (text: string) => `<h2 class="t" style="margin:0;font-family:${DISPLAY};font-size:20px;font-weight:800;line-height:1.25;letter-spacing:-0.015em;color:${INK};">${text}</h2>`;
  const picture = IMAGES.streamToClip;
  const text = layout.paragraphs.map((p, i) => `<p class="b" style="margin:${i ? 12 : 0}px 0 0 0;font-family:${SANS};font-size:16px;line-height:1.6;color:${BODY};">${p}</p>`).join('');
  const button = layout.cta
    ? `<!--[if mso]><v:roundrect xmlns:v="urn:schemas-microsoft-com:vml" href="${layout.cta.url}" style="height:58px;v-text-anchor:middle;width:440px;" arcsize="10%" stroke="f" fillcolor="${LIME}"><center style="color:${INK};font-family:Arial,sans-serif;font-size:18px;font-weight:bold;">${layout.cta.label}</center></v:roundrect><![endif]-->
      <!--[if !mso]><!--><table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0" style="margin:28px 0 0 0;"><tr><td align="center" bgcolor="${LIME}" style="border-radius:6px;background:${LIME};">
        <a href="${layout.cta.url}" target="_blank" style="display:block;padding:20px 24px;font-family:${DISPLAY};font-size:18px;font-weight:800;line-height:1;color:${INK};text-decoration:none;border-radius:6px;">${layout.cta.label}</a>
      </td></tr></table><!--<![endif]-->`
    : '';
  const gives = offer.gives.map((line) => `<tr>
    <td width="24" valign="top" style="padding:11px 0;border-top:1px solid #2A2A30;font-family:${SANS};font-size:16px;font-weight:700;line-height:1.4;color:${LIME};">&#10003;</td>
    <td style="padding:11px 0;border-top:1px solid #2A2A30;font-family:${SANS};font-size:16px;line-height:1.4;color:#F4F4F5;">${line}</td></tr>`).join('');
  return [
    card(`<img src="${siteBase()}${picture.path}" width="558" height="299" alt="${picture.alt}" style="display:block;width:100%;height:auto;border:0;border-radius:5px 5px 0 0;">
      <div class="pad" style="padding:32px 40px 40px 40px;text-align:center;">
        <h1 class="t" style="margin:0;font-family:${DISPLAY};color:${INK};">
          <span class="num" style="display:block;font-size:92px;font-weight:900;line-height:0.95;letter-spacing:-0.045em;">${offer.used}<span class="m" style="font-size:44px;letter-spacing:-0.02em;color:${MUTED};"> of ${offer.limit}</span></span>
          <span style="display:block;margin-top:10px;font-size:20px;font-weight:700;line-height:1.3;letter-spacing:-0.01em;">free clips used this month</span>
        </h1>
        ${usageBar(offer.used, offer.limit)}
        ${text}
        ${button}
      </div>`),
    gap,
    `<tr><td class="pad" bgcolor="${INK}" style="padding:32px 40px 26px 40px;background:${INK};border:1px solid #2A2A30;border-radius:6px;">
      <p style="margin:0 0 20px 0;font-family:${DISPLAY};font-size:20px;font-weight:800;line-height:1.25;color:#F4F4F5;">${offer.planName}<span style="font-weight:500;color:#B8B8BF;"> &nbsp;$${offer.priceUsd} a month</span></p>
      <table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0">${gives}</table>
    </td></tr>`,
    ...(layout.clips?.length ? [gap, card(`<div class="pad" style="padding:32px 40px 36px 40px;">${heading('Your latest clips')}${clipsHtml(layout.clips).replace('margin:32px 0 0 0', 'margin:20px 0 0 0')}</div>`)] : []),
    ...(layout.note ? [gap, card(`<div class="pad" style="padding:28px 40px 30px 40px;"><p class="b" style="margin:0;font-family:${SANS};font-size:16px;line-height:1.6;color:${BODY};">${layout.note}</p>
      <p class="t" style="margin:14px 0 0 0;font-family:${SANS};font-size:16px;font-weight:600;line-height:1.5;color:${INK};">The Clip Network team</p></div>`)] : []),
  ].join('\n');
}

function layoutHtml(layout: Layout): string {
  const site = siteBase();
  const paragraphs = layout.paragraphs
    .filter(Boolean)
    .map((p) => `<p class="b" style="margin:0 0 16px 0;font-family:${SANS};font-size:16px;line-height:1.6;color:${BODY};">${p}</p>`)
    .join('');
  const cta = layout.cta
    ? `<!--[if mso]><v:roundrect xmlns:v="urn:schemas-microsoft-com:vml" href="${layout.cta.url}" style="height:50px;v-text-anchor:middle;width:260px;" arcsize="12%" stroke="f" fillcolor="${LIME}"><center style="color:${INK};font-family:Arial,sans-serif;font-size:16px;font-weight:bold;">${layout.cta.label}</center></v:roundrect><![endif]-->
      <!--[if !mso]><!--><table role="presentation" cellpadding="0" cellspacing="0" border="0" class="btn" style="margin:24px 0 0 0;">
        <tr><td bgcolor="${LIME}" style="border-radius:6px;background:${LIME};">
          <a href="${layout.cta.url}" target="_blank" class="btn-a" style="display:inline-block;padding:17px 28px;font-family:${DISPLAY};font-size:16px;font-weight:700;line-height:1;color:${INK};text-decoration:none;border-radius:6px;">${layout.cta.label}</a>
        </td></tr>
      </table><!--<![endif]-->${layout.showLink ? `
      <p class="m" style="margin:20px 0 0 0;font-family:${SANS};font-size:12px;line-height:1.5;color:${MUTED};">Button not working? Paste this link into your browser:<br><a href="${layout.cta.url}" class="b" style="font-family:${MONO};font-size:12px;color:${BODY};word-break:break-all;">${layout.cta.url}</a></p>` : ''}`
    : '';
  const note = layout.note
    ? `<tr><td style="padding:0 40px 32px 40px;" class="pad"><div class="m ln" style="border-top:1px solid ${LINE};padding-top:20px;font-family:${SANS};font-size:13px;line-height:1.6;color:${MUTED};">${layout.note}</div></td></tr>`
    : '';
  const picture = layout.clips?.length ? clipsHtml(layout.clips) : layout.image ? imageHtml(layout.image, layout.cta?.url) : '';
  const small = (href: string, label: string) => `<a href="${href}" class="m" style="color:${MUTED};text-decoration:underline;">${label}</a>`;
  return `<!doctype html>
<html lang="en" xmlns:v="urn:schemas-microsoft-com:vml">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1">
<meta name="color-scheme" content="light dark">
<meta name="supported-color-schemes" content="light dark">
<title>${layout.headline}</title>
<style>
  :root{color-scheme:light dark;supported-color-schemes:light dark;}
  @media (max-width:600px){ .pad{padding-left:24px !important;padding-right:24px !important;} .h1{font-size:25px !important;} .num{font-size:80px !important;} .btn{width:100% !important;} .btn-a{display:block !important;text-align:center !important;} }
  @media (prefers-color-scheme:dark){${darkCss('')}}
  ${darkCss('[data-ogsc] ')}
</style>
</head>
<body class="bg" style="margin:0;padding:0;background:${PAPER};">
<div style="display:none;max-height:0;overflow:hidden;opacity:0;font-size:1px;line-height:1px;">${layout.preview}${'&#8199;&#65279;&#847;'.repeat(24)}</div>
<table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0" class="bg" bgcolor="${PAPER}" style="background:${PAPER};">
  <tr><td align="center" style="padding:32px 16px 40px 16px;">
    <table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0" style="max-width:560px;">
      <tr><td style="padding:0 0 20px 0;">
        <a href="${site}" target="_blank" style="text-decoration:none;">
          <img src="${site}/brand/logo-512.png" width="32" height="32" alt="" style="display:inline-block;vertical-align:middle;border:0;border-radius:6px;">
          <span class="t" style="display:inline-block;vertical-align:middle;margin-left:10px;font-family:${DISPLAY};font-size:17px;font-weight:700;letter-spacing:-0.01em;color:${INK};">Clip Network</span>
        </a>
      </td></tr>
      ${layout.offer ? offerHtml(layout, layout.offer) : `<tr><td class="card" bgcolor="${CARD}" style="background:${CARD};border:1px solid ${LINE};border-radius:6px;">
        <table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0">
          <tr><td class="pad" style="padding:40px 40px 40px 40px;">
            ${layout.progress ? progressHtml(layout.progress) : ''}
            <h1 class="h1 t" style="margin:0 0 16px 0;font-family:${DISPLAY};font-size:30px;font-weight:800;line-height:1.15;letter-spacing:-0.025em;color:${INK};">${layout.headline}</h1>
            ${paragraphs}
            ${layout.stats?.length ? `${statsHtml(layout.stats)}<div style="height:12px;line-height:12px;font-size:0;">&nbsp;</div>` : ''}
            ${cta}
            ${picture}
          </td></tr>
          ${note}
        </table>
      </td></tr>`}
      <tr><td class="m" style="padding:24px 0 0 0;font-family:${SANS};font-size:12px;line-height:1.7;color:${MUTED};">
        ${layout.footnote ? `<p style="margin:0 0 8px 0;">${layout.footnote}${layout.unsubscribeUrl ? ` ${small(layout.unsubscribeUrl, 'Unsubscribe')}` : ''}</p>` : ''}
        <p style="margin:0;">Clip Network finds the best moments in your streams and videos and turns them into clips.<br>
        ${small(site, 'clipnetwork.io')} &nbsp;&nbsp; ${small(`${site}/privacy`, 'Privacy')} &nbsp;&nbsp; ${small(`${site}/terms`, 'Terms')}</p>
      </td></tr>
    </table>
  </td></tr>
</table>
</body>
</html>`;
}

/** Plain-text part: same words as the HTML, with the link spelled out. */
function layoutText(name: string, lines: string[], cta?: { label: string; url?: string | undefined }, extra?: string): string {
  const parts = [`Hi ${name},`, ...lines.filter(Boolean)];
  if (cta?.url) parts.push(`${cta.label}: ${cta.url}`);
  if (extra) parts.push(extra);
  parts.push('Clip Network');
  return `${parts.join('\n\n')}\n`;
}

const SUPPORT_LINK = `<a href="mailto:${SUPPORT_EMAIL}" class="t" style="color:${INK};text-decoration:underline;">${SUPPORT_EMAIL}</a>`;

/** Splits a message on blank lines into paragraphs, keeps single line breaks and links our support address. */
function toParagraphs(message: string): string[] {
  return message.split(/\n{2,}/).map((p) => p.trim().replace(/\n/g, '<br>').replaceAll(SUPPORT_EMAIL, SUPPORT_LINK)).filter(Boolean);
}

function renderEmailParts(kind: EmailTemplateKind, params: EmailParams): RenderedEmail {
  const name = params.recipientName?.trim() || 'there';
  const hi = `Hi ${name},`;
  const url = params.actionUrl;
  const button = (label: string) => (url ? { label, url } : undefined);
  const workspace = params.workspaceName ?? 'your workspace';
  const plan = params.planName ?? 'paid';

  switch (kind) {
    case 'VERIFY_EMAIL': {
      const lines = ['Confirm this address and your account is ready. Then paste one past stream or video, and we find the moments worth posting.'];
      return {
        subject: 'Verify your Clip Network email address',
        html: layoutHtml({
          preview: 'Confirm your email to start making clips.',
          headline: 'Confirm your email',
          paragraphs: [hi, ...lines],
          cta: button('Confirm my email'),
          showLink: true,
          image: 'clips',
          note: 'Did not sign up for Clip Network? Ignore this email and no account will be made.',
        }),
        text: layoutText(name, ['Verify your Clip Network email address.', ...lines], { label: 'Confirm my email', url }),
      };
    }
    case 'PASSWORD_RESET': {
      const lines = ['Someone asked to reset the password for your Clip Network account. Choose a new one with the button below.'];
      return {
        subject: 'Reset your Clip Network password',
        html: layoutHtml({
          preview: 'This link works for 60 minutes.',
          headline: 'Reset your password',
          paragraphs: [hi, ...lines],
          cta: button('Choose a new password'),
          showLink: true,
          note: 'This link works for 60 minutes and only once. If you did not ask for it, ignore this email: your password stays the same.',
        }),
        text: layoutText(name, lines, { label: 'Choose a new password (works for 60 minutes)', url }),
      };
    }
    case 'WORKSPACE_INVITE': {
      const lines = [`You have been invited to <strong class="t" style="color:${INK};">${workspace}</strong> on Clip Network, where the team reviews clips, sets posting rules and tracks how each one does.`];
      const textLines = [`You have been invited to ${workspace} on Clip Network, where the team reviews clips, sets posting rules and tracks how each one does.`];
      return {
        subject: `You have been invited to ${params.workspaceName ?? 'a Clip Network workspace'}`,
        html: layoutHtml({
          preview: `Join ${workspace} on Clip Network.`,
          headline: `Join ${params.workspaceName ?? 'the team'}`,
          paragraphs: [hi, ...lines],
          cta: button('Accept invitation'),
          showLink: true,
          note: 'Not expecting this? You can ignore it. Nothing happens unless you accept.',
        }),
        text: layoutText(name, textLines, { label: 'Accept invitation', url }),
      };
    }
    case 'SUBSCRIPTION_ACTIVATED': {
      const line = `<strong class="t" style="color:${INK};">${workspace}</strong> is now on the <strong class="t" style="color:${INK};">${plan}</strong> plan. Your new clip and creator limits work right away.`;
      const textLine = `${workspace} is now on the ${plan} plan. Your new clip and creator limits work right away.`;
      return {
        subject: `Clip Network ${params.planName ?? ''} plan activated`,
        html: layoutHtml({
          preview: 'Your new limits are live.',
          headline: `Welcome to ${plan}`,
          paragraphs: [hi, line, 'Thank you for backing Clip Network. Add your next channel and new videos on it are clipped for you.'],
          cta: button('Open billing'),
        }),
        text: layoutText(name, [textLine], { label: 'Open billing', url }),
      };
    }
    case 'PAYMENT_FAILED': {
      const line = `The latest payment for <strong class="t" style="color:${INK};">${workspace}</strong> did not go through. Update your card to keep clipping without a break.`;
      const textLine = `The latest payment for ${workspace} did not go through. Update your card to keep clipping without a break.`;
      return {
        subject: 'Action required: Clip Network payment failed',
        html: layoutHtml({
          preview: 'Update your card to keep your plan.',
          headline: 'Your payment did not go through',
          paragraphs: [hi, line],
          cta: button('Update payment method'),
          note: 'Banks sometimes block a first charge from a new service. If your card is fine, try again or use another card.',
        }),
        text: layoutText(name, [textLine], { label: 'Update payment method', url }),
      };
    }
    case 'SUBSCRIPTION_CANCELLED': {
      const line = `The subscription for <strong class="t" style="color:${INK};">${workspace}</strong> is cancelled and the workspace is back on the Free plan. Your clips and settings are kept.`;
      const textLine = `The subscription for ${workspace} is cancelled and the workspace is back on the Free plan. Your clips and settings are kept.`;
      return {
        subject: 'Clip Network subscription cancelled',
        html: layoutHtml({
          preview: 'You are on the Free plan now. Your clips are kept.',
          headline: 'Subscription cancelled',
          paragraphs: [hi, line, 'Changed your mind? You can upgrade again any time from Billing.'],
          cta: button('Open billing'),
        }),
        text: layoutText(name, [textLine], { label: 'Open billing', url }),
      };
    }
    case 'ACTIVITY': {
      const headline = params.headline ?? 'Something in Clip Network needs you';
      const message = params.message ?? '';
      const label = params.actionLabel ?? 'Open Clip Network';
      const firstSentence = message.replace(/<br>/g, ' ').split(/(?<=[.!?])\s/)[0] ?? '';
      return {
        subject: headline,
        html: layoutHtml({
          preview: params.preview ?? firstSentence,
          headline,
          offer: params.offer,
          paragraphs: [...(params.offer ? [] : [hi]), ...toParagraphs(params.stats?.length ? params.statsIntro ?? '' : message)],
          cta: button(label),
          ...(params.note ? { note: toParagraphs(params.note).join('<br>') } : {}),
          footnote: params.footnote,
          unsubscribeUrl: params.unsubscribeUrl,
          image: params.image,
          clips: params.clips?.slice(0, 3),
          stats: params.stats,
          progress: params.progressStep && params.progressTotal && params.progressLabel
            ? { step: params.progressStep, total: params.progressTotal, label: params.progressLabel }
            : undefined,
        }),
        text: layoutText(name, [message, params.offer ? `${params.offer.planName}, $${params.offer.priceUsd} a month:\n${params.offer.gives.map((line) => `- ${line}`).join('\n')}` : '', ...(params.clips?.slice(0, 3) ?? []).map((clip) => `${clip.title} (${clock(clip.durationSec)}): ${clip.url}`)], { label, url },
          [params.note, [params.footnote, params.unsubscribeUrl ? `Unsubscribe: ${params.unsubscribeUrl}` : ''].filter(Boolean).join(' ')].filter(Boolean).join('\n\n')),
      };
    }
  }
}

/**
 * Dispatches transactional email via Resend REST API when RESEND_API_KEY is configured.
 * Never logs raw verification/reset tokens!
 */
export async function sendTransactionalEmail(params: { to: string; kind: EmailTemplateKind } & EmailParams): Promise<{ delivered: boolean; mode: 'RESEND_LIVE' | 'SANDBOX_LOG'; providerId?: string; error?: string }> {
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
  const RESEND_TIMEOUT_MS = 15_000;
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
          ...(params.replyTo ? { reply_to: params.replyTo } : {}),
          // Gmail and Yahoo show their own Unsubscribe for these, which people use instead of "Report spam".
          ...(params.unsubscribeUrl ? {
            headers: { 'List-Unsubscribe': `<${params.unsubscribeUrl}>`, 'List-Unsubscribe-Post': 'List-Unsubscribe=One-Click' },
          } : {}),
        }),
        // A stalled connection must not hold the caller (the billing webhook waits for its receipt email).
        signal: AbortSignal.timeout(RESEND_TIMEOUT_MS),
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
