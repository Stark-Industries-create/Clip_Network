import { randomInt } from 'node:crypto';
import { Prisma, type PrismaClient } from '@prisma/client';

/**
 * User referrals (docs/FUNNEL_PLAN.md, phase 5). Every workspace has an invite link, clipnetwork.io/?ref=CODE. The
 * site keeps the code in its first-touch cookie (services/signup-attribution.ts), sign-up links the new workspace to
 * the one that invited it, and once the new workspace has its first finished clip both get REFERRAL_BONUS extra
 * clips for the month. Extra clips are added to monthlyClipLimit and counted in bonusClips, which the monthly reset
 * takes back off (billing-period.ts). A workspace earns at most MAX_REWARDS_PER_MONTH rewards a month for inviting.
 */
export const REFERRAL_BONUS = 20;
export const MAX_REWARDS_PER_MONTH = 10;

// No 0/O or 1/I/L, so a code read aloud or retyped still works (same alphabet as waitlist invite codes).
const CODE_ALPHABET = 'ABCDEFGHJKMNPQRSTUVWXYZ23456789';

function newCode() {
  let code = '';
  for (let i = 0; i < 8; i += 1) code += CODE_ALPHABET[randomInt(CODE_ALPHABET.length)];
  return code;
}

/** The workspace's invite code, made on first use. Never the same as a waitlist invite code. */
export async function ensureReferralCode(prisma: PrismaClient, workspaceId: string): Promise<string> {
  const current = await prisma.workspace.findUnique({ where: { id: workspaceId }, select: { referralCode: true } });
  if (current?.referralCode) return current.referralCode;
  for (let attempt = 0; attempt < 5; attempt += 1) {
    const code = newCode();
    if (await prisma.waitlistEntry.findUnique({ where: { referralCode: code }, select: { id: true } })) continue;
    try {
      const updated = await prisma.workspace.updateMany({ where: { id: workspaceId, referralCode: null }, data: { referralCode: code } });
      if (updated.count) return code;
      const now = await prisma.workspace.findUnique({ where: { id: workspaceId }, select: { referralCode: true } });
      if (now?.referralCode) return now.referralCode;
    } catch (error) {
      if (!(error instanceof Prisma.PrismaClientKnownRequestError && error.code === 'P2002')) throw error;
    }
  }
  throw new Error('Could not create an invite code.');
}

/** At sign-up: link the new workspace to the workspace whose invite code brought the person, if any. */
export async function linkReferral(prisma: PrismaClient, workspaceId: string, inviteCode: string | null | undefined) {
  if (!inviteCode) return;
  const referrer = await prisma.workspace.findUnique({ where: { referralCode: inviteCode.toUpperCase() }, select: { id: true } });
  if (!referrer || referrer.id === workspaceId) return;
  await prisma.workspace.updateMany({ where: { id: workspaceId, referredByWorkspaceId: null }, data: { referredByWorkspaceId: referrer.id } });
}

const grant = { monthlyClipLimit: { increment: REFERRAL_BONUS }, bonusClips: { increment: REFERRAL_BONUS } };

/** Rewards referred workspaces that made their first clip, and the workspaces that invited them. */
export async function runReferralRewards(prisma: PrismaClient, now = new Date()) {
  const due = await prisma.workspace.findMany({
    where: { referredByWorkspaceId: { not: null }, referralRewardedAt: null, clips: { some: { executionStatus: 'COMPLETED' } } },
    select: { id: true, referredByWorkspaceId: true },
    take: 200,
  });
  const monthStart = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), 1));
  let rewarded = 0;
  for (const ws of due) {
    const referrerId = ws.referredByWorkspaceId!;
    const done = await prisma.$transaction(async (tx) => {
      // Claim first: two workers can never reward the same workspace twice.
      const claimed = await tx.workspace.updateMany({ where: { id: ws.id, referralRewardedAt: null }, data: { referralRewardedAt: now, ...grant } });
      if (!claimed.count) return false;
      const earned = await tx.workspace.count({ where: { referredByWorkspaceId: referrerId, referralRewardedAt: { gte: monthStart } } });
      // `earned` includes this one, so the referrer is paid for the first MAX_REWARDS_PER_MONTH of the month.
      if (earned <= MAX_REWARDS_PER_MONTH) await tx.workspace.updateMany({ where: { id: referrerId }, data: grant });
      return true;
    });
    if (done) rewarded += 1;
  }
  return { rewarded };
}

/** What the invite page shows. */
export async function referralSummary(prisma: PrismaClient, workspaceId: string) {
  const code = await ensureReferralCode(prisma, workspaceId);
  const [joined, rewarded] = await Promise.all([
    prisma.workspace.count({ where: { referredByWorkspaceId: workspaceId } }),
    prisma.workspace.count({ where: { referredByWorkspaceId: workspaceId, referralRewardedAt: { not: null } } }),
  ]);
  const site = (process.env['PUBLIC_SITE_URL']?.trim() || process.env['PUBLIC_APP_URL']?.trim() || '').replace(/\/$/, '');
  return { code, link: `${site}/?ref=${code}`, joined, rewarded, bonusPerReferral: REFERRAL_BONUS, maxRewardsPerMonth: MAX_REWARDS_PER_MONTH };
}
