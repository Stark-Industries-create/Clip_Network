'use client';

import React from 'react';
import { Input, Textarea } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import {
  ASPECT_RATIOS,
  ASPECT_RATIO_LABELS,
  CAMPAIGN_RULE_HELP,
  CAMPAIGN_RULE_LABELS,
  SEVERITY_LABELS,
  emptyRuleDraft,
  ruleUsesHashtags,
  ruleUsesMatch,
  ruleUsesTerms,
  type CampaignRuleType,
  type RuleDraft,
  type RuleSeverity,
} from '@/lib/campaigns';

const selectClass = 'h-9 w-full rounded-lg border border-input bg-background px-3 text-sm disabled:opacity-50';

/** The settings for one rule. When `types` is given the rule type can be picked; otherwise it is fixed. */
export function RuleForm({ draft, onChange, types, disabled, idPrefix }: {
  draft: RuleDraft;
  onChange: (next: RuleDraft) => void;
  types?: readonly CampaignRuleType[];
  disabled?: boolean;
  idPrefix: string;
}) {
  const set = <K extends keyof RuleDraft>(key: K, value: RuleDraft[K]) => onChange({ ...draft, [key]: value });
  const id = (name: string) => `${idPrefix}-${name}`;
  const { type } = draft;

  return (
    <fieldset disabled={disabled} className="space-y-3">
      {types ? (
        <div className="space-y-1">
          <Label htmlFor={id('type')}>Rule</Label>
          <select id={id('type')} className={selectClass} value={type}
            onChange={(e) => onChange(emptyRuleDraft(e.target.value as CampaignRuleType))}>
            {types.map((t) => <option key={t} value={t}>{CAMPAIGN_RULE_LABELS[t]}</option>)}
          </select>
          <p className="text-[11px] text-muted-foreground">{CAMPAIGN_RULE_HELP[type]}</p>
        </div>
      ) : (
        <p className="text-[11px] text-muted-foreground">{CAMPAIGN_RULE_HELP[type]}</p>
      )}

      {ruleUsesTerms(type) && (
        <div className="space-y-1">
          <Label htmlFor={id('terms')}>Words or phrases (separate with commas)</Label>
          <Textarea id={id('terms')} rows={2} value={draft.terms} onChange={(e) => set('terms', e.target.value)}
            placeholder={type === 'BRAND_MENTION' ? 'Acme, Acme Energy' : 'speedrun, world record'} />
        </div>
      )}
      {ruleUsesMatch(type) && (
        <div className="space-y-1">
          <Label htmlFor={id('match')}>The clip must mention</Label>
          <select id={id('match')} className={selectClass} value={draft.match} onChange={(e) => set('match', e.target.value as 'ANY' | 'ALL')}>
            <option value="ANY">Any one of them</option>
            <option value="ALL">All of them</option>
          </select>
        </div>
      )}
      {ruleUsesHashtags(type) && (
        <div className="space-y-1">
          <Label htmlFor={id('hashtags')}>Hashtags</Label>
          <Input id={id('hashtags')} value={draft.hashtags} onChange={(e) => set('hashtags', e.target.value)} placeholder="#ad #sponsored" />
        </div>
      )}
      {type === 'LOGO_FORBIDDEN' && (
        <div className="space-y-1">
          <Label htmlFor={id('scope')}>Which logos</Label>
          <select id={id('scope')} className={selectClass} value={draft.scope} onChange={(e) => set('scope', e.target.value as 'ADDED' | 'IN_FOOTAGE')}>
            <option value="ADDED">Logos or watermarks we add to the clip</option>
            <option value="IN_FOOTAGE">Logos visible in the stream footage (checked by a person)</option>
          </select>
        </div>
      )}
      {type === 'LOGO_REQUIRED' && (
        <div className="space-y-1">
          <Label htmlFor={id('logo')}>Logo name</Label>
          <Input id={id('logo')} value={draft.logo} maxLength={120} onChange={(e) => set('logo', e.target.value)} placeholder="Acme logo, top right" />
        </div>
      )}
      {type === 'CAPTION_GUIDELINE' && (
        <div className="space-y-1">
          <Label htmlFor={id('guideline')}>Guideline</Label>
          <Textarea id={id('guideline')} rows={3} maxLength={1000} value={draft.guideline} onChange={(e) => set('guideline', e.target.value)}
            placeholder="Mention the giveaway link in the first line." />
        </div>
      )}
      {type === 'DURATION_RANGE' && (
        <div className="grid gap-3 sm:grid-cols-2">
          <div className="space-y-1">
            <Label htmlFor={id('min')}>Shortest (seconds)</Label>
            <Input id={id('min')} type="number" min={1} max={600} value={draft.minSec} onChange={(e) => set('minSec', e.target.value)} />
          </div>
          <div className="space-y-1">
            <Label htmlFor={id('max')}>Longest (seconds)</Label>
            <Input id={id('max')} type="number" min={1} max={600} value={draft.maxSec} onChange={(e) => set('maxSec', e.target.value)} />
          </div>
        </div>
      )}
      {type === 'ASPECT_RATIO' && (
        <div className="space-y-1">
          <Label htmlFor={id('ratio')}>Video shape</Label>
          <select id={id('ratio')} className={selectClass} value={draft.ratio} onChange={(e) => set('ratio', e.target.value)}>
            {ASPECT_RATIOS.map((r) => <option key={r} value={r}>{ASPECT_RATIO_LABELS[r]}</option>)}
          </select>
        </div>
      )}

      <div className="space-y-1">
        <p className="text-xs font-medium text-muted-foreground">If a clip breaks this rule</p>
        <div className="flex flex-wrap gap-2">
          {(Object.keys(SEVERITY_LABELS) as RuleSeverity[]).map((severity) => (
            <label key={severity} className={`flex cursor-pointer items-center gap-2 rounded-full border px-3 py-1 text-xs ${draft.severity === severity ? 'border-primary bg-primary/5' : 'border-border'}`}>
              <input type="radio" name={id('severity')} checked={draft.severity === severity} onChange={() => set('severity', severity)} />
              {SEVERITY_LABELS[severity]}
            </label>
          ))}
        </div>
      </div>
    </fieldset>
  );
}
