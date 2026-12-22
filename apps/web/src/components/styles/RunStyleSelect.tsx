'use client';

import React, { useEffect, useState } from 'react';
import { useAuth } from '@/components/providers/AuthProvider';
import { apiRequest } from '@/lib/saas-types';
import type { EditingStyleList } from '@/lib/editing-style';
import { groupStyles } from '@/lib/run-style';
import { Select } from '@/components/ui/select';
import { StylePreview } from './StylePreview';

export function RunStyleSelect({ value, onChange, disabled, label = 'Editing style' }: {
  value: string; onChange: (id: string, studio: boolean, sound: boolean) => void; disabled?: boolean; label?: string;
}) {
  const { token, workspace } = useAuth();
  const [styles, setStyles] = useState<EditingStyleList | null>(null);
  const [failed, setFailed] = useState(false);
  const [attempt, retry] = useState(0);
  useEffect(() => {
    let active = true;
    setStyles(null);
    setFailed(false);
    if (token) void apiRequest<EditingStyleList>('/api/v1/editing-styles', { token }).then(res => {
      if (!active) return;
      if (res.ok && res.json.data) setStyles(res.json.data);
      else setFailed(true);
    }).catch(() => { if (active) setFailed(true); });
    return () => { active = false; };
  }, [token, workspace?.id, attempt]);
  const options = styles ? [...styles.custom, ...styles.builtIn] : [];
  const selected = options.find(s => s.id === value);
  return (
    <div className="flex items-center gap-3 py-3 text-left">
      {selected && <StylePreview spec={selected.spec} className="aspect-[9/16] w-16 shrink-0 overflow-hidden rounded-md" />}
      <div className="min-w-0 flex-1">
        <label className="block text-xs font-medium">{label}
          <Select className="mt-1.5 h-10"
            value={value} disabled={disabled || (!styles && !value)}
            onChange={e => {
              const id = e.target.value;
              const spec = options.find(s => s.id === id)?.spec;
              onChange(id, !!(spec?.templates?.studio || spec?.templates?.sequence), spec?.audio.sfx !== 'OFF');
            }}>
            <option value="">Use saved defaults</option>
            {value && !selected && <option value={value}>{styles ? 'Style unavailable' : 'Selected style'}</option>}
            {styles?.custom.length ? <optgroup label="Your styles">{styles.custom.map(s => <option key={s.id} value={s.id}>{s.name}</option>)}</optgroup> : null}
            {styles && groupStyles(styles.builtIn).map(g => (
              <optgroup key={g.label} label={g.label}>{g.styles.map(s => <option key={s.id} value={s.id}>{s.name}</option>)}</optgroup>
            ))}
          </Select>
        </label>
        {selected?.description && <p className="mt-1 text-xs text-muted-foreground">{selected.description}</p>}
        {failed && <button type="button" className="text-xs underline" onClick={() => retry(n => n + 1)}>Retry loading styles</button>}
      </div>
    </div>
  );
}
