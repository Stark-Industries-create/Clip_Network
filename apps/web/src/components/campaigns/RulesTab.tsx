'use client';

import React, { useState } from 'react';
import Link from 'next/link';
import { Lock, Pencil, Plus, Trash2 } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Badge } from '@/components/ui/badge';
import { Input, Textarea } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Switch } from '@/components/ui/switch';
import { useAuth } from '@/components/providers/AuthProvider';
import { apiRequest } from '@/lib/saas-types';
import {
  CAMPAIGN_RULE_TYPES,
  CREATOR_FORM_TYPES,
  SEVERITY_LABELS,
  describeRuleConfig,
  emptyRuleDraft,
  errorText,
  ruleConfigFrom,
  ruleDraftFrom,
  type CampaignDetail,
  type CampaignEvaluation,
  type CampaignRule,
  type RuleDraft,
} from '@/lib/campaigns';
import { RuleForm } from './RuleForm';
import { CheckRow, ComplianceBadge } from './ComplianceBits';
import { Panel } from '@/components/ui/section';

export function RulesTab({ campaign, canManage, onChanged }: {
  campaign: CampaignDetail;
  canManage: boolean;
  onChanged: () => Promise<void>;
}) {
  const { token, notify } = useAuth();
  const [busy, setBusy] = useState(false);
  const [editingId, setEditingId] = useState<string | null>(null);
  const [editDraft, setEditDraft] = useState<RuleDraft | null>(null);
  const [editError, setEditError] = useState('');
  const [confirmDeleteId, setConfirmDeleteId] = useState<string | null>(null);
  const addableTypes = campaign.isCreatorDefault
    ? CAMPAIGN_RULE_TYPES.filter((t) => !CREATOR_FORM_TYPES.has(t))
    : CAMPAIGN_RULE_TYPES;
  const [newDraft, setNewDraft] = useState<RuleDraft>(() => emptyRuleDraft(addableTypes[0] ?? 'REQUIRED_KEYWORD'));
  const [addError, setAddError] = useState('');
  const [adding, setAdding] = useState(false);
  const creatorLink = `/creators/${campaign.defaultForCreatorId ?? ''}`;

  async function run(action: () => Promise<{ ok: boolean; json: { error?: unknown } }>, success: string, fallback: string, onError?: (message: string) => void) {
    if (!token || busy) return false;
    setBusy(true);
    const res = await action();
    if (res.ok) {
      await onChanged();
      notify(success, 'success');
    } else {
      const message = errorText(res.json.error, fallback);
      if (onError) onError(message);
      else notify(message, 'error');
    }
    setBusy(false);
    return res.ok;
  }

  // The switch just turned, shown at once; the campaign that comes back says what the server really holds.
  const [turned, setTurned] = useState<{ id: string; enabled: boolean } | null>(null);
  const toggle = async (rule: CampaignRule, enabled: boolean) => {
    setTurned({ id: rule.id, enabled });
    await run(
      () => apiRequest(`/api/v1/campaigns/${campaign.id}/rules/${rule.id}`, { method: 'PATCH', token, body: { enabled } }),
      enabled ? 'Rule turned on. Clips are checked again.' : 'Rule turned off. Clips are checked again.',
      'Could not change this rule. Try again.',
    );
    setTurned(null);
  };

  const remove = async (rule: CampaignRule) => {
    await run(
      () => apiRequest(`/api/v1/campaigns/${campaign.id}/rules/${rule.id}`, { method: 'DELETE', token }),
      'Rule deleted. Clips are checked again.',
      'Could not delete this rule. Try again.',
    );
    setConfirmDeleteId(null);
  };

  async function saveEdit(rule: CampaignRule) {
    if (!editDraft) return;
    const built = ruleConfigFrom(editDraft);
    if (!built.ok) {
      setEditError(built.error);
      return;
    }
    setEditError('');
    const ok = await run(
      () => apiRequest(`/api/v1/campaigns/${campaign.id}/rules/${rule.id}`, {
        method: 'PATCH', token, body: { config: built.config, severity: editDraft.severity },
      }),
      'Rule saved. Clips are checked again.',
      'Could not save this rule. Try again.',
      setEditError,
    );
    if (ok) {
      setEditingId(null);
      setEditDraft(null);
    }
  }

  async function addRule(e: React.FormEvent) {
    e.preventDefault();
    const built = ruleConfigFrom(newDraft);
    if (!built.ok) {
      setAddError(built.error);
      return;
    }
    setAddError('');
    const ok = await run(
      () => apiRequest(`/api/v1/campaigns/${campaign.id}/rules`, {
        method: 'POST', token, body: { type: newDraft.type, config: built.config, severity: newDraft.severity, enabled: true },
      }),
      'Rule added. Clips are checked again.',
      'Could not add this rule. Try again.',
      setAddError,
    );
    if (ok) {
      setNewDraft(emptyRuleDraft(newDraft.type));
      setAdding(false);
    }
  }

  return (
    <div className="grid gap-6 lg:grid-cols-12">
      <div className="lg:col-span-7 space-y-4">
        <Panel
          title="Rules"
          count={campaign.rules.length}
          bodyClassName="p-0"
          action={canManage && !adding && (
            <Button size="sm" variant="outline" disabled={busy} onClick={() => setAdding(true)}>
              <Plus className="mr-1 h-3.5 w-3.5" /> Add rule
            </Button>
          )}
        >
          {campaign.rules.length === 0 ? (
            <p className="p-8 text-center text-xs text-muted-foreground">
              No rules yet. Add the rules every clip in this campaign must follow.
            </p>
          ) : (
            <ul className="divide-y divide-border">
              {campaign.rules.map((rule) => (
                <li key={rule.id} className="space-y-3 px-5 py-3.5 text-sm">
                  <div className="flex flex-wrap items-start justify-between gap-3">
                    <div className="min-w-0 space-y-1">
                      <div className="flex flex-wrap items-center gap-2">
                        <span className={`font-medium ${rule.enabled ? '' : 'text-muted-foreground line-through'}`}>{rule.label}</span>
                        <Badge variant={rule.severity === 'BLOCK' ? 'destructive' : 'warning'}>{SEVERITY_LABELS[rule.severity]}</Badge>
                        {!rule.enabled && <Badge variant="outline">Off</Badge>}
                      </div>
                      <p className="break-words text-xs text-muted-foreground">{describeRuleConfig(rule)}</p>
                    </div>
                    {rule.managedByCreator ? (
                      <Link href={creatorLink} className="flex items-center gap-1 text-xs text-primary underline">
                        <Lock className="h-3 w-3" /> Edit on the creator page
                      </Link>
                    ) : canManage && (
                      <div className="flex items-center gap-2">
                        <Switch checked={turned?.id === rule.id ? turned.enabled : rule.enabled} disabled={busy} aria-label={`${rule.label} on or off`}
                          onCheckedChange={(v) => void toggle(rule, v)} />
                        <Button size="icon" variant="ghost" className="h-8 w-8" disabled={busy} aria-label={`Edit ${rule.label}`}
                          onClick={() => { setEditingId(rule.id); setEditDraft(ruleDraftFrom(rule)); setEditError(''); }}>
                          <Pencil className="h-3.5 w-3.5" />
                        </Button>
                        <Button size="icon" variant="ghost" className="h-8 w-8" disabled={busy} aria-label={`Delete ${rule.label}`}
                          onClick={() => setConfirmDeleteId(rule.id)}>
                          <Trash2 className="h-3.5 w-3.5 text-destructive" />
                        </Button>
                      </div>
                    )}
                  </div>
                  {confirmDeleteId === rule.id && (
                    <div className="flex flex-wrap items-center gap-2 text-xs">
                      <span>Delete this rule?</span>
                      <Button size="sm" variant="destructive" disabled={busy} onClick={() => void remove(rule)}>Delete</Button>
                      <Button size="sm" variant="ghost" disabled={busy} onClick={() => setConfirmDeleteId(null)}>Keep it</Button>
                    </div>
                  )}
                  {editingId === rule.id && editDraft && (
                    <div className="space-y-3 rounded-lg bg-background p-4">
                      <RuleForm draft={editDraft} onChange={setEditDraft} disabled={busy} idPrefix={`edit-${rule.id}`} />
                      {editError && <p role="alert" className="text-xs text-destructive">{editError}</p>}
                      <div className="flex gap-2">
                        <Button size="sm" disabled={busy} onClick={() => void saveEdit(rule)}>{busy ? 'Saving…' : 'Save rule'}</Button>
                        <Button size="sm" variant="ghost" disabled={busy} onClick={() => { setEditingId(null); setEditDraft(null); }}>Cancel</Button>
                      </div>
                    </div>
                  )}
                </li>
              ))}
            </ul>
          )}
        </Panel>

        {canManage && adding && (
          <Panel title="Add a rule">
            <form onSubmit={addRule} className="space-y-3">
              <RuleForm draft={newDraft} onChange={setNewDraft} types={addableTypes} disabled={busy} idPrefix="new-rule" />
              {campaign.isCreatorDefault && (
                <p className="text-xs text-muted-foreground">
                  Topics, banned words, logos and clickbait for this creator are set on the{' '}
                  <Link className="text-primary underline" href={creatorLink}>creator page</Link>.
                </p>
              )}
              {addError && <p role="alert" className="text-xs text-destructive">{addError}</p>}
              <div className="flex gap-2">
                <Button type="submit" size="sm" disabled={busy}>{busy ? 'Adding…' : 'Add rule'}</Button>
                <Button type="button" size="sm" variant="ghost" disabled={busy} onClick={() => { setAdding(false); setAddError(''); }}>Cancel</Button>
              </div>
            </form>
          </Panel>
        )}
      </div>

      <div className="lg:col-span-5">
        <TestRulesPanel rules={campaign.rules} />
      </div>
    </div>
  );
}

