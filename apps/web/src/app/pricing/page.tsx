'use client';

import React, { useState } from 'react';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { Check, ShieldCheck } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Badge } from '@/components/ui/badge';
import { PublicFooter, PublicNavbar } from '@/components/layout/PublicChrome';
import { checkoutHref, type PaidPlan } from '@/lib/upgrade';
import { useAuth } from '@/components/providers/AuthProvider';
import { apiRequest, type PlanDef } from '@/lib/saas-types';
import { PosterTitle, Timecode } from '@/components/brand/Poster';
import { HeroClipWall } from '@/components/home/HeroClip';

export default function PricingPage() {
  const router = useRouter();
  const { plans, user, workspace, token, notify } = useAuth();
  const [busyPlan, setBusyPlan] = useState<string | null>(null);

  async function handleSelectPlan(plan: PlanDef) {
    if (!user || !token) {
      // The plan rides along: after sign-up its checkout opens straight away.
      router.push(plan.id === 'FREE' ? '/register' : `/register?plan=${plan.id.toLowerCase()}`);
      return;
    }
    if (workspace?.planTier === plan.id) return;
    // Checkout opens on the billing page, over the page, with the plan chosen here.
    setBusyPlan(plan.id);
    router.push(plan.id === 'FREE' ? '/settings/billing' : checkoutHref(plan.id as PaidPlan));
  }

  return (
    <div className="min-h-screen bg-background text-foreground">
      <PublicNavbar />
      <section className="relative overflow-hidden border-b border-border">
        <HeroClipWall variant="band" />
        <div className="relative mx-auto max-w-[1280px] space-y-5 px-4 py-16 sm:px-6 lg:py-24">
          <Timecode code="00:01" label="Plans" />
          <PosterTitle text="Start free. Pay when you need more." className="max-w-3xl text-[48px] sm:text-[72px] lg:text-[84px]" />
          <p className="max-w-xl text-base leading-relaxed text-muted-foreground">
            Every workspace starts on Free with 10 clips a month. Upgrade any time for more clips,
            creators and social accounts, and cancel whenever you like.
          </p>
        </div>
      </section>
      <main className="mx-auto max-w-[1280px] px-4 py-16 sm:px-6 space-y-16">

        <div className="grid gap-5 md:grid-cols-2 lg:grid-cols-4">
          {plans.map((p) => {
            const isCurrent = workspace?.planTier === p.id;
            return (
              <div
                key={p.id}
                className={`rounded-lg border p-6 flex flex-col justify-between space-y-6 ${
                  p.highlighted ? 'border-primary bg-card' : 'border-border bg-card/60'
                }`}
              >
                <div className="space-y-4">
                  <div className="flex items-center justify-between">
                    <span className="font-display text-lg font-semibold">{p.name}</span>
                    {isCurrent ? (
                      <Badge variant="secondary">Current plan</Badge>
                    ) : p.highlighted ? (
                      <Badge>Recommended</Badge>
                    ) : null}
                  </div>
                  <div className="tabular-nums">
                    <span className="font-display text-4xl font-bold">${p.priceMonthlyUsd}</span>
                    <span className="text-xs text-muted-foreground"> / month</span>
                  </div>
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
                    {p.features.map((f) => (
                      <li key={f} className="flex items-start gap-2">
                        <Check className="mt-0.5 h-3.5 w-3.5 shrink-0 text-primary" />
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
        <section className="space-y-4">
          <PosterTitle as="h2" text="Compare plans" className="text-4xl" />
          <div className="overflow-x-auto rounded-lg border border-border">
            <table className="w-full text-left text-xs">
              <thead className="border-b border-border bg-card text-muted-foreground">
                <tr>
                  <th className="p-3.5">What you get</th>
                  {plans.map((p) => (
                    <th key={p.id} className="p-3.5">{p.name}</th>
                  ))}
                </tr>
              </thead>
              <tbody className="divide-y divide-border tabular-nums">
                <tr>
                  <td className="p-3.5 font-medium">Clips per month</td>
                  {plans.map((p) => <td key={p.id} className="p-3.5 font-mono">{p.monthlyClipLimit.toLocaleString()}</td>)}
                </tr>
                <tr>
                  <td className="p-3.5 font-medium">Creator channels</td>
                  {plans.map((p) => <td key={p.id} className="p-3.5 font-mono">{p.maxCreators}</td>)}
                </tr>
                <tr>
                  <td className="p-3.5 font-medium">Connected social accounts</td>
                  {plans.map((p) => <td key={p.id} className="p-3.5 font-mono">{p.maxSocialAccounts}</td>)}
                </tr>
                <tr>
                  <td className="p-3.5 font-medium">API keys (connect other apps)</td>
                  {plans.map((p) => <td key={p.id} className="p-3.5 font-mono">{p.apiKeysAllowed}</td>)}
                </tr>
                <tr>
                  <td className="p-3.5 font-medium">Approval before posting &amp; brand rules</td>
                  {plans.map((p) => <td key={p.id} className="p-3.5">Included</td>)}
                </tr>
              </tbody>
            </table>
          </div>
        </section>

        <div className="rounded-lg border border-border bg-card p-5 flex flex-wrap items-start gap-3 text-xs text-muted-foreground">
          <ShieldCheck className="h-4 w-4 text-primary shrink-0 mt-0.5" />
          <div className="space-y-1">
            <div className="font-medium text-foreground">How billing works</div>
            <p>
              Monthly billing through Paddle, our reseller, which also handles sales tax and VAT. Your plan changes only after Paddle
              confirms the payment, and you can cancel any time from Billing.
            </p>
          </div>
        </div>
      </main>
      <PublicFooter />
    </div>
  );
}
