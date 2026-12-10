'use client';

import React from 'react';
import { clippingPay, type PayInput } from '@/lib/clipping-pay';

/**
 * The clipping pay calculator on /clipping-pay-calculator. No sign-up and nothing sent anywhere: the sum runs in the
 * browser (lib/clipping-pay.ts). The defaults are a typical campaign in November 2026: $1.00 per 1,000 views, a 10%
 * fee, a $2 minimum and a $200 maximum per clip (see /guides/clipping-pay-rates).
 */

type Field = { key: keyof PayInput; label: string; hint: string; prefix?: string; suffix?: string; step: string };

const FIELDS: Field[] = [
  { key: 'views', label: 'Counted views on one clip', hint: 'Only views the campaign counts.', step: '1000' },
  { key: 'ratePer1000', label: 'Pay per 1,000 views', hint: 'The campaign’s rate (CPM).', prefix: '$', step: '0.05' },
  { key: 'feePercent', label: 'Marketplace fee', hint: 'Content Rewards takes 10%.', suffix: '%', step: '1' },
  { key: 'minPayout', label: 'Minimum payout per clip', hint: '0 if the campaign sets none.', prefix: '$', step: '1' },
  { key: 'maxPayout', label: 'Maximum payout per clip', hint: '0 if the campaign sets none.', prefix: '$', step: '10' },
  { key: 'clipsPerMonth', label: 'Clips like this a month', hint: 'For the monthly total.', step: '1' },
];

const TYPICAL: Record<keyof PayInput, string> = {
  views: '50000', ratePer1000: '1', feePercent: '10', minPayout: '2', maxPayout: '200', clipsPerMonth: '20',
};

const usd = new Intl.NumberFormat('en-US', { style: 'currency', currency: 'USD' });
const count = new Intl.NumberFormat('en-US');

export function ClippingPayCalculator() {
  const [values, setValues] = React.useState(TYPICAL);
  const id = React.useId();
  const num = (key: keyof PayInput) => Number(values[key].replace(/,/g, ''));
  const r = clippingPay({
    views: num('views'), ratePer1000: num('ratePer1000'), feePercent: num('feePercent'),
    minPayout: num('minPayout'), maxPayout: num('maxPayout'), clipsPerMonth: num('clipsPerMonth'),
  });
  const clips = Math.floor(Math.max(0, num('clipsPerMonth')) || 0);

  return (
    <div className="mx-auto grid w-full max-w-[1000px] gap-6 lg:grid-cols-[1fr_360px]">
      <form className="grid gap-x-5 gap-y-6 rounded-md border border-border p-5 sm:grid-cols-2 sm:p-6" onSubmit={(e) => e.preventDefault()}
        aria-label="Clip and campaign details">
        {FIELDS.map((f) => (
          <div key={f.key} className="space-y-1.5">
            <label htmlFor={`${id}-${f.key}`} className="block text-[15px] font-medium text-foreground">{f.label}</label>
            <div className="flex h-11 items-center rounded-md border border-border bg-background px-3 focus-within:ring-2 focus-within:ring-ring">
              {f.prefix && <span aria-hidden className="pr-1 font-mono text-muted-foreground">{f.prefix}</span>}
              <input id={`${id}-${f.key}`} type="number" inputMode="decimal" min="0" step={f.step}
                value={values[f.key]} aria-describedby={`${id}-${f.key}-hint`}
                onChange={(e) => setValues((v) => ({ ...v, [f.key]: e.target.value }))}
                className="h-full w-full min-w-0 bg-transparent font-mono text-[16px] tabular-nums text-foreground outline-none [appearance:textfield] [&::-webkit-inner-spin-button]:appearance-none [&::-webkit-outer-spin-button]:appearance-none" />
              {f.suffix && <span aria-hidden className="pl-1 font-mono text-muted-foreground">{f.suffix}</span>}
            </div>
            <p id={`${id}-${f.key}-hint`} className="text-[13px] text-muted-foreground">{f.hint}</p>
          </div>
        ))}
        <div className="sm:col-span-2">
          <button type="button" onClick={() => setValues(TYPICAL)}
            className="rounded-sm text-sm font-medium text-foreground/85 underline underline-offset-4 outline-none hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring">
            Reset to a typical campaign
          </button>
        </div>
      </form>

      <section aria-labelledby={`${id}-result`} className="flex flex-col rounded-md border border-border bg-muted/20 p-5 sm:p-6">
        <h2 id={`${id}-result`} className="font-mono text-[11px] uppercase tracking-wider text-muted-foreground">Paid for this clip</h2>
        <output aria-live="polite" className="mt-2 block font-display text-5xl font-bold tabular-nums tracking-tight text-foreground">
          {usd.format(r.paid)}
        </output>
        <dl className="mt-6 space-y-2.5 border-t border-border pt-5 text-[15px]">
          <Row label="Earned from views" value={usd.format(r.earned)} />
          {r.hitCap && <Row label="Cut to the maximum" value={usd.format(r.capped)} />}
          <Row label="Marketplace fee" value={`− ${usd.format(r.fee)}`} />
          <Row label={`A month of ${count.format(clips)} ${clips === 1 ? 'clip' : 'clips'}`} value={usd.format(r.monthly)} strong />
        </dl>
        <div className="mt-5 space-y-2 text-[13px] leading-relaxed text-muted-foreground">
          {r.belowMin && <p className="text-foreground">Below the campaign’s minimum payout, so this clip would usually not be paid.</p>}
          {r.hitCap && <p className="text-foreground">This clip reached the maximum payout; more views add nothing.</p>}
          {r.viewsToCap !== null && !r.hitCap && <p>The maximum payout is reached at {count.format(r.viewsToCap)} counted views.</p>}
          <p>An estimate from the numbers you enter. Each campaign’s own terms decide what it pays.</p>
        </div>
      </section>
    </div>
  );
}

function Row({ label, value, strong }: { label: string; value: string; strong?: boolean }) {
  return (
    <div className={`flex items-baseline justify-between gap-4 ${strong ? 'border-t border-border pt-2.5 font-semibold text-foreground' : 'text-muted-foreground'}`}>
      <dt>{label}</dt>
      <dd className="font-mono tabular-nums text-foreground">{value}</dd>
    </div>
  );
}
