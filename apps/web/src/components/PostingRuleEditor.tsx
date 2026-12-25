'use client';

import React, { useState } from 'react';
import { X } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Switch } from '@/components/ui/switch';
import { useAuth } from '@/components/providers/AuthProvider';
import { apiRequest, type RouteRule } from '@/lib/saas-types';
import { Select } from '@/components/ui/select';
import { parseHashtags } from '@/lib/hashtags';
import { Checkbox } from '@/components/ui/checkbox';

interface Option { id: string; label: string }

interface Props {
  /** The posting rules to show, already narrowed to one account or one creator. */
  rules: RouteRule[];
  /** Name shown on each rule's chip (the creator on an account, the account on a creator). */
  ruleLabel: (rule: RouteRule) => string;
  /** What can still be added: creators or accounts without a rule here yet. */
  options: Option[];
  /** Select placeholder, e.g. "Add creator". */
  addLabel: string;
  /** Builds the creator and account ids for a new rule from the chosen option. */
  pair: (optionId: string) => { creatorId: string; socialAccountId: string };
  /** Shown when there are no rules and nothing to add. */
  empty?: React.ReactNode;
  onChanged: () => void | Promise<void>;
}

const hashtagText = (rule: RouteRule) => parseHashtags((rule.hashtags ?? []).join(' ')).join(' ');
/** The default caption layout, and the same with a quoted line the clip says between the title and the hashtags. */
const PLAIN_TEMPLATE = '{hook} {tags}';
const QUOTE_TEMPLATE = '{hook}\n\n{quote}\n\n{tags}';
const quotes = (rule: RouteRule) => /\{\s*quote\s*\}/i.test(rule.captionTemplate ?? '');

