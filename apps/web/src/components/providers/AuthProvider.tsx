'use client';

import React, { createContext, useCallback, useContext, useEffect, useState } from 'react';
import { saidByUpgradePrompt } from '@/lib/plan-limit';
import { AlertCircle, Award, CheckCircle2, Info } from 'lucide-react';
import {
  apiRequest,
  COOKIE_SESSION,
  type PlanDef,
  type SaasUser,
  type SaasWorkspace,
} from '@/lib/saas-types';
import { clearApiCache } from '@/lib/api-cache';
import { clearMediaUrls } from '@/lib/media-url-cache';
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

/**
 * A link or button shown in a toast, e.g. "Upgrade" next to a plan-limit error (href), or "Undo" after the Clips
 * library archives clips (onClick, which also closes the toast so it cannot be pressed twice).
 */
export interface ToastAction {
  label: string;
  href?: string;
  onClick?: () => void;
}

/** `milestone` is a round-number moment (first clip approved, 25 posts live) and stays a little longer. */
export type ToastTone = 'info' | 'success' | 'error' | 'milestone';

export interface ToastNotice {
  id: string;
  tone: ToastTone;
  message: string;
  /** How long it stays, for the draining bar. */
  ms: number;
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
  notify: (message: string, tone?: ToastTone, action?: ToastAction) => void;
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

  const notify = useCallback((message: string, tone: ToastTone = 'info', action?: ToastAction) => {
    if (saidByUpgradePrompt(message)) return;
    const id = `${Date.now()}-${Math.random().toString(36).slice(2, 6)}`;
    // A toast with a link stays long enough to reach it; a milestone stays long enough to enjoy.
    const ms = action ? 9000 : tone === 'milestone' ? 7000 : 4500;
    setToasts((prev) => [...prev.slice(-2), { id, tone, message, ms, ...(action ? { action } : {}) }]);
    setTimeout(() => {
      setToasts((prev) => prev.filter((t) => t.id !== id));
    }, ms);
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
      // Signed out by the server: the next person to sign in on this tab must not see this person's cached answers.
      clearApiCache();
      clearMediaUrls();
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
    // Kept answers belong to the old workspace; the page reloads anyway, this keeps it true if that ever changes.
    clearApiCache();
    clearMediaUrls();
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
        notify(typeof res.json.error === 'string' ? res.json.error : 'Could not accept the invitation. Try again.', 'error');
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
      // A new sign-in starts with an empty cache, whoever was signed in on this tab before.
      clearApiCache();
      clearMediaUrls();
      // The API already set the session cookie on the sign-in response.
      writeStorage(SIGNED_IN_HINT_KEY, '1');
      setToken(COOKIE_SESSION);
      setUser(payload.user);
      setWorkspace(payload.workspace);
      if (payload.devVerificationToken) {
        setDevVerificationToken(payload.devVerificationToken);
      }
      await hydrateMe();
      if (payload.accountDeletionCancelled) notify('Account deletion cancelled because you signed in.', 'success');
      if (payload.newWorkspaceCreated) notify("You weren't in a workspace, so a new one was made.", 'info');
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
    // The cookie session's marker is the same for everyone, so kept answers must not outlive the person.
    clearApiCache();
    clearMediaUrls();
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
          // --toast-offset lifts the toasts above a page's fixed bottom bar (the review queue's decision bar on
          // phones); toast-stack lets a page move them to the left with data-toast-side (globals.css).
          className="toast-stack fixed bottom-[calc(1.25rem+var(--toast-offset,0px))] right-5 z-50 flex w-full max-w-sm flex-col gap-2 px-4 sm:px-0"
        >
          {toasts.map((t) => <Toast key={t.id} toast={t} onDismiss={(id) => setToasts((prev) => prev.filter((x) => x.id !== id))} />)}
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

/**
 * One toast: an icon for its tone, the message, an optional link, and a thin bar that drains while it stays.
 * Success drains in lime (the work moved); a milestone gets a mono label and a lime stamp.
 */
function Toast({ toast: t, onDismiss }: { toast: ToastNotice; onDismiss: (id: string) => void }) {
  const Icon = t.tone === 'error' ? AlertCircle : t.tone === 'milestone' ? Award : t.tone === 'success' ? CheckCircle2 : Info;
  return (
    <div
      className={`animate-toast-in relative overflow-hidden rounded-md border bg-card text-xs font-medium text-foreground shadow-lg ${
        t.tone === 'error' ? 'border-destructive/60' : t.tone === 'success' || t.tone === 'milestone' ? 'border-primary/50' : 'border-border'}`}
    >
      <div className="flex items-start gap-2.5 px-3.5 py-2.5">
        {t.tone === 'milestone' ? (
          <span aria-hidden className="animate-stamp-in mt-0.5 flex h-6 w-6 shrink-0 items-center justify-center rounded-[4px] bg-primary text-primary-foreground">
            <Icon className="h-3.5 w-3.5" />
          </span>
        ) : (
          <Icon aria-hidden className={`mt-px h-4 w-4 shrink-0 ${t.tone === 'error' ? 'text-destructive' : t.tone === 'success' ? 'text-primary' : 'text-muted-foreground'}`} />
        )}
        <div className="min-w-0 flex-1 leading-relaxed">
          {t.tone === 'milestone' && <p className="font-mono text-[11px] font-normal text-muted-foreground">Milestone</p>}
          <span className={t.tone === 'error' ? 'text-destructive' : t.tone === 'milestone' ? 'text-sm font-semibold' : undefined}>{t.message}</span>
          {t.action?.href ? (
            <a href={t.action.href} className="ml-1.5 whitespace-nowrap text-primary underline underline-offset-2">
              {t.action.label}
            </a>
          ) : t.action?.onClick ? (
            <button type="button" onClick={() => { t.action?.onClick?.(); onDismiss(t.id); }}
              className="ml-1.5 whitespace-nowrap text-primary underline underline-offset-2">
              {t.action.label}
            </button>
          ) : null}
        </div>
      </div>
      <span aria-hidden
        className={`animate-toast-drain absolute inset-x-0 bottom-0 h-0.5 ${t.tone === 'error' ? 'bg-destructive/70' : t.tone === 'info' ? 'bg-muted-foreground/50' : 'bg-primary'}`}
        style={{ animationDuration: `${t.ms}ms` }} />
    </div>
  );
}
