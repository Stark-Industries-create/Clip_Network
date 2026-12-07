import { randomUUID } from 'node:crypto';
import type { PrismaClient } from '@prisma/client';
import { SAAS_PLANS } from '@clip-network/shared';
import { deletePrefix, type S3StorageConfig } from '../integrations/storage.js';
import { revokeStoredToken, type RevokeOutcome } from '../integrations/token-revoke.js';
import { cancelPaddleSubscriptionNow, isPaddleConfigured } from '../integrations/paddle.js';

/**
 * Deleting a workspace or an account, with a grace period.
 *
 * Asking starts the clock: a workspace's automation stops at once (no new recordings, renders or posts)
 * and an account is signed out everywhere with its developer keys revoked. Until the date, an owner can
 * cancel a workspace deletion, and signing in again cancels an account deletion. After it, the worker's
 * upkeep pass deletes for good: the workspace's paid subscription is cancelled, its social sign-ins are
 * revoked at the platforms, every stored file under its folder is deleted, then its rows. The audit log
 * keeps a record without the workspace (its link is cleared, not the entry).
 */

export const DELETION_GRACE_DAYS = 14;
const DAY = 86_400_000;

export interface AuditFn {
  (action: string, entityType: string, entityId: string, details: unknown, workspaceId?: string, userId?: string): Promise<void>;
}

export async function scheduleWorkspaceDeletion(prisma: PrismaClient, workspaceId: string, userId: string, now = new Date()) {
  const at = new Date(now.getTime() + DELETION_GRACE_DAYS * DAY);
  const updated = await prisma.workspace.updateMany({
    where: { id: workspaceId, deletionScheduledAt: null },
    data: { deletionScheduledAt: at, deletionRequestedById: userId },
  });
  return updated.count ? at : null;
}

export async function cancelWorkspaceDeletion(prisma: PrismaClient, workspaceId: string) {
  const updated = await prisma.workspace.updateMany({
    where: { id: workspaceId, deletionScheduledAt: { not: null } },
    data: { deletionScheduledAt: null, deletionRequestedById: null },
  });
  return updated.count > 0;
}

/**
 * Workspaces the account owns, sorted into: leaving (another owner stays), deleted with it (nobody else is
 * in it) and blocking (other people are in it but nobody else owns it: they would be left without an owner).
 */
async function ownership(prisma: PrismaClient, userId: string) {
  const memberships = await prisma.workspaceMember.findMany({
    where: { userId },
    select: { role: true, workspace: { select: { id: true, name: true, members: { select: { userId: true, role: true } } } } },
  });
  const deleteWith: string[] = [];
  const blocking: string[] = [];
  for (const { role, workspace } of memberships) {
    if (role !== 'OWNER') continue;
    const others = workspace.members.filter((member) => member.userId !== userId);
    if (!others.length) deleteWith.push(workspace.id);
    else if (!others.some((member) => member.role === 'OWNER')) blocking.push(workspace.name);
  }
  return { deleteWith, blocking };
}

export async function scheduleAccountDeletion(prisma: PrismaClient, userId: string, now = new Date()) {
  const { deleteWith, blocking } = await ownership(prisma, userId);
  if (blocking.length) return { ok: false as const, blocking };
  const at = new Date(now.getTime() + DELETION_GRACE_DAYS * DAY);
  await prisma.$transaction([
    prisma.user.update({ where: { id: userId }, data: { deletionScheduledAt: at } }),
    // Workspaces nobody else uses go with the account, on the same date.
    prisma.workspace.updateMany({
      where: { id: { in: deleteWith }, deletionScheduledAt: null },
      data: { deletionScheduledAt: at, deletionRequestedById: userId },
    }),
    prisma.session.deleteMany({ where: { userId } }),
    prisma.apiKey.updateMany({ where: { userId, revokedAt: null }, data: { revokedAt: now } }),
  ]);
  return { ok: true as const, at, workspaces: deleteWith };
}

/** Signing in again during the grace period keeps the account, and the workspaces that were going with it. */
export async function cancelAccountDeletion(prisma: PrismaClient, userId: string) {
  const user = await prisma.user.findUnique({ where: { id: userId }, select: { deletionScheduledAt: true } });
  if (!user?.deletionScheduledAt) return false;
  await prisma.$transaction([
    prisma.user.update({ where: { id: userId }, data: { deletionScheduledAt: null } }),
    prisma.workspace.updateMany({
      where: { deletionRequestedById: userId, deletionScheduledAt: { not: null } },
      data: { deletionScheduledAt: null, deletionRequestedById: null },
    }),
  ]);
  return true;
}

export interface PurgeDeps {
  storage: S3StorageConfig | null;
  logAudit: AuditFn;
  fetcher?: typeof fetch;
  /** Cancels a paid subscription; replaced in tests. */
  cancelSubscription?: (subscriptionId: string) => Promise<unknown>;
}

