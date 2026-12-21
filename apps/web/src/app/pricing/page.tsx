'use client';

import { BILLING_FAQ } from '@/lib/site-content';
import React, { useState } from 'react';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { Check } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Badge } from '@/components/ui/badge';
import { PublicFooter, PublicNavbar } from '@/components/layout/PublicChrome';
import { checkoutHref, type PaidPlan } from '@/lib/upgrade';
import { useAuth } from '@/components/providers/AuthProvider';
import { apiRequest, type PlanDef } from '@/lib/saas-types';
import { ClosingBand, FaqList, PageHero, SectionHead } from '@/components/layout/PublicSections';
import { appHref } from '@/lib/hosts';
import { FALLBACK_PLANS } from '@/components/home/fallback-plans';
import { creditComparisonLine, streamHoursFor, streamHoursLabel } from '@/components/home/plan-hours';
import { Table, TableHeader, TableBody, TableRow, TableHead, TableCell } from '@/components/ui/table';



export default function PricingPage() {
  const router = useRouter();
  const { plans: livePlans, user, workspace, token, notify } = useAuth();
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
      <PageHero
        code="00:01"
        label="Plans"
        title="Pay for hours of streams, not credits."
        extra={
          <ul className="flex flex-wrap justify-center gap-x-5 gap-y-2 pt-1 text-xs text-muted-foreground">
            {['No card for Free', 'Cancel any time'].map((t) => (
              <li key={t} className="inline-flex items-center gap-1.5"><Check className="h-3.5 w-3.5 text-foreground" aria-hidden />{t}</li>
            ))}
          </ul>
        }
      >
        {creditComparisonLine()}
      </PageHero>
      <main className="mx-auto max-w-[1280px] space-y-24 px-4 pb-24 sm:px-6">

        <div className="relative -mt-10 grid items-start gap-5 md:grid-cols-2 lg:grid-cols-4">
          {plans.map((p) => {
            const isCurrent = workspace?.planTier === p.id;
            return (
              <div
                key={p.id}
                className={`flex flex-col justify-between space-y-6 rounded-2xl border p-6 shadow-xl shadow-black/10 ${
                  p.highlighted ? 'border-foreground bg-card ring-1 ring-foreground lg:-translate-y-4' : 'border-border bg-card'
                }`}
              >
                <div className="space-y-4">
                  <div className="flex items-center justify-between">
                    <span className="font-poster text-3xl">{p.name}</span>
                    {isCurrent ? (
                      <Badge variant="secondary">Current plan</Badge>
                    ) : p.highlighted ? (
                      <Badge className="border-transparent bg-foreground text-background">Recommended</Badge>
                    ) : null}
                  </div>
                  <div className="tabular-nums">
                    <span className="font-display text-5xl font-extrabold [font-stretch:80%]">${p.priceMonthlyUsd}</span>
                    <span className="text-xs text-muted-foreground"> / month</span>
                  </div>
                  {/* The headline number: hours of streams, read from the plan's own limit. */}
                  <p className="font-display text-xl font-semibold tabular-nums">
                    {streamHoursLabel(p.id)} <span className="text-sm font-normal text-muted-foreground">a month</span>
                  </p>
                  <p className="text-xs text-muted-foreground">{p.tagline}</p>

                  <div className="border-y border-border py-3 space-y-1.5 text-xs tabular-nums">
                    <div className="flex justify-between">
                      <span className="text-muted-foreground">Monthly clips</span>
                      <span>{p.monthlyClipLimit.toLocaleString()}</span>
                    </div>
                    <div className="flex justify-between">
                      <span className="text-muted-foreground">Creators</span>
                      <span>{p.maxCreators}</span>
                    </div>
                    <div className="flex justify-between">
                      <span className="text-muted-foreground">Social accounts</span>
                      <span>{p.maxSocialAccounts}</span>
                    </div>
                    <div className="flex justify-between">
                      <span className="text-muted-foreground">API keys</span>
                      <span>{p.apiKeysAllowed}</span>
                    </div>
                  </div>

                  <ul className="space-y-2 text-xs text-muted-foreground">
                    {/* The hours line is the headline above, so it is not repeated in the list. */}
                    {p.features.filter((f) => !/hours of recordings checked a month/i.test(f)).map((f) => (
                      <li key={f} className="flex items-start gap-2">
                        <Check className="mt-0.5 h-3.5 w-3.5 shrink-0 text-foreground" aria-hidden />
                        <span>{f}</span>
                      </li>
                    ))}
                  </ul>
                </div>

                <Button
                  className="w-full"
                  variant={p.highlighted ? 'default' : 'outline'}
                  disabled={isCurrent || busyPlan === p.id}
                  onClick={() => handleSelectPlan(p)}
                >
                  {isCurrent
                    ? 'Current plan'
                    : busyPlan === p.id
                      ? 'Opening Checkout...'
                      : user
                        ? `Upgrade to ${p.name}`
                        : `Start ${p.name}`}
                </Button>
              </div>
            );
          })}
        </div>

        {/* Plan Comparison Table */}
        <section className="space-y-8">
          <SectionHead code="00:02" label="Compare" title="Compare every plan." />
          <div className="overflow-x-auto rounded-2xl border border-border bg-card">
            <Table>
              <TableHeader>
                <TableRow>
                  <TableHead>What you get</TableHead>
                  {plans.map((p) => (
                    <TableHead key={p.id}>{p.name}</TableHead>
                  ))}
                </TableRow>
              </TableHeader>
              <TableBody className="tabular-nums">
                <TableRow>
                  <TableCell className="font-medium">Hours of streams a month</TableCell>
                  {plans.map((p) => <TableCell key={p.id} className="font-mono">{streamHoursFor(p.id).toLocaleString('en-US')}</TableCell>)}
                </TableRow>
                <TableRow>
                  <TableCell className="font-medium">Clips per month</TableCell>
                  {plans.map((p) => <TableCell key={p.id} className="font-mono">{p.monthlyClipLimit.toLocaleString()}</TableCell>)}
                </TableRow>
                <TableRow>
                  <TableCell className="font-medium">Creator channels</TableCell>
                  {plans.map((p) => <TableCell key={p.id} className="font-mono">{p.maxCreators}</TableCell>)}
                </TableRow>
                <TableRow>
                  <TableCell className="font-medium">Connected social accounts</TableCell>
                  {plans.map((p) => <TableCell key={p.id} className="font-mono">{p.maxSocialAccounts}</TableCell>)}
                </TableRow>
                <TableRow>
                  <TableCell className="font-medium">API keys (connect other apps)</TableCell>
                  {plans.map((p) => <TableCell key={p.id} className="font-mono">{p.apiKeysAllowed}</TableCell>)}
                </TableRow>
                <TableRow>
                  <TableCell className="font-medium">Approval before posting &amp; brand rules</TableCell>
                  {plans.map((p) => <TableCell key={p.id}><Check className="h-4 w-4 text-foreground" aria-label="Included" /></TableCell>)}
                </TableRow>
              </TableBody>
            </Table>
          </div>
        </section>

        <section className="space-y-8">
          <SectionHead code="00:03" label="Questions" title="Billing questions." />
          <FaqList items={BILLING_FAQ} />
        </section>
      </main>
      <ClosingBand title={<>Start on <span className="italic">Free.</span></>} secondary={{ href: '/product', label: 'See how it works' }}>
        10 clips a month, no card needed. Upgrade from Billing when you need more.
      </ClosingBand>
      <PublicFooter />
    </div>
  );
}
