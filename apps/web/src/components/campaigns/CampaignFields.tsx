'use client';

import React from 'react';
import { Input, Textarea } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { humanize } from '@/lib/humanize';
import {
  APPROVAL_POLICY_LABELS,
  CAMPAIGN_STATUSES,
  CAMPAIGN_STATUS_LABELS,
  TARGET_PLATFORMS,
  fromDateInput,
  toDateInput,
  type ApprovalPolicy,
  type CampaignBase,
} from '@/lib/campaigns';

export interface CampaignFormValues {
  name: string;
  brand: string;
  description: string;
  objective: string;
  status: string;
  startsAt: string; // yyyy-mm-dd
  endsAt: string; // yyyy-mm-dd
  targetPlatforms: string[];
  approvalPolicy: ApprovalPolicy;
  maxPostsPerDay: string;
  visualGuidelines: string;
  captionGuidelines: string;
}

export const EMPTY_CAMPAIGN_VALUES: CampaignFormValues = {
  name: '', brand: '', description: '', objective: '', status: 'DRAFT', startsAt: '', endsAt: '',
  targetPlatforms: [], approvalPolicy: 'MANUAL', maxPostsPerDay: '', visualGuidelines: '', captionGuidelines: '',
};

export function campaignValuesFrom(campaign: CampaignBase): CampaignFormValues {
  return {
    name: campaign.name, brand: campaign.brand, description: campaign.description, objective: campaign.objective,
    status: campaign.status, startsAt: toDateInput(campaign.startsAt), endsAt: toDateInput(campaign.endsAt),
    targetPlatforms: campaign.targetPlatforms, approvalPolicy: campaign.approvalPolicy,
    maxPostsPerDay: campaign.maxPostsPerDay ? String(campaign.maxPostsPerDay) : '',
    visualGuidelines: campaign.visualGuidelines, captionGuidelines: campaign.captionGuidelines,
  };
}

/** Checks the form and builds the request body, or returns a sentence saying what to fix. */
export function campaignBodyFrom(values: CampaignFormValues): { ok: true; body: Record<string, unknown> } | { ok: false; error: string } {
  const name = values.name.trim();
  if (name.length < 2) return { ok: false, error: 'Give the campaign a name (at least 2 characters).' };
  const startsAt = fromDateInput(values.startsAt);
  const endsAt = fromDateInput(values.endsAt, true);
  if (startsAt && endsAt && new Date(startsAt) > new Date(endsAt)) return { ok: false, error: 'The end date must be after the start date.' };
  let maxPostsPerDay: number | null = null;
  if (values.maxPostsPerDay.trim()) {
    maxPostsPerDay = Number(values.maxPostsPerDay);
    if (!Number.isInteger(maxPostsPerDay) || maxPostsPerDay < 1 || maxPostsPerDay > 500) {
      return { ok: false, error: 'Posts per day must be a whole number from 1 to 500, or left empty.' };
    }
  }
  return {
    ok: true,
    body: {
      name, brand: values.brand.trim(), description: values.description.trim(), objective: values.objective.trim(),
      status: values.status, startsAt, endsAt, targetPlatforms: values.targetPlatforms, approvalPolicy: values.approvalPolicy,
      maxPostsPerDay, visualGuidelines: values.visualGuidelines.trim(), captionGuidelines: values.captionGuidelines.trim(),
    },
  };
}

const selectClass = 'h-9 w-full rounded-lg border border-input bg-background px-3 text-sm disabled:opacity-50';

