'use client';

import React from 'react';
import { UserPlus } from 'lucide-react';
import { FunnelFigure } from './figures';
import { DataTable, EmptyState, Frame, Panel, Section, Td, Th } from './kit';
import { formatDate, formatNumber } from './format';

// The waitlist-to-paying report (apps/api/src/services/journey-funnel.ts), shown on admin Analytics and Email.
export interface JourneyStep { step: string; count: number }
export interface Journey {
  /** Public pages before an account; null until the first visit is counted. */
  site: { since: string; steps: JourneyStep[] } | null;
  waitlist: JourneyStep[];
  accounts: JourneyStep[];
  bySource: Array<{ source: string; joined: number; accounts: number; activated: number; paid: number }>;
}

/**
 * From the waitlist to paying (docs/FUNNEL_PLAN.md): where people drop, and which first page brought the people
 * who went on to use and pay for Clip Network.
 */
export function JourneyPanel({ journey, period }: { journey: Journey | undefined; period: string }) {
  if (!journey) return null;
  const waitlist = (journey.waitlist[0]?.count ?? 0) > 0;
  const empty = !journey.site && !waitlist && (journey.accounts[0]?.count ?? 0) === 0;
  return (
    <Section title="Funnel" description={`From first visit to paying · ${period.toLowerCase()} · recent sign-ups may still be on their way`}>
      {empty ? (
        <Frame>
          <EmptyState compact className="m-4" icon={UserPlus} title="No one joined or signed up in this period" description="Each step from the waitlist to paying shows here once people arrive." />
        </Frame>
      ) : (
        <div className="grid grid-cols-1 gap-4 xl:grid-cols-2">
          <Panel as="h3" title="Public site" meta={journey.site ? `Visits since ${formatDate(journey.site.since)}, one per browser session` : 'Visits'}>
            {journey.site ? <FunnelFigure label="Public site funnel" steps={journey.site.steps} /> : (
              <EmptyState compact className="m-4" icon={UserPlus} title="No visits counted yet" description="Visits, pasted links and opened sign-ups show here from the next visitor on." />
            )}
          </Panel>
          <Panel as="h3" title="Accounts" meta="Accounts, and the share of the first step"><FunnelFigure label="Account funnel" steps={journey.accounts} /></Panel>
          {waitlist && <Panel as="h3" title="Waitlist" meta="People, and the share of the first step" className="xl:col-span-2"><FunnelFigure label="Waitlist funnel" steps={journey.waitlist} /></Panel>}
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

