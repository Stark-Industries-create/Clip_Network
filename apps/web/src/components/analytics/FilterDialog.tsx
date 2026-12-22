'use client';

import React, { useEffect, useState } from 'react';
import { Button } from '@/components/ui/button';
import { Dialog } from '@/components/ui/dialog';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Select } from '@/components/ui/select';

export interface Filters { from: string; to: string; platform: string; campaignId: string; creatorId: string; accountId: string }
type Option = { id: string; name: string };
export interface FilterOptions { creators: Option[]; accounts: Option[]; campaigns: Option[]; platforms: Option[] }

const MENUS = [
  { key: 'platform', label: 'Platform', all: 'All platforms', options: 'platforms' },
  { key: 'accountId', label: 'Account', all: 'All accounts', options: 'accounts' },
  { key: 'creatorId', label: 'Creator', all: 'All creators', options: 'creators' },
  { key: 'campaignId', label: 'Campaign', all: 'All campaigns', options: 'campaigns' },
] as const;

/** Which posts Analytics counts, beyond the date presets on the page. Menus with nothing to choose stay hidden. */
export function FilterDialog({ open, onClose, value, options, onApply }: {
  open: boolean; onClose: () => void; value: Filters; options: FilterOptions; onApply: (filters: Filters) => void;
}) {
  const [draft, setDraft] = useState(value);
  useEffect(() => { if (open) setDraft(value); }, [open, value]);
  const set = (key: keyof Filters) => (event: React.ChangeEvent<HTMLInputElement | HTMLSelectElement>) => {
    const next = event.target.value;
    setDraft((current) => ({ ...current, [key]: next }));
  };
  const apply = (filters: Filters) => { onApply(filters); onClose(); };
  return (
    <Dialog open={open} onClose={onClose} title="Filters"
      footer={<>
        <Button size="sm" variant="ghost" onClick={() => apply({ from: '', to: '', platform: '', accountId: '', creatorId: '', campaignId: '' })}>Clear all</Button>
        <Button size="sm" onClick={() => apply(draft)}>Show results</Button>
      </>}>
      <div className="grid gap-4 sm:grid-cols-2">
        {MENUS.filter((menu) => options[menu.options].length > 1 || draft[menu.key]).map((menu) => (
          <div key={menu.key} className="space-y-1.5">
            <Label htmlFor={`analytics-${menu.key}`}>{menu.label}</Label>
            <Select id={`analytics-${menu.key}`} value={draft[menu.key]} onChange={set(menu.key)}>
              <option value="">{menu.all}</option>
              {options[menu.options].map((option) => <option key={option.id} value={option.id}>{option.name}</option>)}
            </Select>
          </div>
        ))}
        <div className="space-y-1.5">
          <Label htmlFor="analytics-from">Posted from</Label>
          <Input id="analytics-from" type="date" value={draft.from} max={draft.to || undefined} onChange={set('from')} />
        </div>
        <div className="space-y-1.5">
          <Label htmlFor="analytics-to">Posted to</Label>
          <Input id="analytics-to" type="date" value={draft.to} min={draft.from || undefined} onChange={set('to')} />
        </div>
      </div>
    </Dialog>
  );
}
