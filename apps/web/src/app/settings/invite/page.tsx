'use client';

import React, { useEffect, useState } from 'react';
import { Check, Copy } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { AppShell } from '@/components/layout/AppShell';
import { SettingsFrame } from '@/components/layout/SettingsTabs';
import { PageStack, Section, StatStrip } from '@/components/ui/section';
import { Skeleton } from '@/components/ui/skeleton';
import { useAuth } from '@/components/providers/AuthProvider';
import { apiRequest } from '@/lib/saas-types';
import { Input } from '@/components/ui/input';

// GET /api/v1/referrals (apps/api/src/services/referrals.ts).
interface Referrals {
  code: string;
  link: string;
  joined: number;
  rewarded: number;
  bonusPerReferral: number;
  maxRewardsPerMonth: number;
}

/** The workspace's invite link: extra clips for both sides once the invited workspace makes its first clip. */
export default function SettingsInvitePage() {
  const { token } = useAuth();
  const [data, setData] = useState<Referrals | null>(null);
  const [failed, setFailed] = useState(false);
  const [copied, setCopied] = useState(false);

  useEffect(() => {
    if (!token) return;
    void apiRequest<Referrals>('/api/v1/referrals', { token }).then((res) => {
      if (res.ok && res.json.data) setData(res.json.data); else setFailed(true);
    });
  }, [token]);

  async function copy() {
    if (!data) return;
    try {
      await navigator.clipboard.writeText(data.link);
      setCopied(true);
      setTimeout(() => setCopied(false), 2000);
    } catch {
      setCopied(false);
    }
  }

  const bonus = data?.bonusPerReferral ?? 20;

  return (
    <AppShell title="Invite creators" subtitle={`Share your link. You both get ${bonus} extra clips when they make their first clip.`}>
      <SettingsFrame>
      <PageStack>
        <Section
          title="Your invite link"
          description="For streamers, podcasters and editors."
        >
          {failed ? (
            <p role="alert" className="text-sm text-destructive">Could not load your invite link. Refresh the page to try again.</p>
          ) : !data ? (
            <Skeleton className="h-10 w-full max-w-xl rounded-md" />
          ) : (
            <div className="flex max-w-xl flex-wrap items-center gap-2">
              <Input
                readOnly
                aria-label="Invite link"
                value={data.link}
                onFocus={(e) => e.currentTarget.select()}
                className="h-10 min-w-0 flex-1 basis-64 bg-card font-mono text-[13px]"
              />
              <Button onClick={() => void copy()}>
                {copied ? <Check className="mr-1.5 h-4 w-4" aria-hidden="true" /> : <Copy className="mr-1.5 h-4 w-4" aria-hidden="true" />}
                {copied ? 'Copied' : 'Copy link'}
              </Button>
            </div>
          )}
        </Section>
        <Section title="So far">
          <StatStrip stats={[
            { label: 'Signed up with your link', value: data ? data.joined : '–' },
            { label: 'Made their first clip', value: data ? data.rewarded : '–', sub: data ? `${data.rewarded * bonus} extra clips earned` : undefined },
          ]} />
          <p className="mt-3 text-xs text-muted-foreground">
            Extra clips count in the month you earn them, for up to {data?.maxRewardsPerMonth ?? 10} invites a month.
          </p>
        </Section>
      </PageStack>
      </SettingsFrame>
    </AppShell>
  );
}
