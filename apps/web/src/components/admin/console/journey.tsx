'use client';

import React from 'react';
import { UserPlus } from 'lucide-react';
import { CHART, DataTable, EmptyState, Frame, Section, Td, Th } from './kit';
import { NOT_APPLICABLE, formatNumber } from './format';

// The waitlist-to-paying report (apps/api/src/services/journey-funnel.ts), shown on admin Analytics and Email.
export interface JourneyStep { step: string; count: number }
export interface Journey {
  waitlist: JourneyStep[];
  accounts: JourneyStep[];
  bySource: Array<{ source: string; joined: number; accounts: number; activated: number; paid: number }>;
}

function StepTable({ label, unit, steps }: { label: string; unit: string; steps: JourneyStep[] }) {
  const base = steps[0]?.count ?? 0;
  return (
    <DataTable label={label}>
      <thead>
        <tr>
          <Th>Step</Th>
          <Th align="right">{unit}</Th>
          <Th align="right">Of first step</Th>
          <Th><span className="sr-only">Share</span></Th>
        </tr>
      </thead>
      <tbody className="divide-y divide-border">
        {steps.map((row) => {
          const pct = base ? Math.round((row.count / base) * 100) : 0;
          return (
            <tr key={row.step}>
              <Td className="font-medium">{row.step}</Td>
              <Td align="right" className="font-mono text-[13px]">{formatNumber(row.count)}</Td>
              <Td align="right" className="font-mono text-[13px]">{base ? `${pct}%` : NOT_APPLICABLE}</Td>
              <Td className="w-2/5">
                <span aria-hidden className="block h-1.5 overflow-hidden rounded-full bg-secondary">
                  <span className="block h-full rounded-full" style={{ width: `${Math.max(row.count > 0 ? 2 : 0, pct)}%`, background: CHART.soft }} />
                </span>
              </Td>
            </tr>
          );
        })}
      </tbody>
    </DataTable>
  );
}

/**
 * From the waitlist to paying (docs/FUNNEL_PLAN.md): where people drop, and which first page brought the people
 * who went on to use and pay for Clip Network.
 */
export function JourneyPanel({ journey, period }: { journey: Journey | undefined; period: string }) {
  if (!journey) return null;
  const empty = (journey.waitlist[0]?.count ?? 0) === 0 && (journey.accounts[0]?.count ?? 0) === 0;
  return (
    <Section title="Funnel" description={`Waitlist and accounts started · ${period.toLowerCase()} · recent sign-ups may still be on their way`}>
      {empty ? (
        <Frame>
          <EmptyState compact className="m-4" icon={UserPlus} title="No one joined or signed up in this period" description="Each step from the waitlist to paying shows here once people arrive." />
        </Frame>
      ) : (
        <div className="grid grid-cols-1 gap-4 xl:grid-cols-2">
          <Frame><StepTable label="Waitlist funnel" unit="People" steps={journey.waitlist} /></Frame>
          <Frame><StepTable label="Account funnel" unit="Accounts" steps={journey.accounts} /></Frame>
          <div className="min-w-0 xl:col-span-2">
            <Frame>
              <DataTable label="By first page">
                <thead>
                  <tr>
                    <Th>First page</Th>
                    <Th align="right">Joined waitlist</Th>
                    <Th align="right">Accounts</Th>
                    <Th align="right">Played a clip in 24 h</Th>
                    <Th align="right">Paying</Th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-border">
                  {journey.bySource.map((row) => (
                    <tr key={row.source}>
                      <Td className="max-w-[22rem] truncate font-mono text-[13px]">{row.source}</Td>
                      <Td align="right" className="font-mono text-[13px]">{formatNumber(row.joined)}</Td>
                      <Td align="right" className="font-mono text-[13px]">{formatNumber(row.accounts)}</Td>
                      <Td align="right" className="font-mono text-[13px]">{formatNumber(row.activated)}</Td>
                      <Td align="right" className="font-mono text-[13px]">{formatNumber(row.paid)}</Td>
                    </tr>
                  ))}
                </tbody>
              </DataTable>
            </Frame>
          </div>
        </div>
      )}
    </Section>
  );
}