export function CampaignFields({ values, onChange, disabled }: {
  values: CampaignFormValues;
  onChange: (next: CampaignFormValues) => void;
  disabled?: boolean;
}) {
  const set = <K extends keyof CampaignFormValues>(key: K, value: CampaignFormValues[K]) => onChange({ ...values, [key]: value });
  const togglePlatform = (platform: string) =>
    set('targetPlatforms', values.targetPlatforms.includes(platform)
      ? values.targetPlatforms.filter((p) => p !== platform)
      : [...values.targetPlatforms, platform]);

  return (
    <fieldset disabled={disabled} className="space-y-4">
      <div className="grid gap-4 sm:grid-cols-2">
        <div className="space-y-1">
          <Label htmlFor="campaign-name">Campaign name</Label>
          <Input id="campaign-name" value={values.name} maxLength={120} onChange={(e) => set('name', e.target.value)} placeholder="Summer speedrun push" />
        </div>
        <div className="space-y-1">
          <Label htmlFor="campaign-brand">Brand</Label>
          <Input id="campaign-brand" value={values.brand} maxLength={120} onChange={(e) => set('brand', e.target.value)} placeholder="Who the campaign is for" />
        </div>
      </div>
      <div className="space-y-1">
        <Label htmlFor="campaign-description">Description</Label>
        <Textarea id="campaign-description" rows={2} maxLength={2000} value={values.description} onChange={(e) => set('description', e.target.value)} />
      </div>
      <div className="space-y-1">
        <Label htmlFor="campaign-objective">Goal</Label>
        <Input id="campaign-objective" value={values.objective} maxLength={500} onChange={(e) => set('objective', e.target.value)} placeholder="What the campaign should achieve" />
      </div>
      <div className="grid gap-4 sm:grid-cols-3">
        <div className="space-y-1">
          <Label htmlFor="campaign-status">Status</Label>
          <select id="campaign-status" className={selectClass} value={values.status} onChange={(e) => set('status', e.target.value)}>
            {CAMPAIGN_STATUSES.map((status) => <option key={status} value={status}>{CAMPAIGN_STATUS_LABELS[status]}</option>)}
          </select>
        </div>
        <div className="space-y-1">
          <Label htmlFor="campaign-start">Starts</Label>
          <Input id="campaign-start" type="date" value={values.startsAt} onChange={(e) => set('startsAt', e.target.value)} />
        </div>
        <div className="space-y-1">
          <Label htmlFor="campaign-end">Ends</Label>
          <Input id="campaign-end" type="date" value={values.endsAt} onChange={(e) => set('endsAt', e.target.value)} />
        </div>
      </div>
      <p className="text-[11px] text-muted-foreground">Only active campaigns check clips. Leave the dates empty to check every clip while it is active.</p>
      <div className="space-y-1.5">
        <p className="text-xs font-medium text-muted-foreground">When a clip passes</p>
        <div className="grid gap-2 sm:grid-cols-2">
          {(Object.keys(APPROVAL_POLICY_LABELS) as ApprovalPolicy[]).map((policy) => (
            <label key={policy} className={`flex cursor-pointer items-start gap-2 rounded-lg border p-3 text-sm ${values.approvalPolicy === policy ? 'border-primary bg-primary/5' : 'border-border'}`}>
              <input type="radio" name="approval-policy" className="mt-1" checked={values.approvalPolicy === policy} onChange={() => set('approvalPolicy', policy)} />
              <span>
                <span className="font-medium">{APPROVAL_POLICY_LABELS[policy]}</span>
                <span className="block text-xs text-muted-foreground">
                  {policy === 'MANUAL' ? 'A person approves every clip before it posts.' : 'Clips that pass every rule post without waiting.'}
                </span>
              </span>
            </label>
          ))}
        </div>
      </div>
      <div className="space-y-1.5">
        <p className="text-xs font-medium text-muted-foreground">Where clips post</p>
        <div className="flex flex-wrap gap-2">
          {TARGET_PLATFORMS.map((platform) => (
            <label key={platform} className={`flex cursor-pointer items-center gap-2 rounded-full border px-3 py-1 text-xs ${values.targetPlatforms.includes(platform) ? 'border-primary bg-primary/5' : 'border-border'}`}>
              <input type="checkbox" checked={values.targetPlatforms.includes(platform)} onChange={() => togglePlatform(platform)} />
              {humanize(platform)}
            </label>
          ))}
        </div>
      </div>
      <div className="space-y-1 sm:w-1/3">
        <Label htmlFor="campaign-max-posts">Most posts per day (optional)</Label>
        <Input id="campaign-max-posts" type="number" min={1} max={500} value={values.maxPostsPerDay} onChange={(e) => set('maxPostsPerDay', e.target.value)} />
      </div>
      <div className="grid gap-4 sm:grid-cols-2">
        <div className="space-y-1">
          <Label htmlFor="campaign-visual">Visual guidelines</Label>
          <Textarea id="campaign-visual" rows={3} maxLength={2000} value={values.visualGuidelines} onChange={(e) => set('visualGuidelines', e.target.value)} />
        </div>
        <div className="space-y-1">
          <Label htmlFor="campaign-caption">Caption guidelines</Label>
          <Textarea id="campaign-caption" rows={3} maxLength={2000} value={values.captionGuidelines} onChange={(e) => set('captionGuidelines', e.target.value)} />
        </div>
      </div>
    </fieldset>
  );
}

export function CreatorPicker({ creators, selected, onChange, disabled }: {
  creators: { id: string; displayName: string; handle: string }[];
  selected: string[];
  onChange: (next: string[]) => void;
  disabled?: boolean;
}) {
  if (creators.length === 0) {
    return (
      <p className="text-xs text-muted-foreground">
        No creators yet. <a className="text-primary underline" href="/creators">Add a creator</a> first.
      </p>
    );
  }
  const toggle = (id: string) => onChange(selected.includes(id) ? selected.filter((s) => s !== id) : [...selected, id]);
  return (
    <fieldset disabled={disabled} className="grid gap-2 sm:grid-cols-2">
      {creators.map((creator) => (
        <label key={creator.id} className={`flex cursor-pointer items-center gap-2 rounded-lg border px-3 py-2 text-sm ${selected.includes(creator.id) ? 'border-primary bg-primary/5' : 'border-border'}`}>
          <input type="checkbox" checked={selected.includes(creator.id)} onChange={() => toggle(creator.id)} />
          <span className="font-medium">{creator.displayName}</span>
          <span className="text-xs text-muted-foreground">@{creator.handle}</span>
        </label>
      ))}
    </fieldset>
  );
}
