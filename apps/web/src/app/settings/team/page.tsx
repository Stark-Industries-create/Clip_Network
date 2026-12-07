'use client';

import React, { useCallback, useEffect, useState } from 'react';
import { ChevronDown, Trash2, UserPlus } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Badge } from '@/components/ui/badge';
import { AppShell } from '@/components/layout/AppShell';
import { SettingsTabs } from '@/components/layout/SettingsTabs';
import { useAuth } from '@/components/providers/AuthProvider';
import { apiRequest } from '@/lib/saas-types';
import { humanize } from '@/lib/humanize';
import { Select } from '@/components/ui/select';
import { homeFor, setActiveWorkspaceId } from '@/lib/active-workspace';

type InviteRole = 'ADMIN' | 'MEMBER' | 'OPERATOR' | 'EDITOR' | 'VIEWER' | 'CLIENT';

interface CampaignOption { id: string; name: string }

interface MemberRow {
  id: string;
  role: string;
  joinedAt: string;
  /** For a CLIENT: the campaigns whose clips they may see and approve. */
  campaignIds?: string[];
  user: { id: string; name: string; email: string; status: string; emailVerified: boolean };
}

interface InviteRow {
  id: string;
  email: string;
  role: string;
  expiresAt: string;
}

export default function TeamSettingsPage() {
  const { token, workspaceRole, notify } = useAuth();
  const [members, setMembers] = useState<MemberRow[]>([]);
  const [invites, setInvites] = useState<InviteRow[]>([]);
  const [inviteEmail, setInviteEmail] = useState('');
  const [inviteRole, setInviteRole] = useState<InviteRole>('MEMBER');
  const [inviteCampaigns, setInviteCampaigns] = useState<string[]>([]);
  const [campaigns, setCampaigns] = useState<CampaignOption[]>([]);
  const [acceptToken, setAcceptToken] = useState('');
  const [lastDevToken, setLastDevToken] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [memberBusy, setMemberBusy] = useState<string | null>(null);
  const [loadState, setLoadState] = useState<'loading' | 'ready' | 'error'>('loading');

  const canManage = workspaceRole === 'OWNER' || workspaceRole === 'ADMIN';

  const load = useCallback(async () => {
    if (!token) return;
    const mRes = await apiRequest<MemberRow[]>('/api/v1/workspace/members', { token });
    if (mRes.ok && mRes.json.data) setMembers(mRes.json.data);
    setLoadState(mRes.ok && mRes.json.data ? 'ready' : 'error');
    if (canManage) {
      const [iRes, cRes] = await Promise.all([
        apiRequest<InviteRow[]>('/api/v1/workspace/invites', { token }),
        apiRequest<CampaignOption[]>('/api/v1/campaigns', { token }),
      ]);
      if (iRes.ok && iRes.json.data) setInvites(iRes.json.data);
      if (cRes.ok && cRes.json.data) setCampaigns(cRes.json.data.map((c) => ({ id: c.id, name: c.name })));
    }
  }, [token, canManage]);

  useEffect(() => {
    void load();
  }, [load]);

  async function sendInvite(e: React.FormEvent) {
    e.preventDefault();
    if (!token || !inviteEmail.trim()) return;
    setBusy(true);
    const res = await apiRequest<{ devInviteToken?: string }>('/api/v1/workspace/members/invite', {
      method: 'POST',
      token,
      body: { email: inviteEmail.trim(), role: inviteRole, ...(inviteRole === 'CLIENT' ? { campaignIds: inviteCampaigns } : {}) },
    });
    setBusy(false);
    if (res.ok) {
      setInviteEmail('');
      setInviteCampaigns([]);
      if (res.json.data?.devInviteToken) setLastDevToken(res.json.data.devInviteToken);
      await load();
      notify('Invitation sent.', 'success');
    } else {
      notify(typeof res.json.error === 'string' ? res.json.error : 'Could not send the invite. Try again.', 'error');
    }
  }

  async function acceptInvite(e: React.FormEvent) {
    e.preventDefault();
    if (!token || !acceptToken.trim()) return;
    setBusy(true);
    const res = await apiRequest<{ workspaceId: string; role: string }>('/api/v1/workspace/invites/accept', {
      method: 'POST',
      token,
      body: { token: acceptToken.trim() },
    });
    setBusy(false);
    if (res.ok && res.json.data) {
      setAcceptToken('');
      // Open the workspace just joined; the person's own workspace stays one switch away.
      setActiveWorkspaceId(res.json.data.workspaceId);
      window.location.assign(homeFor(res.json.data.role));
    } else {
      notify(typeof res.json.error === 'string' ? res.json.error : 'Could not accept invite.', 'error');
    }
  }

  async function updateRole(memberId: string, role: string) {
    if (!token || memberBusy) return;
    setMemberBusy(memberId);
    const res = await apiRequest(`/api/v1/workspace/members/${memberId}/role`, {
      method: 'PATCH',
      token,
      body: { role },
    });
    if (res.ok) {
      await load();
      notify('Member role updated.', 'success');
    } else {
      notify(typeof res.json.error === 'string' ? res.json.error : 'Could not change the role. Try again.', 'error');
    }
    setMemberBusy(null);
  }

  async function saveClientCampaigns(memberId: string, campaignIds: string[]) {
    if (!token || memberBusy) return;
    setMemberBusy(memberId);
    const res = await apiRequest(`/api/v1/workspace/members/${memberId}/campaigns`, {
      method: 'PUT',
      token,
      body: { campaignIds },
    });
    if (res.ok) {
      await load();
      notify('Campaigns updated.', 'success');
    } else {
      notify(typeof res.json.error === 'string' ? res.json.error : 'Could not save the campaigns. Try again.', 'error');
    }
    setMemberBusy(null);
  }

  async function removeMember(memberId: string) {
    if (!token || memberBusy) return;
    setMemberBusy(memberId);
    const res = await apiRequest(`/api/v1/workspace/members/${memberId}`, {
      method: 'DELETE',
      token,
    });
    if (res.ok) {
      await load();
      notify('Member removed from workspace.', 'info');
    } else {
      notify(typeof res.json.error === 'string' ? res.json.error : 'Could not remove this member. Try again.', 'error');
    }
    setMemberBusy(null);
  }

  return (
    <AppShell
      title="Team"
      subtitle="Who is in this workspace and what each person can do."
      breadcrumb="SETTINGS / TEAM"
      actions={canManage && (
        <Button size="sm" onClick={() => document.getElementById('invite-email')?.focus()}>
          <UserPlus className="mr-1.5 h-3.5 w-3.5" aria-hidden /> Invite a teammate
        </Button>
      )}
    >
      <SettingsTabs />
      <div className="grid gap-6 lg:grid-cols-12">
        <div className="lg:col-span-7 space-y-6">
          {loadState === 'error' && (
            <div role="alert" className="flex items-center gap-3 text-sm">
              <span>Could not load your team.</span>
              <Button size="sm" variant="outline" onClick={() => void load()}>Retry</Button>
            </div>
          )}
          {loadState === 'loading' && members.length === 0 && (
            <p role="status" className="text-sm text-muted-foreground">Loading your team…</p>
          )}
          <div className="overflow-hidden rounded-xl border border-border bg-card/60">
            <h2 className="border-b border-border px-5 py-3 text-[11px] font-mono text-muted-foreground">
              Members ({members.length})
            </h2>
            <div className="divide-y divide-border">
              {members.map((m) => (
                <div key={m.id} className="flex flex-wrap items-center justify-between gap-3 px-5 py-3.5 text-xs">
                  <div>
                    <div className="font-medium">{m.user.name}</div>
                    <div className="text-muted-foreground">{m.user.email}</div>
                  </div>
                  <div className="flex items-center gap-2">
                    {workspaceRole === 'OWNER' && m.role !== 'OWNER' ? (
                      <Select
                        className="h-8 rounded border border-input bg-background px-2 text-[11px]"
                        aria-label={`Role for ${m.user.name}`}
                        value={m.role}
                        disabled={memberBusy !== null}
                        onChange={(e) => updateRole(m.id, e.target.value)}
                      >
                        <option value="ADMIN">Admin</option>
                        <option value="MEMBER">Member</option>
                        <option value="OPERATOR">Reviewer</option>
                        <option value="EDITOR">Editor</option>
                        <option value="VIEWER">Viewer</option>
                        <option value="CLIENT">Client</option>
                      </Select>
                    ) : (
                      <Badge variant="outline">{humanize(m.role)}</Badge>
                    )}
                    {canManage && m.role !== 'OWNER' && (
                      <Button
                        size="icon"
                        variant="ghost"
                        className="h-8 w-8"
                        aria-label={`Remove ${m.user.name}`}
                        disabled={memberBusy !== null}
                        onClick={() => removeMember(m.id)}
                      >
                        <Trash2 className="h-3.5 w-3.5 text-destructive" />
                      </Button>
                    )}
                  </div>
                  {canManage && m.role === 'CLIENT' && (
                    <ClientCampaigns
                      name={m.user.name}
                      campaigns={campaigns}
                      selected={m.campaignIds ?? []}
                      disabled={memberBusy !== null}
                      onSave={(ids) => void saveClientCampaigns(m.id, ids)}
                    />
                  )}
                </div>
              ))}
            </div>
          </div>

          {canManage && invites.length > 0 && (
            <div className="overflow-hidden rounded-xl border border-border bg-card/60">
              <h2 className="border-b border-border px-5 py-3 text-[11px] font-mono text-muted-foreground">
                Waiting to join ({invites.length})
              </h2>
              <div className="divide-y divide-border">
                {invites.map((inv) => (
                  <div key={inv.id} className="flex items-center justify-between px-5 py-3 text-xs">
                    <span>{inv.email}</span>
                    <Badge variant="secondary">{humanize(inv.role)}</Badge>
                  </div>
                ))}
              </div>
            </div>
          )}
        </div>

        <div className="lg:col-span-5 space-y-6">
          {canManage && (
            <form onSubmit={sendInvite} className="space-y-3.5 rounded-xl border border-border bg-card/60 p-5">
              <h2 className="font-display text-sm font-semibold flex items-center gap-2">
                <UserPlus className="h-4 w-4 text-primary" /> Invite a teammate
              </h2>
              <div className="space-y-1">
                <Label htmlFor="invite-email">Teammate email</Label>
                <Input
                  id="invite-email"
                  type="email"
                  required
                  placeholder="editor@agency.com"
                  value={inviteEmail}
                  onChange={(e) => setInviteEmail(e.target.value)}
                />
              </div>
              <div className="space-y-1">
                <Label htmlFor="invite-role">Role</Label>
                <Select
                  id="invite-role"
                  className="h-10 w-full rounded-md border border-input bg-background px-3 text-xs"
                  value={inviteRole}
                  onChange={(e) => setInviteRole(e.target.value as InviteRole)}
                >
                  <option value="ADMIN">Admin</option>
                  <option value="MEMBER">Member</option>
                  <option value="OPERATOR">Reviewer</option>
                  <option value="EDITOR">Editor</option>
                  <option value="VIEWER">Viewer</option>
                  <option value="CLIENT">Client</option>
                </Select>
              </div>
              {inviteRole === 'CLIENT' && (
                <CampaignChecklist
                  legend="Campaigns this client can review"
                  campaigns={campaigns}
                  selected={inviteCampaigns}
                  onChange={setInviteCampaigns}
                />
              )}
              <Button type="submit" size="sm" className="w-full" disabled={busy}>
                {busy ? 'Sending invite…' : 'Send invitation'}
              </Button>
              {lastDevToken && (
                <div className="rounded border border-primary/40 bg-primary/5 p-2.5 text-[11px] font-mono break-all">
                  Test mode: invite link code: {lastDevToken}
                </div>
              )}
            </form>
          )}

          <details className="group rounded-xl border border-border bg-card/60" open={!canManage}>
            <summary className="flex cursor-pointer list-none items-center justify-between rounded-xl px-5 py-3 text-[11px] font-mono text-muted-foreground transition-colors duration-150 ease-out motion-reduce:transition-none hover:text-foreground focus-visible:outline-hidden focus-visible:ring-2 focus-visible:ring-ring">
              What each role can do
              <ChevronDown aria-hidden className="h-3.5 w-3.5 transition-transform duration-150 ease-out motion-reduce:transition-none group-open:rotate-180" />
            </summary>
            <div className="space-y-1.5 border-t border-border px-5 py-3.5 text-xs text-muted-foreground">
              <div><strong className="text-foreground">Owner</strong>: everything, including billing, roles and API keys for other apps.</div>
              <div><strong className="text-foreground">Admin</strong>: change plans, invite teammates, manage API keys and manage creators.</div>
              <div><strong className="text-foreground">Member</strong>: add creators, connect accounts, create clips, approve and post.</div>
              <div><strong className="text-foreground">Reviewer</strong>: approve, reject and ask for changes to clips.</div>
              <div><strong className="text-foreground">Editor</strong>: fix clips in the editor and send them back for review.</div>
              <div><strong className="text-foreground">Viewer</strong>: see the dashboard, clips, results and activity history, but not change anything.</div>
              <div><strong className="text-foreground">Client</strong>: someone you make clips for. They see only the clips of the campaigns you pick, and approve them or send them back. Nothing else in the workspace.</div>
            </div>
          </details>

          <form onSubmit={acceptInvite} className="space-y-2 rounded-xl border border-border bg-card/60 p-5">
            <h2 className="text-[11px] font-mono text-muted-foreground">Got an invite code?</h2>
            <div className="flex gap-2">
              <Input
                placeholder="Paste your invite code"
                aria-label="Invite code"
                value={acceptToken}
                onChange={(e) => setAcceptToken(e.target.value)}
              />
              <Button type="submit" variant="outline" size="sm" className="h-10 shrink-0" disabled={busy}>
                Accept
              </Button>
            </div>
          </form>
        </div>
      </div>
    </AppShell>
  );
}

