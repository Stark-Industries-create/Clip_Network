'use client';

import React, { useState } from 'react';
import { MailCheck } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { useAuth } from '@/components/providers/AuthProvider';
import { apiRequest } from '@/lib/saas-types';

/**
 * Clip-ready emails only go to verified addresses, so someone who closes the tab before verifying never hears
 * that their clips are done (docs/FUNNEL_PLAN.md, phase 2). Shown on the first replay while it is being made and
 * once its first clip is ready; hidden once the address is verified.
 */
export function VerifyEmailNudge({ when }: { when: 'waiting' | 'ready' }) {
  const { user, token } = useAuth();
  const [state, setState] = useState<'idle' | 'sending' | 'sent' | 'error'>('idle');
  if (!user || user.emailVerified) return null;

  async function resend() {
    setState('sending');
    const res = await apiRequest('/api/v1/auth/resend-verification', { method: 'POST', token, body: {} });
    setState(res.ok ? 'sent' : 'error');
  }

  const lead = when === 'waiting'
    ? 'Verify your email and we tell you the moment this clip is ready, even if you close this tab.'
    : 'Verify your email so we can tell you when the rest of the clips are ready.';

  return (
    <div role="status" className="flex flex-wrap items-center gap-x-4 gap-y-2 rounded-md border border-border bg-secondary/50 px-4 py-3 text-sm">
      <MailCheck className="h-4 w-4 shrink-0 text-muted-foreground" aria-hidden="true" />
      <p className="min-w-0 flex-1 basis-60 text-muted-foreground">
        {lead} The link went to <strong className="font-medium text-foreground [overflow-wrap:anywhere]">{user.email}</strong>.
      </p>
      {state === 'sent' ? (
        <span className="text-xs text-muted-foreground">Sent. Check your inbox and spam folder.</span>
      ) : (
        <Button size="sm" variant="outline" disabled={state === 'sending'} onClick={() => void resend()}>
          {state === 'sending' ? 'Sending…' : state === 'error' ? 'Try again' : 'Send the link again'}
        </Button>
      )}
      {state === 'error' && <span className="w-full text-xs text-destructive">Could not send it. Wait a minute and try again.</span>}
    </div>
  );
}