/** Chips for "which creators post to which account", with add, on/off, remove and the minimum score. */
export function PostingRuleEditor({ rules, ruleLabel, options, addLabel, pair, empty, onChanged }: Props) {
  const { token, notify } = useAuth();
  const [busy, setBusy] = useState(false);
  // The rule whose remove button was pressed once; a second press removes it.
  const [confirmRemove, setConfirmRemove] = useState<string | null>(null);
  const [openSettings, setOpenSettings] = useState<string | null>(null);
  const [score, setScore] = useState(75);
  const [tags, setTags] = useState('');
  // Whether posts quote a line the clip says under the title ({quote} in the rule's caption template).
  const [quote, setQuote] = useState(false);

  const error = (res: { json: { error?: unknown } }, fallback: string) =>
    notify(typeof res.json.error === 'string' ? res.json.error : fallback, 'error');

  async function add(optionId: string) {
    if (!token || !optionId || busy) return;
    setBusy(true);
    const res = await apiRequest('/api/v1/routes', {
      method: 'POST',
      token,
      body: { ...pair(optionId), minComplianceScore: 75, hashtags: [] },
    });
    if (res.ok) {
      await onChanged();
      // A new rule also takes the creator's clips of the last 14 days; approved ones post now.
      const sent = (res.json.data as { backfilledPosts?: number } | undefined)?.backfilledPosts ?? 0;
      notify(sent ? `Rule saved. ${sent} recent ${sent === 1 ? 'clip' : 'clips'} added.` : 'Posting rule saved.', 'success');
    } else {
      error(res, 'Could not save the rule. It may already exist.');
    }
    setBusy(false);
  }

  // The switch just turned, shown at once; the list that comes back says what the server really holds.
  const [turned, setTurned] = useState<{ id: string; enabled: boolean } | null>(null);

  async function patch(rule: RouteRule, body: { enabled?: boolean; minComplianceScore?: number; hashtags?: string[]; captionTemplate?: string }, done: string) {
    if (!token || busy) return;
    setBusy(true);
    if (body.enabled !== undefined) setTurned({ id: rule.id, enabled: body.enabled });
    const res = await apiRequest(`/api/v1/routes/${rule.id}`, { method: 'PATCH', token, body });
    if (res.ok) {
      const sent = (res.json.data as { backfilledPosts?: number } | undefined)?.backfilledPosts ?? 0;
      notify(sent ? `${done} ${sent} recent ${sent === 1 ? 'clip' : 'clips'} added.` : done, 'info');
    } else {
      error(res, 'Could not update the rule. Try again.');
    }
    await onChanged();
    setTurned(null);
    setBusy(false);
  }

  async function remove(rule: RouteRule) {
    if (!token || busy) return;
    if (confirmRemove !== rule.id) { setConfirmRemove(rule.id); return; }
    setConfirmRemove(null);
    setBusy(true);
    const res = await apiRequest(`/api/v1/routes/${rule.id}`, { method: 'DELETE', token });
    if (res.ok) notify('Posting rule removed.', 'info');
    else error(res, 'Could not remove the rule. Try again.');
    await onChanged();
    setBusy(false);
  }

  const tagsChanged = (rule: RouteRule) => parseHashtags(tags).join(' ') !== hashtagText(rule);

  function toggleSettings(rule: RouteRule) {
    setScore(rule.minComplianceScore);
    setTags(hashtagText(rule));
    setQuote(quotes(rule));
    setOpenSettings(openSettings === rule.id ? null : rule.id);
  }

  if (!rules.length && !options.length) return <>{empty ?? null}</>;

  return (
    <div className="flex flex-wrap items-start gap-2">
      {rules.map((r) => (
        <div key={r.id} className={`rounded-md border border-border bg-background px-2 py-1 text-xs ${r.enabled ? '' : 'text-muted-foreground'}`}>
          <div className="flex items-center gap-2">
            <Switch checked={turned?.id === r.id ? turned.enabled : r.enabled} disabled={busy}
              aria-label={`Post clips for ${ruleLabel(r)}`}
              onCheckedChange={(v) => void patch(r, { enabled: v }, v ? 'Posting rule turned on.' : 'Posting rule turned off.')} />
            <span className="font-medium">{ruleLabel(r)}</span>
            <button type="button" className="text-xs text-muted-foreground hover:text-primary hover:underline"
              aria-expanded={openSettings === r.id} onClick={() => toggleSettings(r)}>
              Rule settings
            </button>
            {confirmRemove === r.id ? (
              <Button size="sm" variant="destructive" className="h-6 px-2 text-xs" disabled={busy} onClick={() => void remove(r)}>
                Confirm remove
              </Button>
            ) : (
              <button type="button" disabled={busy} aria-label={`Remove ${ruleLabel(r)}`}
                className="rounded p-0.5 text-muted-foreground hover:text-destructive disabled:opacity-50" onClick={() => void remove(r)}>
                <X className="h-3.5 w-3.5" />
              </button>
            )}
          </div>
          {openSettings === r.id && (
            <form className="mt-2 space-y-2 border-t border-border pt-2"
              onSubmit={(e) => {
                e.preventDefault();
                // Hashtags go along only when changed, so a rule with older, looser ones can still save its score.
                void patch(r, { minComplianceScore: score, ...(tagsChanged(r) ? { hashtags: parseHashtags(tags) } : {}),
                  ...(quote !== quotes(r) ? { captionTemplate: quote ? QUOTE_TEMPLATE : PLAIN_TEMPLATE } : {}) }, 'Rule settings saved.');
              }}>
              <label className="flex items-center gap-2">
                <span className="text-muted-foreground">Minimum brand-check score</span>
                <Input type="number" min={0} max={100} value={score} className="h-7 w-16 px-2 text-xs"
                  onChange={(e) => setScore(Math.max(0, Math.min(100, Number(e.target.value))))} />
              </label>
              <label className="block space-y-1">
                <span className="text-muted-foreground">Hashtags for this account</span>
                <Input value={tags} maxLength={700} placeholder="#shorts #gaming" className="h-7 w-full px-2 text-xs"
                  onChange={(e) => setTags(e.target.value)} />
              </label>
              <label className="flex cursor-pointer items-start gap-2">
                <Checkbox className="mt-0.5" checked={quote} onChange={(e) => setQuote(e.target.checked)}
                  disabled={!quotes(r) && r.captionTemplate !== PLAIN_TEMPLATE} />
                <span>
                  <span className="text-foreground">Quote a line from the clip under the title</span>
                  <span className="block max-w-64 text-muted-foreground">
                    {!quotes(r) && r.captionTemplate !== PLAIN_TEMPLATE ? 'This rule uses its own caption layout.' : 'Word for word, as it is said in the clip.'}
                  </span>
                </span>
              </label>
              <p className="max-w-64 text-xs text-muted-foreground">Added to every new post here. Posts already waiting keep theirs.</p>
              <Button type="submit" size="sm" variant="outline" className="h-7 px-2 text-xs"
                disabled={busy || (score === r.minComplianceScore && !tagsChanged(r) && quote === quotes(r))}>Save</Button>
            </form>
          )}
        </div>
      ))}
      {options.length > 0 && (
        <Select
          aria-label={addLabel}
          className="h-7 rounded-md border border-input bg-background px-2 text-xs"
          value=""
          disabled={busy}
          onChange={(e) => void add(e.target.value)}
        >
          <option value="">{addLabel}</option>
          {options.map((o) => <option key={o.id} value={o.id}>{o.label}</option>)}
        </Select>
      )}
    </div>
  );
}
