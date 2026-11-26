'use client';

import React, { useState } from 'react';
import Link from 'next/link';
import { Button } from '@/components/ui/button';
import { useAuth } from '@/components/providers/AuthProvider';
import { apiRequest } from '@/lib/saas-types';
import { errorText, formatDate, type CampaignDetail } from '@/lib/campaigns';

export function ExceptionsTab({ campaign, canManage, onChanged }: {
  campaign: CampaignDetail;
  canManage: boolean;
  onChanged: () => Promise<void>;
}) {
  const { token, notify } = useAuth();
  const [busy, setBusy] = useState(false);
  const [confirmId, setConfirmId] = useState<string | null>(null);
  const ruleLabel = (ruleId: string | null) =>
    ruleId === null ? 'Every rule' : campaign.rules.find((r) => r.id === ruleId)?.label ?? 'A rule that was removed';

  async function revoke(id: string) {
    if (!token || busy) return;
    setBusy(true);
    const res = await apiRequest(`/api/v1/compliance/exceptions/${id}`, { method: 'DELETE', token });
    if (res.ok) {
      await onChanged();
      notify('Exception removed. The clip is checked again.', 'success');
    } else {
      notify(errorText(res.json.error, 'Could not remove this exception. Try again.'), 'error');
    }
    setConfirmId(null);
    setBusy(false);
  }

  return (
    <div className="rounded-lg border border-border bg-card">
      <div className="border-b border-border px-5 py-3.5">
        <h2 className="font-display text-sm font-semibold">Exceptions ({campaign.exceptions.length})</h2>
        <p className="text-xs text-muted-foreground">Rules a person allowed a clip to break, with the reason they gave.</p>
      </div>
      {campaign.exceptions.length === 0 ? (
        <p className="p-8 text-center text-xs text-muted-foreground">
          No exceptions. When a clip fails a rule, an admin can choose &quot;Allow anyway&quot; on the clip page.
        </p>
      ) : (
        <ul className="divide-y divide-border">
          {campaign.exceptions.map((exception) => (
            <li key={exception.id} className="flex flex-wrap items-start justify-between gap-3 px-5 py-3.5 text-xs">
              <div className="min-w-0 space-y-1">
                <div className="text-sm">&ldquo;{exception.reason}&rdquo;</div>
                <div className="flex flex-wrap gap-x-3 gap-y-1 text-muted-foreground">
                  <span>Rule: {ruleLabel(exception.ruleId)}</span>
                  <span>
                    {exception.clipId
                      ? <Link className="text-primary underline" href={`/clips/${exception.clipId}`}>Open the clip</Link>
                      : 'Every clip'}
                  </span>
                  <span>Allowed {formatDate(exception.createdAt)}</span>
                  {exception.expiresAt && <span>Until {formatDate(exception.expiresAt)}</span>}
                </div>
              </div>
              {canManage && (confirmId === exception.id ? (
                <div className="flex items-center gap-2">
                  <span>Remove this exception?</span>
                  <Button size="sm" variant="destructive" disabled={busy} onClick={() => void revoke(exception.id)}>Remove</Button>
                  <Button size="sm" variant="ghost" disabled={busy} onClick={() => setConfirmId(null)}>Keep it</Button>
                </div>
              ) : (
                <Button size="sm" variant="outline" disabled={busy} onClick={() => setConfirmId(exception.id)}>Remove</Button>
              ))}
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}
