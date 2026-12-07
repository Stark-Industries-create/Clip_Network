'use client';

import React, { createContext, useCallback, useContext, useEffect, useState } from 'react';
import {
  apiRequest,
  COOKIE_SESSION,
  type PlanDef,
  type SaasUser,
  type SaasWorkspace,
} from '@/lib/saas-types';
import { onPublicSiteHost } from '@/lib/hosts';
import { capturePendingLinkFromUrl } from '@/lib/pending-link';
import {
  activeWorkspaceId,
  capturePendingInviteFromUrl,
  clearPendingInvite,
  homeFor,
  setActiveWorkspaceId,
  takePendingInvite,
  type WorkspaceChoice,
} from '@/lib/active-workspace';

/** Where the session token used to be kept; read once to move it into the httpOnly cookie, then removed. */
const LEGACY_TOKEN_STORAGE_KEY = 'clip_network_session_token';
/** Not a credential: only says a session cookie probably exists, so boot retries while the API is down. */
const SIGNED_IN_HINT_KEY = 'clip_network_signed_in';

function readStorage(key: string) {
  try {
    return typeof window !== 'undefined' ? localStorage.getItem(key) : null;
  } catch {
    return null;
  }
}

function writeStorage(key: string, value: string | null) {
  try {
    if (typeof window === 'undefined') return;
    if (value === null) localStorage.removeItem(key);
    else localStorage.setItem(key, value);
  } catch {
    // Storage blocked: the cookie session still works.
  }
}
const THEME_STORAGE_KEY = 'clip_network_theme';

/** A link shown in a toast, e.g. "Upgrade" next to a plan-limit error. */
export interface ToastAction {
  label: string;
  href: string;
}

export interface ToastNotice {
  id: string;
  tone: 'info' | 'success' | 'error';
  message: string;
  action?: ToastAction;
}

interface AuthContextValue {
  booting: boolean;
  /**
   * COOKIE_SESSION while signed in, null otherwise. The real session token lives in an httpOnly cookie
   * that page scripts cannot read; apiRequest sends it automatically.
   */
  token: string | null;
  user: SaasUser | null;
  workspace: SaasWorkspace | null;
  workspaceRole: string | null;
  /** Every workspace this person belongs to, with their role in each. */
  workspaces: WorkspaceChoice[];
  /** Opens another of the person's workspaces (a full page load, so no page keeps the old one's data). */
  switchWorkspace: (id: string) => void;
  /** What the signed-in person's role allows beyond reading, e.g. 'clip.review', 'clip.edit'. */
  permissions: string[];
  plans: PlanDef[];
  devVerificationToken: string | null;
  theme: 'dark' | 'light';
  toggleTheme: () => void;
  notify: (message: string, tone?: 'info' | 'success' | 'error', action?: ToastAction) => void;
  setSession: (payload: {
    /** Ignored: browsers get the session as a cookie. Kept so existing callers compile. */
    token?: string;
    user: SaasUser;
    workspace: SaasWorkspace;
    devVerificationToken?: string;
    accountDeletionCancelled?: boolean;
    newWorkspaceCreated?: boolean;
  }) => Promise<void>;
  refreshSession: () => Promise<void>;
  logout: () => Promise<void>;
}

const AuthContext = createContext<AuthContextValue | null>(null);

