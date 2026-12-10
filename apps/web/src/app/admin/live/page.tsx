'use client';

import React, { useMemo, useState } from 'react';
import Link from 'next/link';
import { Globe2, MapPinOff } from 'lucide-react';
import { Globe, GlobeKey } from '@/components/admin/console/Globe';
import { EventFeed, LocationNote, toPulses, type GlobeData } from '@/components/admin/console/live';
import {
  AdminPage, DataBoundary, DataTable, EmptyState, LoadingPanel, Panel, RefreshControl, Segmented, Td, Th, queryString, useAdminData,
} from '@/components/admin/console/kit';
import { countryName, formatMoney, formatNumber } from '@/components/admin/console/format';
import { cn } from '@/lib/utils';

const WINDOWS = [
  { value: 24, label: '24 h' },
  { value: 168, label: '7 days' },
  { value: 720, label: '30 days' },
];

export default function AdminLivePage() {
  const [hours, setHours] = useState(168);
  const [focus, setFocus] = useState<string | null>(null);
  const state = useAdminData<GlobeData>(`/api/v1/admin/console/globe${queryString({ hours })}`, { refreshMs: 30_000 });
  const pulses = useMemo(() => (state.data ? toPulses(state.data.recent) : []), [state.data]);

  return (
    <AdminPage
      title="Live map"
      description="Payments, new accounts and sign-ins by country. Updates every 30 seconds; new events ring in lime."
      actions={(
        <>
          <Segmented label="Period" value={hours} options={WINDOWS} onChange={(value) => { setHours(value); setFocus(null); }} />
          <RefreshControl updatedAt={state.updatedAt} refreshing={state.refreshing} onRefresh={state.reload} />
        </>
      )}
    >
      <DataBoundary
        state={state}
        loading={<div className="grid gap-6 lg:grid-cols-[minmax(0,1fr)_360px]"><LoadingPanel label="Loading the map" rows={10} /><LoadingPanel rows={8} /></div>}
      >
        {(data) => {
          const totals = data.countries.reduce((sum, c) => ({
            payments: sum.payments + c.payments, revenue: sum.revenue + c.revenueCents, signups: sum.signups + c.signups, signIns: sum.signIns + c.signIns,
          }), { payments: 0, revenue: 0, signups: 0, signIns: 0 });
          const period = WINDOWS.find((w) => w.value === data.hours)?.label ?? '';
          return (
            <>
              <div className="grid gap-6 lg:grid-cols-[minmax(0,1fr)_360px]">
                <Panel
                  title="Activity by country"
                  meta={`${data.countries.length} ${data.countries.length === 1 ? 'country' : 'countries'} · ${period}`}
                  bodyClassName="space-y-3 p-4"
                >
                  <Globe countries={data.countries} pulses={pulses} focus={focus} onSelect={setFocus} />
                  <GlobeKey />
                  {data.countries.length === 0 && (
                    <p className="flex items-start justify-center gap-2 text-center text-sm text-muted-foreground">
                      <MapPinOff aria-hidden className="mt-0.5 h-4 w-4 shrink-0" />
                      No activity with a country in this period.
                    </p>
                  )}
                  <LocationNote data={data} />
                  {!data.paymentsConfigured && (
                    <p className="text-xs text-muted-foreground">
                      Dodo Payments is not connected, so no real payments arrive yet.{' '}
                      <Link href="/admin/integrations" className="underline underline-offset-2 hover:text-foreground">Connect it</Link>.
                    </p>
                  )}
                </Panel>

                <Panel title="Happening now" meta={`${formatNumber(data.recent.length)} latest`} bodyClassName="max-h-[640px] overflow-y-auto">
                  {data.recent.length ? <EventFeed recent={data.recent} /> : (
                    <EmptyState compact icon={Globe2} title="Quiet so far" description="Payments, new accounts and sign-ins in this period appear here as they happen." className="m-4" />
                  )}
                </Panel>
              </div>

              <Panel
                title="By country"
                meta={`${formatNumber(totals.payments)} payments · ${formatMoney(totals.revenue)} in US dollars · ${formatNumber(totals.signups)} new accounts · ${formatNumber(totals.signIns)} sign-ins`}
              >
                {data.countries.length ? (
                  <DataTable label="Activity by country">
                    <thead>
                      <tr><Th>Country</Th><Th align="right">Payments</Th><Th align="right">US dollars</Th><Th align="right">New accounts</Th><Th align="right">Sign-ins</Th></tr>
                    </thead>
                    <tbody className="divide-y divide-border">
                      {data.countries.map((c) => (
                        <tr key={c.code} className={cn(focus === c.code && 'bg-secondary/60')}>
                          <Td>
                            <button
                              type="button"
                              onClick={() => setFocus(c.code)}
                              aria-pressed={focus === c.code}
                              className="text-left font-medium outline-none hover:underline focus-visible:rounded focus-visible:ring-2 focus-visible:ring-ring"
                            >
                              {countryName(c.code)}
                            </button>
                          </Td>
                          <Td align="right" className="font-mono">{formatNumber(c.payments)}</Td>
                          <Td align="right" className="font-mono">{formatMoney(c.revenueCents)}</Td>
                          <Td align="right" className="font-mono">{formatNumber(c.signups)}</Td>
                          <Td align="right" className="font-mono">{formatNumber(c.signIns)}</Td>
                        </tr>
                      ))}
                    </tbody>
                  </DataTable>
                ) : (
                  <EmptyState
                    compact
                    icon={MapPinOff}
                    title="No countries yet"
                    description="Countries appear once sign-ins or payments with a location arrive. Try a longer period."
                    action={data.hours < 720 ? { label: 'Show 30 days', onClick: () => setHours(720) } : undefined}
                    className="m-4"
                  />
                )}
              </Panel>
            </>
          );
        }}
      </DataBoundary>
    </AdminPage>
  );
}
