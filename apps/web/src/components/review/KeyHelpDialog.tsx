'use client';

import * as React from 'react';
import { Dialog } from '@/components/ui/dialog';
import { KEY_ROWS } from './review-ui';

export { KEY_ROWS, type KeyRow } from './review-ui';

export interface KeyHelpDialogProps {
  open: boolean;
  onClose(): void;
  /** Without reviewer access only the watching keys work, so only those are listed. */
  canReview: boolean;
}

/** "?" on the review page: every key in a two-column table. Esc and the backdrop close it (native dialog). */
export function KeyHelpDialog({ open, onClose, canReview }: KeyHelpDialogProps) {
  const rows = KEY_ROWS.filter((row) => canReview || !row.review);
  return (
    <Dialog open={open} onClose={onClose} title="Keyboard shortcuts" className="rounded-lg">
      <table className="w-full font-mono text-xs">
        <tbody className="divide-y divide-border">
          {rows.map((row) => (
            <tr key={row.keys}>
              <th scope="row" className="w-32 py-1.5 pr-3 text-left font-normal text-foreground">{row.keys}</th>
              <td className="py-1.5 text-muted-foreground">{row.action}</td>
            </tr>
          ))}
        </tbody>
      </table>
    </Dialog>
  );
}
