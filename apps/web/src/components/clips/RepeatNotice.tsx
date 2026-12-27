'use client';

import { Alert } from '@/components/ui/alert';
import { Button } from '@/components/ui/button';
import { repeatMessage, type RepeatPost } from '@/lib/repeat-posts';

/**
 * Says, before posting, that the same clip would be on more than one account of a platform. `repeatsByClip` holds one
 * list per clip being posted. The button leaves one account per platform and none that would repeat; posting anyway stays possible.
 */
export function RepeatNotice({ picked, repeatsByClip, disabled, onKeepOne }: {
  picked: readonly { id: string; platform: string }[];
  repeatsByClip: readonly (readonly RepeatPost[])[];
  disabled?: boolean;
  onKeepOne: () => void;
}) {
  const found = repeatMessage(picked, repeatsByClip);
  if (!found) return null;
  return (
    <Alert variant="warning" action={found.canKeepOne
      ? <Button size="sm" variant="outline" disabled={disabled} onClick={onKeepOne}>Remove repeats</Button> : undefined}>
      {found.text}
    </Alert>
  );
}
