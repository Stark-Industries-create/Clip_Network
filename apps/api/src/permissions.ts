import type { WorkspaceRole } from '@clip-network/shared';

/**
 * What each workspace role may do beyond reading. Routes that are not listed here use the role ladder
 * in auth.ts (VIEWER < EDITOR/OPERATOR < MEMBER < ADMIN < OWNER) through `requireAuth(..., minRole)`.
 *
 * - OPERATOR reviews: approves, rejects and asks for changes, and schedules posts.
 * - EDITOR fixes clips: edits and regenerates them, which sends the new version back for review.
 */
export type Permission = 'clip.review' | 'clip.edit' | 'post.schedule';

const MATRIX: Record<Permission, readonly WorkspaceRole[]> = {
  'clip.review': ['OWNER', 'ADMIN', 'MEMBER', 'OPERATOR'],
  'clip.edit': ['OWNER', 'ADMIN', 'MEMBER', 'EDITOR'],
  // Choosing when and with what caption an approved clip posts, and cancelling a post before it goes out.
  'post.schedule': ['OWNER', 'ADMIN', 'MEMBER', 'OPERATOR'],
};

export function roleCan(role: WorkspaceRole, permission: Permission) {
  return MATRIX[permission].includes(role);
}

/** Permissions of a role, for the web app to show or hide controls. */
export function permissionsFor(role: WorkspaceRole): Permission[] {
  return (Object.keys(MATRIX) as Permission[]).filter((permission) => roleCan(role, permission));
}
