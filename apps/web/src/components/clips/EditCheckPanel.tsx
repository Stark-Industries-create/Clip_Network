import React from 'react';
import Link from 'next/link';
import { AlertTriangle, Check } from 'lucide-react';
import { Panel } from '@/components/ui/section';
import { cn } from '@/lib/utils';
import { orderEditChecks, type EditCheck } from './edit-check';

/**
 * What the last render's edit plan shows about the clip: how soon the first word lands, whether the subject fills
 * the frame, how often the picture changes, how it ends and how many words each caption shows. Things to look at
 * come first and stand out; passed checks stay quiet. It describes the edit and does not hold the clip back.
 */
export function EditCheckPanel({ clipId, checks, canEdit }: { clipId: string; checks: EditCheck[]; canEdit: boolean }) {
  const ordered = orderEditChecks(checks);
  const open = ordered.filter((check) => !check.ok).length;
  return (
    <Panel title="Edit check" count={open ? `${open} to look at` : 'All clear'} bodyClassName="p-0">
      <ul className="divide-y divide-border">
        {ordered.map((check) => (
          <li key={check.id} className={cn('flex gap-3 px-5 py-3', !check.ok && 'border-l-2 border-l-warning bg-warning/5')}>
            {check.ok
              ? <Check className="mt-0.5 h-4 w-4 shrink-0 text-muted-foreground" aria-hidden="true" />
              : <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0 text-warning" aria-hidden="true" />}
            <div className="min-w-0 space-y-0.5">
              <p className={cn('text-sm font-medium', check.ok ? 'text-muted-foreground' : 'text-foreground')}>
                {check.label}<span className="sr-only">{check.ok ? ': passed' : ': worth a look'}</span>
              </p>
              <p className="text-[13px] leading-relaxed text-muted-foreground">{check.detail}</p>
            </div>
          </li>
        ))}
      </ul>
      <div className="flex flex-wrap items-center justify-between gap-x-4 gap-y-1 border-t border-border px-5 py-2">
        <p className="text-xs text-muted-foreground">Measured from the edit. It does not judge the story.</p>
        {open > 0 && canEdit && (
          <Link href={`/clips/${clipId}/edit`} className="inline-flex min-h-11 items-center text-sm font-medium text-foreground underline underline-offset-4 hover:no-underline">
            Fix in the editor
          </Link>
        )}
      </div>
    </Panel>
  );
}