function CampaignChecklist({ legend, campaigns, selected, onChange, disabled = false }: {
  legend: string;
  campaigns: CampaignOption[];
  selected: string[];
  onChange: (ids: string[]) => void;
  disabled?: boolean;
}) {
  return (
    <fieldset className="space-y-1.5" disabled={disabled}>
      <legend className="mb-1 text-xs font-medium">{legend}</legend>
      {campaigns.length === 0 ? (
        <p className="text-xs text-muted-foreground">No campaigns yet. Create one in Campaigns, then share it here.</p>
      ) : (
        <div className="max-h-40 space-y-1 overflow-y-auto">
          {campaigns.map((c) => (
            <label key={c.id} className="flex items-center gap-2 text-xs">
              <input
                type="checkbox"
                className="h-3.5 w-3.5 accent-primary"
                checked={selected.includes(c.id)}
                onChange={(e) => onChange(e.target.checked ? [...selected, c.id] : selected.filter((id) => id !== c.id))}
              />
              <span className="truncate">{c.name}</span>
            </label>
          ))}
        </div>
      )}
    </fieldset>
  );
}

/** A client's campaigns, shown under their row; saving replaces the list. */
function ClientCampaigns({ name, campaigns, selected, disabled, onSave }: {
  name: string;
  campaigns: CampaignOption[];
  selected: string[];
  disabled: boolean;
  onSave: (ids: string[]) => void;
}) {
  const [draft, setDraft] = useState(selected);
  const selectedKey = selected.join(',');
  useEffect(() => setDraft(selectedKey ? selectedKey.split(',') : []), [selectedKey]);
  const changed = draft.length !== selected.length || draft.some((id) => !selected.includes(id));
  const names = campaigns.filter((c) => selected.includes(c.id)).map((c) => c.name);
  return (
    <details className="w-full rounded-md border border-border bg-background/40">
      <summary className="cursor-pointer list-none rounded-md px-3 py-2 text-[11px] text-muted-foreground hover:text-foreground focus-visible:outline-hidden focus-visible:ring-2 focus-visible:ring-ring">
        Sees: {names.length ? names.join(', ') : 'no campaigns yet'}
      </summary>
      <div className="space-y-2 border-t border-border px-3 py-2.5">
        <CampaignChecklist legend={`Campaigns ${name} can review`} campaigns={campaigns} selected={draft} onChange={setDraft} disabled={disabled} />
        <Button size="sm" variant="outline" disabled={disabled || !changed} onClick={() => onSave(draft)}>Save campaigns</Button>
      </div>
    </details>
  );
}
