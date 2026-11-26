'use client';

import React from 'react';
import { CheckCircle2, CircleDashed, Eye, XCircle } from 'lucide-react';
import { Badge } from '@/components/ui/badge';
import {
  CHECK_OUTCOME_LABELS,
  COMPLIANCE_STATUS_LABELS,
  complianceStatusVariant,
  type ComplianceCheck,
} from '@/lib/campaigns';

export function ComplianceBadge({ status, className }: { status: string | null | undefined; className?: string }) {
  if (!status) return null;
  return <Badge variant={complianceStatusVariant(status)} className={className}>{COMPLIANCE_STATUS_LABELS[status] ?? status}</Badge>;
}

const OUTCOME_STYLE: Record<string, { icon: typeof CheckCircle2; className: string }> = {
  PASS: { icon: CheckCircle2, className: 'text-success' },
  REVIEW: { icon: Eye, className: 'text-warning' },
  FAIL: { icon: XCircle, className: 'text-destructive' },
  SKIPPED: { icon: CircleDashed, className: 'text-muted-foreground' },
};

/** One rule's outcome: icon, rule name, outcome word and the plain-English explanation. */
export function CheckRow({ check, action }: { check: ComplianceCheck; action?: React.ReactNode }) {
  const style = OUTCOME_STYLE[check.outcome] ?? OUTCOME_STYLE.SKIPPED!;
  const Icon = style.icon;
  return (
    <li className="flex items-start gap-2.5 text-xs">
      <Icon className={`mt-0.5 h-4 w-4 shrink-0 ${style.className}`} aria-hidden="true" />
      <div className="min-w-0 flex-1 space-y-0.5">
        <div className="flex flex-wrap items-center gap-x-2">
          <span className="font-medium">{check.label}</span>
          <span className={style.className}>{CHECK_OUTCOME_LABELS[check.outcome] ?? check.outcome}</span>
          {check.exception && <span className="text-muted-foreground">(allowed anyway)</span>}
        </div>
        <p className="break-words text-muted-foreground">{check.explanation}</p>
      </div>
      {action}
    </li>
  );
}
