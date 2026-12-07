/**
 * Which of a person's workspaces the app is working in. Everyone gets their own workspace at sign-up, so a
 * person invited to an agency (as a teammate or as a client) belongs to two or more. The API picks the
 * workspace from the X-Workspace-Id header (the oldest membership without it); apiRequest sends the one
 * kept here. Not a credential: the API checks the membership on every request.
 */

export const ACTIVE_WORKSPACE_KEY = 'cn.workspace';
/** A workspace invite opened from its email link, kept until the person is signed in and verified. */
export const PENDING_INVITE_KEY = 'cn.pendingInvite';

export interface WorkspaceChoice {
  id: string;
  name: string;
  role: string;
}

export function activeWorkspaceId(): string | null {
  try {
    return typeof window !== 'undefined' ? window.localStorage.getItem(ACTIVE_WORKSPACE_KEY) : null;
  } catch {
    return null;
  }
}

export function setActiveWorkspaceId(id: string | null): void {
  try {
    if (typeof window === 'undefined') return;
    if (id) window.localStorage.setItem(ACTIVE_WORKSPACE_KEY, id);
    else window.localStorage.removeItem(ACTIVE_WORKSPACE_KEY);
  } catch { /* storage blocked: the API uses the person's first workspace */ }
}

/**
 * The invite email links to /settings/team?invite=<token>. Signed out, that page sends the person to sign in
 * first, so the token is kept in this tab's session storage and taken out of the address bar.
 */
export function capturePendingInviteFromUrl(): void {
  try {
    const url = new URL(window.location.href);
    const token = url.searchParams.get('invite');
    if (url.pathname !== '/settings/team' || token === null) return;
    if (/^[A-Za-z0-9_-]{8,256}$/.test(token)) window.sessionStorage.setItem(PENDING_INVITE_KEY, token);
    url.searchParams.delete('invite');
    window.history.replaceState(window.history.state, '', `${url.pathname}${url.search}${url.hash}`);
  } catch { /* storage blocked: the person pastes the invite code on the Team page */ }
}

export function takePendingInvite(): string | null {
  try {
    return window.sessionStorage.getItem(PENDING_INVITE_KEY);
  } catch {
    return null;
  }
}

export function clearPendingInvite(): void {
  try {
    window.sessionStorage.removeItem(PENDING_INVITE_KEY);
  } catch { /* nothing kept */ }
}

/** The page a role starts on: clients have their own review page and nothing else. */
export function homeFor(role: string | null | undefined): string {
  return role === 'CLIENT' ? '/client' : '/dashboard';
}

/** The header that keeps a direct fetch() in the active workspace, as apiRequest does. */
export function workspaceHeader(): Record<string, string> {
  const id = activeWorkspaceId();
  return id ? { 'X-Workspace-Id': id } : {};
}