/** Deletes one workspace for good. Throws (and is retried next pass) if the subscription or the files cannot be removed. */
export async function purgeWorkspace(prisma: PrismaClient, workspaceId: string, deps: PurgeDeps) {
  const workspace = await prisma.workspace.findUnique({
    where: { id: workspaceId },
    select: { id: true, name: true, deletionScheduledAt: true, billingSubscriptionId: true, deletionRequestedById: true,
      socialAccounts: { select: { id: true, platform: true, encryptedToken: true } } },
  });
  if (!workspace?.deletionScheduledAt) return null;
  // A paying workspace must stop being billed before anything is gone.
  if (workspace.billingSubscriptionId) {
    const cancel = deps.cancelSubscription ?? (isPaddleConfigured() ? cancelPaddleSubscriptionNow : null);
    if (!cancel) throw new Error('A paid subscription cannot be cancelled while billing is not set up');
    await cancel(workspace.billingSubscriptionId);
  }
  const tokens: Partial<Record<RevokeOutcome, number>> = {};
  for (const account of workspace.socialAccounts) {
    const { outcome } = await revokeStoredToken(account.encryptedToken, deps.fetcher);
    tokens[outcome] = (tokens[outcome] ?? 0) + 1;
  }
  const folder = `workspaces/${workspace.id.replace(/[^A-Za-z0-9_-]/g, '')}/`;
  const filesDeleted = deps.storage ? await deletePrefix(deps.storage, folder, deps.fetcher) : 0;
  await prisma.workspace.delete({ where: { id: workspace.id } });
  await deps.logAudit('WORKSPACE_DELETED', 'Workspace', workspace.id,
    { name: workspace.name, filesDeleted, socialSignIns: tokens, requestedBy: workspace.deletionRequestedById }, undefined, undefined);
  return { filesDeleted, tokens };
}

/** Deletes one account for good. A workspace it still owns alone is handed to its longest-standing member. */
export async function purgeAccount(prisma: PrismaClient, userId: string, logAudit: AuditFn) {
  const user = await prisma.user.findUnique({ where: { id: userId }, select: { deletionScheduledAt: true } });
  if (!user?.deletionScheduledAt) return false;
  const owned = await prisma.workspaceMember.findMany({ where: { userId, role: 'OWNER' }, select: { workspaceId: true } });
  for (const { workspaceId } of owned) {
    // A client is an agency's customer, never its owner: it is not a candidate.
    const others = await prisma.workspaceMember.findMany({
      where: { workspaceId, userId: { not: userId }, role: { not: 'CLIENT' } }, orderBy: { createdAt: 'asc' },
    });
    if (!others.length || others.some((member) => member.role === 'OWNER')) continue;
    // Someone joined during the grace period: they become the owner rather than being locked out.
    const heir = others.find((member) => member.role === 'ADMIN') ?? others[0]!;
    await prisma.workspaceMember.update({ where: { id: heir.id }, data: { role: 'OWNER' } });
    await logAudit('WORKSPACE_OWNER_HANDED_OVER', 'WorkspaceMember', heir.id, { reason: 'previous owner deleted their account' }, workspaceId, undefined);
  }
  await prisma.user.delete({ where: { id: userId } });
  await logAudit('ACCOUNT_DELETED', 'User', userId, {}, undefined, undefined);
  return true;
}

/** The upkeep pass: everything whose date has come. One failure does not stop the others. */
export async function runDeletionPass(prisma: PrismaClient, deps: PurgeDeps, now = new Date()) {
  const [workspaces, users] = await Promise.all([
    prisma.workspace.findMany({ where: { deletionScheduledAt: { lte: now } }, select: { id: true }, take: 20 }),
    prisma.user.findMany({ where: { deletionScheduledAt: { lte: now } }, select: { id: true }, take: 50 }),
  ]);
  const result = { workspaces: 0, accounts: 0, failed: 0 };
  // Workspaces first: an account's own workspaces are due on the same date.
  for (const { id } of workspaces) {
    try {
      if (await purgeWorkspace(prisma, id, deps)) result.workspaces += 1;
    } catch (error) {
      result.failed += 1;
      console.error('Workspace deletion failed; will retry', id, error instanceof Error ? error.message : error);
    }
  }
  for (const { id } of users) {
    try {
      if (await purgeAccount(prisma, id, deps.logAudit)) result.accounts += 1;
    } catch (error) {
      result.failed += 1;
      console.error('Account deletion failed; will retry', id, error instanceof Error ? error.message : error);
    }
  }
  return result;
}

/**
 * Someone who belongs to no workspace (their only one was deleted, or they were removed from a team) would be
 * stuck: every page needs a workspace, deleting the account included. Signing in gives them a fresh, empty
 * free workspace, as at sign-up. Returns it, or null when they already belong to one.
 */
export async function ensureOwnWorkspace(prisma: PrismaClient, user: { id: string; name: string }, logAudit: AuditFn) {
  if (await prisma.workspaceMember.count({ where: { userId: user.id } })) return null;
  const name = `${user.name.split(' ')[0] || 'My'}'s Studio`;
  const slug = `${name.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 36) || 'workspace'}-${randomUUID().slice(0, 6)}`;
  const workspace = await prisma.$transaction(async (tx) => {
    const created = await tx.workspace.create({ data: {
      name, slug, planTier: SAAS_PLANS.FREE.id, monthlyClipLimit: SAAS_PLANS.FREE.monthlyClipLimit, subscriptionStatus: 'ACTIVE',
      billingProviderMode: isPaddleConfigured() ? 'PADDLE' : 'SANDBOX_WEBHOOK', clipMode: 'MOMENTS',
    } });
    await tx.workspaceMember.create({ data: { workspaceId: created.id, userId: user.id, role: 'OWNER' } });
    return created;
  });
  await logAudit('WORKSPACE_CREATED', 'Workspace', workspace.id, { reason: 'signed in without a workspace' }, workspace.id, user.id);
  return workspace;
}
