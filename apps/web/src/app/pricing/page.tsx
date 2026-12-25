'use client';

import { BILLING_FAQ } from '@/lib/site-content';
import React, { useState } from 'react';
import { useRouter } from 'next/navigation';
import { Check } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { PublicFooter, PublicNavbar } from '@/components/layout/PublicChrome';
import { checkoutHref, type PaidPlan } from '@/lib/upgrade';
import { useAuth } from '@/components/providers/AuthProvider';
import { type PlanDef } from '@/lib/saas-types';
import { ClosingBand, FaqList, PageHero, SectionHead } from '@/components/layout/PublicSections';
import { appHref } from '@/lib/hosts';
import { FALLBACK_PLANS } from '@/components/home/fallback-plans';
import { clipsAtOnceFor, creditComparisonLine, recordingHoursFor, streamHoursFor } from '@/components/home/plan-hours';
import { PlanCards } from '@/components/home/PlanCards';
import { Table, TableHeader, TableBody, TableRow, TableHead, TableCell } from '@/components/ui/table';

const included = () => <Check className="h-4 w-4" aria-label="Included" />;

const automated = (plan: PlanDef) => (plan.automation ? included() : <span className="text-muted-foreground">No</span>);
const QUEUE: Record<PlanDef['id'], string> = { FREE: 'Standard', STARTER: 'Priority', PRO: 'Higher', ENTERPRISE: 'First' };

const COMPARED: { name: string; value: (plan: PlanDef) => React.ReactNode }[] = [
  { name: 'Hours of streams a month', value: (p) => streamHoursFor(p.id).toLocaleString('en-US') },
  { name: 'Longest recording', value: (p) => `${recordingHoursFor(p.id)} hours` },
  { name: 'Clips a month', value: (p) => p.monthlyClipLimit.toLocaleString('en-US') },
  { name: 'Clips in full HD (1080p)', value: (p) => (p.hdClips == null ? 'All' : `${p.hdClips} a month, the rest in 540p`) },
  { name: 'Storage for uploads and clips', value: (p) => (p.storageGb ? `${p.storageGb} GB` : '') },
  { name: 'Clips new streams automatically', value: automated },
  { name: 'Autopilot', value: automated },
  { name: 'Scheduled posts', value: automated },
  { name: 'Place in the queue', value: (p) => QUEUE[p.id] },
  { name: 'Creators', value: (p) => p.maxCreators },
  { name: 'Social accounts', value: (p) => p.maxSocialAccounts },
  { name: 'Clips made at a time', value: (p) => clipsAtOnceFor(p.id) },
  { name: 'API keys', value: (p) => p.apiKeysAllowed },
  { name: 'Editing styles', value: (p) => p.editingStyles?.length ?? 'All, and your own' },
  { name: 'No watermark', value: (p) => (p.hdClips == null ? included() : `On the ${p.hdClips} HD clips`) },
  { name: 'Brand checks and approval', value: included },
];

export default function PricingPage() {
  const router = useRouter();
  const { plans: livePlans, user, workspace, token } = useAuth();
  // The plans the code defines show from the first paint (and if the live list cannot load), so the grid never
  // starts empty and jumps in.
  const plans = livePlans.length ? livePlans : FALLBACK_PLANS;
  const [busyPlan, setBusyPlan] = useState<string | null>(null);

  async function handleSelectPlan(plan: PlanDef) {
    if (!user || !token) {
      // The plan rides along: after sign-up its checkout opens straight away.
      router.push(appHref(plan.id === 'FREE' ? '/register' : `/register?plan=${plan.id.toLowerCase()}`));
      return;
    }
    if (workspace?.planTier === plan.id) return;
    // Checkout opens on the billing page, over the page, with the plan chosen here.
    setBusyPlan(plan.id);
    router.push(appHref(plan.id === 'FREE' ? '/settings/billing' : checkoutHref(plan.id as PaidPlan)));
  }

  return (
    <div className="min-h-screen bg-background text-foreground">
      <PublicNavbar />
      <PageHero code="00:01" label="Plans" title="Pay for hours of streams, not credits.">
        Start free, with no card. Cancel any time.
      </PageHero>
      <main className="mx-auto max-w-[1200px] space-y-20 px-4 pb-20 pt-10 sm:px-6 lg:space-y-24 lg:pb-24">
        <div className="space-y-6">
          <h2 className="sr-only">Plans</h2>
          <PlanCards
            plans={plans}
            badge={(p) => (workspace?.planTier === p.id ? 'Current plan' : null)}
            action={(p) => {
              const isCurrent = workspace?.planTier === p.id;
              return (
                <Button className="h-11 w-full" variant={p.highlighted ? 'default' : 'outline'}
                  disabled={isCurrent || busyPlan === p.id} onClick={() => handleSelectPlan(p)}>
                  {isCurrent ? 'Current plan' : busyPlan === p.id ? 'Opening checkout…' : p.id === 'FREE' ? 'Start free' : `Choose ${p.name}`}
                </Button>
              );
            }}
          />
          <p className="mx-auto max-w-2xl text-center text-sm leading-relaxed text-muted-foreground">{creditComparisonLine()}</p>
        </div>

        {/* Everything the cards leave out, plus their limits side by side. */}
        <section className="space-y-8">
          <SectionHead code="00:02" label="Compare" title="Compare every plan." />
          <Table className="table-fixed text-xs tabular-nums sm:text-sm [&_td]:px-2 [&_td]:py-4 [&_th]:px-2 [&_th]:font-sans [&_th]:text-[11px] [&_th]:tracking-tight sm:[&_th]:font-mono sm:[&_th]:text-xs sm:[&_th]:tracking-normal sm:[&_td]:px-4 sm:[&_th]:px-4">
            <TableHeader>
              <TableRow>
                <TableHead className="w-[27%] sm:w-[32%]"><span className="sr-only">Compared</span></TableHead>
                {plans.map((p) => (
                  <TableHead key={p.id} className={p.highlighted ? 'font-semibold text-foreground' : undefined}>{p.name}</TableHead>
                ))}
              </TableRow>
            </TableHeader>
            <TableBody>
              {COMPARED.map((row) => (
                <TableRow key={row.name}>
                  <TableCell className="font-medium">{row.name}</TableCell>
                  {plans.map((p) => <TableCell key={p.id}>{row.value(p)}</TableCell>)}
                </TableRow>
              ))}
            </TableBody>
          </Table>
        </section>

        <section className="space-y-8">
          <SectionHead code="00:03" label="Questions" title="Billing questions." />
          <FaqList items={BILLING_FAQ} />
        </section>
      </main>
      <ClosingBand title={<>Start on <span className="italic">Free.</span></>} source="/pricing#end">
        Upgrade from Billing when you need more.
      </ClosingBand>
      <PublicFooter />
    </div>
  );
}