function TestRulesPanel({ rules }: { rules: CampaignRule[] }) {
  const { token } = useAuth();
  const [title, setTitle] = useState('');
  const [transcript, setTranscript] = useState('');
  const [hashtags, setHashtags] = useState('');
  const [duration, setDuration] = useState('30');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [result, setResult] = useState<CampaignEvaluation | null>(null);
  const activeRules = rules.filter((r) => r.enabled);

  async function test(e: React.FormEvent) {
    e.preventDefault();
    if (!token || busy || activeRules.length === 0) return;
    setBusy(true);
    setError('');
    const durationSec = Number(duration);
    const res = await apiRequest<CampaignEvaluation>('/api/v1/campaigns/preview', {
      method: 'POST',
      token,
      body: {
        title,
        transcript,
        hashtags: hashtags.split(/[\s,]+/).map((t) => t.replace(/^#+/, '').trim()).filter(Boolean),
        durationSec: Number.isFinite(durationSec) && durationSec >= 0 ? durationSec : 30,
        rules: activeRules.map((r) => ({ type: r.type, config: r.config, severity: r.severity, enabled: true })),
      },
    });
    if (res.ok && res.json.data) setResult(res.json.data);
    else setError(errorText(res.json.error, 'Could not test the rules. Try again.'));
    setBusy(false);
  }

  return (
    <Panel title="Test these rules" description="Type a sample clip to see what the brand check would say. Nothing is saved.">
      <form onSubmit={test} className="space-y-3">
        <div className="space-y-1">
          <Label htmlFor="test-title">Clip title</Label>
          <Input id="test-title" maxLength={300} value={title} onChange={(e) => setTitle(e.target.value)} placeholder="Clutch final round comeback" />
        </div>
        <div className="space-y-1">
          <Label htmlFor="test-transcript">What is said in the clip</Label>
          <Textarea id="test-transcript" rows={4} maxLength={20000} value={transcript} onChange={(e) => setTranscript(e.target.value)} />
        </div>
        <div className="grid gap-3 sm:grid-cols-2">
          <div className="space-y-1">
            <Label htmlFor="test-hashtags">Hashtags on the post</Label>
            <Input id="test-hashtags" value={hashtags} onChange={(e) => setHashtags(e.target.value)} placeholder="#ad #speedrun" />
          </div>
          <div className="space-y-1">
            <Label htmlFor="test-duration">Length (seconds)</Label>
            <Input id="test-duration" type="number" min={0} max={3600} value={duration} onChange={(e) => setDuration(e.target.value)} />
          </div>
        </div>
        <Button type="submit" disabled={busy || activeRules.length === 0}>{busy ? 'Testing…' : 'Test rules'}</Button>
        {activeRules.length === 0 && <p className="text-xs text-muted-foreground">Add or turn on a rule to test it.</p>}
        {error && <p role="alert" className="text-xs text-destructive">{error}</p>}
        {result && (
          <div className="space-y-3 border-t border-border pt-3">
            <div className="flex items-center justify-between">
              <ComplianceBadge status={result.status} />
              <span className="tabular-nums text-xs text-muted-foreground">Score {result.score}/100</span>
            </div>
            <ul className="space-y-2">
              {result.checks.map((check) => <CheckRow key={check.ruleId} check={check} />)}
            </ul>
          </div>
        )}
      </form>
    </Panel>
  );
}