export function AuthProvider({ children }: { children: React.ReactNode }) {
  const [booting, setBooting] = useState(true);
  const [token, setToken] = useState<string | null>(null);
  const [user, setUser] = useState<SaasUser | null>(null);
  const [workspace, setWorkspace] = useState<SaasWorkspace | null>(null);
  const [workspaceRole, setWorkspaceRole] = useState<string | null>(null);
  const [permissions, setPermissions] = useState<string[]>([]);
  const [workspaces, setWorkspaces] = useState<WorkspaceChoice[]>([]);
  const [plans, setPlans] = useState<PlanDef[]>([]);
  const [devVerificationToken, setDevVerificationToken] = useState<string | null>(null);
  const [theme, setTheme] = useState<'dark' | 'light'>('dark');
  const [toasts, setToasts] = useState<ToastNotice[]>([]);

  // A link pasted on the home page arrives as ?link= on sign-up, sign-in or the dashboard (lib/pending-link.ts).
  // An invite opened from its email arrives as /settings/team?invite= (lib/active-workspace.ts).
  useEffect(() => { capturePendingLinkFromUrl(); capturePendingInviteFromUrl(); }, []);

  const notify = useCallback((message: string, tone: 'info' | 'success' | 'error' = 'info', action?: ToastAction) => {
    const id = `${Date.now()}-${Math.random().toString(36).slice(2, 6)}`;
    setToasts((prev) => [...prev.slice(-2), { id, tone, message, ...(action ? { action } : {}) }]);
    // A toast with a link stays long enough to reach it.
    setTimeout(() => {
      setToasts((prev) => prev.filter((t) => t.id !== id));
    }, action ? 9000 : 4500);
  }, []);

  useEffect(() => {
    const savedTheme =
      typeof window !== 'undefined' ? localStorage.getItem(THEME_STORAGE_KEY) : null;
    if (savedTheme === 'light' || savedTheme === 'dark') {
      setTheme(savedTheme);
    }
  }, []);

  useEffect(() => {
    const root = document.documentElement;
    if (theme === 'dark') root.classList.add('dark');
    else root.classList.remove('dark');
    if (typeof window !== 'undefined') {
      localStorage.setItem(THEME_STORAGE_KEY, theme);
    }
  }, [theme]);

  const toggleTheme = useCallback(() => {
    setTheme((prev) => (prev === 'dark' ? 'light' : 'dark'));
  }, []);

  /** Loads the signed-in user. Returns false only when the server could not be reached or failed. */
  const hydrateMe = useCallback(async (): Promise<boolean> => {
    const res = await apiRequest<{
      user: SaasUser;
      workspace: SaasWorkspace;
      workspaceRole: string;
      permissions?: string[];
      workspaces?: WorkspaceChoice[];
    }>('/api/v1/auth/me');
    if (!res.ok || !res.json.data) {
      // Only the server rejecting the session signs the user out. A network error or a restart during a
      // deploy (status 0 or 5xx) keeps the session so the app can recover once the API is back.
      if (res.status !== 401 && res.status !== 403) return false;
      // The kept workspace may be one this person was removed from: try their own before signing out.
      if (res.status === 401 && activeWorkspaceId()) {
        setActiveWorkspaceId(null);
        return hydrateMe();
      }
      writeStorage(SIGNED_IN_HINT_KEY, null);
      setToken(null);
      setUser(null);
      setWorkspace(null);
      setWorkspaceRole(null);
      setPermissions([]);
      setWorkspaces([]);
      return true;
    }
    writeStorage(SIGNED_IN_HINT_KEY, '1');
    setToken(COOKIE_SESSION);
    setUser(res.json.data.user);
    setWorkspace(res.json.data.workspace);
    setWorkspaceRole(res.json.data.workspaceRole);
    const choices = res.json.data.workspaces ?? [];
    // Signed in with no workspace chosen in this browser: open the one most recently joined (an agency the
    // person was invited to) rather than the empty one every sign-up starts with.
    const latest = choices[choices.length - 1];
    if (!activeWorkspaceId() && choices.length > 1 && latest && latest.id !== res.json.data.workspace.id) {
      setActiveWorkspaceId(latest.id);
      return hydrateMe();
    }
    setPermissions(res.json.data.permissions ?? []);
    setWorkspaces(choices);
    return true;
  }, []);

  const switchWorkspace = useCallback((id: string) => {
    const choice = workspaces.find((w) => w.id === id);
    if (!choice) return;
    setActiveWorkspaceId(id);
    window.location.assign(homeFor(choice.role));
  }, [workspaces]);

  // An invite opened from its email is accepted once the person is signed in with a verified address, and
  // the app then opens the workspace they joined.
  const emailVerified = Boolean(user?.emailVerified);
  useEffect(() => {
    if (!token || !emailVerified) return;
    const inviteToken = takePendingInvite();
    if (!inviteToken) return;
    // Taken before the request, so a second run of this effect cannot send the same invite again.
    clearPendingInvite();
    void (async () => {
      const res = await apiRequest<{ workspaceId: string; role: string }>('/api/v1/workspace/invites/accept', {
        method: 'POST', token, body: { token: inviteToken },
      });
      if (res.ok && res.json.data) {
        setActiveWorkspaceId(res.json.data.workspaceId);
        window.location.assign(homeFor(res.json.data.role));
      } else {
        notify(typeof res.json.error === 'string' ? res.json.error : 'Could not accept the invitation.', 'error');
      }
    })();
  }, [token, emailVerified, notify]);

  useEffect(() => {
    let active = true;
    async function boot() {
      const plansRes = await apiRequest<PlanDef[]>('/api/v1/billing/plans');
      if (active && plansRes.ok && plansRes.json.data) {
        setPlans(plansRes.json.data);
      }
      // Migration: a token left in localStorage by an older version is swapped once for the httpOnly
      // cookie (the old token stops working) and removed from storage either way.
      const legacyToken = readStorage(LEGACY_TOKEN_STORAGE_KEY);
      if (legacyToken) {
        writeStorage(LEGACY_TOKEN_STORAGE_KEY, null);
        const moved = await apiRequest('/api/v1/auth/session-cookie', { method: 'POST', token: legacyToken });
        if (moved.ok) writeStorage(SIGNED_IN_HINT_KEY, '1');
      }
      if (readStorage(SIGNED_IN_HINT_KEY)) {
        // While the API is unreachable, keep the loading screen and retry instead of signing out.
        for (let delay = 2_000; active && !(await hydrateMe()); delay = Math.min(delay * 2, 30_000)) {
          await new Promise((resolve) => setTimeout(resolve, delay));
        }
      } else if (!onPublicSiteHost()) {
        // No hint (new visitor, or storage cleared): one check whether a session cookie exists. Skipped on the
        // public site's own domain: the session lives on the app's domain, so the check there only ever
        // answered 401 (a console error on every public page).
        await hydrateMe();
      }
      if (active) setBooting(false);
    }
    void boot();
    return () => {
      active = false;
    };
  }, [hydrateMe]);

  const setSession = useCallback(
    async (payload: {
      token?: string;
      user: SaasUser;
      workspace: SaasWorkspace;
      devVerificationToken?: string;
      accountDeletionCancelled?: boolean;
      newWorkspaceCreated?: boolean;
    }) => {
      // The API already set the session cookie on the sign-in response.
      writeStorage(SIGNED_IN_HINT_KEY, '1');
      setToken(COOKIE_SESSION);
      setUser(payload.user);
      setWorkspace(payload.workspace);
      if (payload.devVerificationToken) {
        setDevVerificationToken(payload.devVerificationToken);
      }
      await hydrateMe();
      if (payload.accountDeletionCancelled) notify('Welcome back. Signing in cancelled the deletion of your account.', 'success');
      if (payload.newWorkspaceCreated) notify('You were not in any workspace any more, so we made you a new, empty one.', 'info');
    },
    [hydrateMe, notify],
  );

  const refreshSession = useCallback(async () => {
    if (token) await hydrateMe();
  }, [token, hydrateMe]);

  const logout = useCallback(async () => {
    // Always asks the API: it revokes the session and clears the httpOnly cookie, which only it can do.
    await apiRequest('/api/v1/auth/logout', { method: 'POST' });
    writeStorage(SIGNED_IN_HINT_KEY, null);
    writeStorage(LEGACY_TOKEN_STORAGE_KEY, null);
    setActiveWorkspaceId(null);
    setToken(null);
    setUser(null);
    setWorkspace(null);
    setWorkspaceRole(null);
    setPermissions([]);
    setWorkspaces([]);
    setDevVerificationToken(null);
  }, []);

  return (
    <AuthContext.Provider
      value={{
        booting,
        token,
        user,
        workspace,
        workspaceRole,
        workspaces,
        switchWorkspace,
        permissions,
        plans,
        devVerificationToken,
        theme,
        toggleTheme,
        notify,
        setSession,
        refreshSession,
        logout,
      }}
    >
      {children}
      {toasts.length > 0 && (
        <div
          aria-live="polite"
          className="fixed bottom-5 right-5 z-50 flex flex-col gap-2 max-w-sm w-full px-4 sm:px-0"
        >
          {toasts.map((t) => (
            <div
              key={t.id}
              className={`rounded-md border px-3.5 py-2.5 text-xs font-medium shadow-lg backdrop-blur-sm ${
                t.tone === 'error'
                  ? 'border-destructive/60 bg-background text-destructive'
                  : t.tone === 'success'
                    ? 'border-primary/60 bg-background text-foreground'
                    : 'border-border bg-card text-foreground'
              }`}
            >
              {t.message}
              {t.action && (
                <a href={t.action.href} className="ml-1.5 whitespace-nowrap text-primary underline underline-offset-2">
                  {t.action.label}
                </a>
              )}
            </div>
          ))}
        </div>
      )}
    </AuthContext.Provider>
  );
}

export function useAuth() {
  const ctx = useContext(AuthContext);
  if (!ctx) throw new Error('useAuth must be used within AuthProvider');
  return ctx;
}
