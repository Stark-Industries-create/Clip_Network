'use client';

import React from 'react';
import Link from 'next/link';
import { AlertTriangle, CheckCircle2, ChevronRight, ServerCog } from 'lucide-react';
import { StatusBadge } from '@/components/ui/status-badge';
import {
  AdminPage, DataBoundary, DataTable, RangeBar, ShareBar, EmptyState, LoadingPanel, LoadingSheet, Panel, RefreshControl, Section, StatStrip, Td, Th,
  EmptyValue, toStats, useAdminData,
} from '@/components/admin/console/kit';
import { NOT_APPLICABLE, formatDuration, formatNumber, timeAgo } from '@/components/admin/console/format';
import { cn } from '@/lib/utils';
import { ClipMakingPausePanel, PostingPausePanel } from '@/components/admin/console/PostingPausePanel';

// Shapes from GET /api/v1/admin/console/health (apps/api/src/admin-console-routes.ts, services/queue-metrics.ts).
interface WaitKind { count: number; asked?: number; oldestWaitSec: number | null; workspaces?: number }
interface Timing { count: number; p50Ms: number | null; p95Ms: number | null }
interface HealthData {
  at: string;
  uptimeSec: number;
  database: { ok: boolean; latencyMs: number };
  workers: { online: number; list: Array<{ id: string; seenAt: string; activeTasks: number; online: boolean }> };
  queue: {
    /** Missing while the server still runs the version before. */
    paying?: { count: number; oldestWaitSec: number | null };
    waiting: { analysis: WaitKind; render: WaitKind; versions: WaitKind; scheduledPosts: WaitKind };
    running: { analysis: number; render: number; versions: number };
    oldestWaitSec: number;
    advice: string;
    lastHour: { renders: Timing; analyses: Timing & { medianRealtimeFactor: number | null } };
    /** Per task and step, merged across workers seen in the last 5 minutes. */
    stages?: Record<string, { n: number; p50: number | null; p95: number | null }>;
  };
  /** Request timings of the API process that answered, since it started. */
  http?: { instance: string; sinceSec: number; routes: Array<{ route: string; count: number; p50Ms: number; p95Ms: number; p95Bytes: number; errorPct: number }> };
  lastDay: { failedClips: number; failedPosts: number; failedVersions: number; completedClips: number; failureRatePct: number };
  services: { payments: boolean; email: boolean; storage: boolean };
  disk?: { freeBytes: number; totalBytes: number; minFreeBytes: number } | null;
  location: { proxyHeader: boolean; rangeFile: boolean; rangeFileLoaded: boolean; rangeCount: number; signIns7d?: number; located7d?: number };
  clipMakingPaused?: boolean;
}

/** Thresholds behind the verdict line. */
const FAILURE_RATE_WARN_PCT = 10;
const OLDEST_WAIT_WARN_SEC = 15 * 60;

function verdict(data: HealthData) {
  const issues: string[] = [];
  if (!data.database.ok) issues.push('the database is not answering');
  if (data.workers.online === 0) issues.push('no workers are online, so clips are not being made');
  if (data.clipMakingPaused) issues.push('clip making is paused');
  if (data.lastDay.failureRatePct >= FAILURE_RATE_WARN_PCT) issues.push(`${data.lastDay.failureRatePct}% of clips failed in the last 24 h`);
  const payingWaitSec = data.queue.paying?.oldestWaitSec ?? 0;
  if (payingWaitSec >= OLDEST_WAIT_WARN_SEC) issues.push(`a paying customer's recording has waited ${formatDuration(payingWaitSec)}`);
  if (data.queue.oldestWaitSec >= OLDEST_WAIT_WARN_SEC) issues.push(`the oldest work has waited ${formatDuration(data.queue.oldestWaitSec)}`);
  return issues;
}

function ms(value: number | null) {
  return value === null ? 'not measured' : formatDuration(value / 1000);
}

/** A duration in ms, short: "180 ms", "2.4 s", then minutes. */
function quick(value: number | null) {
  if (value === null) return 'not measured';
  return value < 1000 ? `${Math.round(value)} ms` : value < 60_000 ? `${(value / 1000).toFixed(1)} s` : formatDuration(value / 1000);
}

function bytes(value: number) {
  if (!value) return '';
  return value < 1024 ? `${value} B` : value < 1024 * 1024 ? `${Math.round(value / 1024)} KB` : `${(value / 1024 / 1024).toFixed(1)} MB`;
}

/** Requests slower than this at the slowest 5% are marked: past it, people notice the wait (Doherty threshold). */
const SLOW_ROUTE_MS = 400;

function OnOff({ on, onLabel = 'On', offLabel = 'Off' }: { on: boolean; onLabel?: string; offLabel?: string }) {
  return <StatusBadge tone={on ? 'success' : 'neutral'} size="sm" dot>{on ? onLabel : offLabel}</StatusBadge>;
}

/** The loaded page's sections with placeholders in them. */
function HealthLoading() {
  return (
    <>
      <Section title="Status">
        <div className="space-y-3">
          <LoadingPanel rows={1} />
          <LoadingSheet count={3} />
          <LoadingSheet count={3} />
        </div>
      </Section>
      <Section title="Workers and waiting work">
        <div className="grid gap-6 lg:grid-cols-2">
          <LoadingPanel label="Loading workers" />
          <LoadingPanel label="Loading waiting work" />
        </div>
      </Section>
    </>
  );
}

export default function AdminHealthPage() {
  const state = useAdminData<HealthData>('/api/v1/admin/console/health', { refreshMs: 30_000 });
  return (
    <AdminPage
      title="System health"
      description="Whether clips are being made right now."
      actions={<RefreshControl updatedAt={state.updatedAt} refreshing={state.refreshing} onRefresh={() => void state.reload()} />}
    >
      <DataBoundary state={state} loading={<HealthLoading />}>
        {(data) => <HealthBody data={data} />}
      </DataBoundary>
    </AdminPage>
  );
}

function HealthBody({ data }: { data: HealthData }) {
  const issues = verdict(data);
  const ok = issues.length === 0;
  // A database that does not answer or no worker online means nothing is being made: that is an outage, not
  // slowness, so it reads in the destructive colour. Amber stays for work that is slow or failing in part.
  const down = !data.database.ok || data.workers.online === 0;
  const sentence = ok ? 'Everything is running' : `Needs attention: ${issues.join('; ')}.`;
  const { waiting, running, lastHour } = data.queue;
  const totalWaiting = waiting.analysis.count + waiting.render.count + waiting.versions.count + waiting.scheduledPosts.count;
  const queueRows: Array<{ label: string; kind: WaitKind; running: number | null }> = [
    { label: 'Recording checks', kind: waiting.analysis, running: running.analysis },
    { label: 'Clips to make', kind: waiting.render, running: running.render },
    { label: 'New versions', kind: waiting.versions, running: running.versions },
    { label: 'Scheduled posts', kind: waiting.scheduledPosts, running: null },
  ];
  const loc = data.location;

  return (
    <>
      <Section
        title="Status"
        action={<span className="font-mono text-xs text-muted-foreground">Server up for {formatDuration(data.uptimeSec)}</span>}
      >
      <div className="space-y-3">
      <ClipMakingPausePanel />
      <PostingPausePanel />
      <div
        role="status"
        className={cn(
          'flex flex-wrap items-center gap-x-4 gap-y-1 rounded-md border px-4 py-3',
          ok ? 'border-border surface' : down ? 'border-destructive/40 bg-destructive/10' : 'border-warning/40 bg-warning/10',
        )}
      >
        <p className="flex items-start gap-2 text-sm font-medium">
          {ok
            ? <CheckCircle2 aria-hidden className="mt-0.5 h-4 w-4 shrink-0 text-success" />
            : <AlertTriangle aria-hidden className={cn('mt-0.5 h-4 w-4 shrink-0', down ? 'text-destructive' : 'text-warning')} />}
          <span>{sentence}</span>
        </p>
      </div>

      <StatStrip
        stats={toStats([
          {
            label: 'Workers online',
            value: formatNumber(data.workers.online),
            tone: data.workers.online === 0 ? 'danger' : 'default',
            note: 'Seen in the last 5 min',
          },
          {
            label: 'Waiting work',
            value: formatNumber(totalWaiting),
            tone: totalWaiting && data.queue.oldestWaitSec >= OLDEST_WAIT_WARN_SEC ? 'warning' : 'default',
            note: totalWaiting ? `Oldest has waited ${formatDuration(data.queue.oldestWaitSec)}` : 'Nothing is waiting',
            href: '/admin/operations?state=WAITING',
          },
          {
            label: 'Failed clips, 24 h',
            value: formatNumber(data.lastDay.failedClips),
            tone: data.lastDay.failureRatePct >= FAILURE_RATE_WARN_PCT ? 'danger' : 'default',
            note: data.lastDay.completedClips + data.lastDay.failedClips ? `${data.lastDay.failureRatePct}% of the clips that ended` : 'No clips finished in 24 h',
            href: '/admin/operations?state=FAILED&days=1',
          },
          {
            label: 'Database response',
            value: data.database.ok ? `${data.database.latencyMs} ms` : 'Not answering',
            tone: data.database.ok ? 'default' : 'danger',
            note: data.database.ok ? 'One small read' : 'Check the database server',
          },
        ])}
      />
      </div>
      </Section>

      <Section title="Workers and waiting work">
      <div className="grid gap-6 lg:grid-cols-2">
        <Panel as="h3" title="Workers" count={`${formatNumber(data.workers.online)} online`}>
          {data.workers.list.length === 0 ? (
            <EmptyState
              compact
              icon={ServerCog}
              className="m-4"
              title="No workers yet"
              description="No workers have reported in. Clips will not be made until a worker starts."
            />
          ) : (
            <DataTable label="Workers" compact>
              <thead>
                <tr>
                  <Th>Name</Th>
                  <Th>Last seen</Th>
                  <Th align="right">Tasks</Th>
                  <Th>Status</Th>
                </tr>
              </thead>
              <tbody className="divide-y divide-border">
                {/* Online workers only: every deploy leaves an old container behind, which says nothing about today. With
                    none online, the last one seen tells when clipping stopped. */}
                {(data.workers.online ? data.workers.list.filter((worker) => worker.online) : data.workers.list.slice(0, 1)).map((worker) => (
                  <tr key={worker.id}>
                    <Td className="max-w-[9rem] truncate font-mono text-[12px]">{worker.id}</Td>
                    <Td className="whitespace-nowrap text-muted-foreground"><span title={new Date(worker.seenAt).toLocaleString('en-GB')}>{timeAgo(worker.seenAt)}</span></Td>
                    <Td align="right" className="font-mono text-[13px]">{formatNumber(worker.activeTasks)}</Td>
                    <Td><OnOff on={worker.online} onLabel="Online" offLabel="Offline" /></Td>
                  </tr>
                ))}
              </tbody>
            </DataTable>
          )}
        </Panel>

        <Panel as="h3" title="Waiting work" count={`${formatNumber(totalWaiting)} waiting`}>
          <DataTable label="Waiting work by kind" compact>
            <thead>
              <tr>
                <Th>Kind</Th>
                <Th align="right">Waiting</Th>
                <Th align="right">Oldest wait</Th>
                <Th align="right">Running</Th>
                <Th className="w-[28%]"><span className="sr-only">Share of waiting work</span></Th>
              </tr>
            </thead>
            <tbody className="divide-y divide-border">
              {queueRows.map((row) => (
                <tr key={row.label}>
                  <Td>
                    {row.label}
                    {row.kind.asked !== undefined && row.kind.count > 0 && (
                      <span className="block text-xs text-muted-foreground">{formatNumber(row.kind.asked)} asked for, {formatNumber(row.kind.count - row.kind.asked)} automatic</span>
                    )}
                  </Td>
                  <Td align="right" className="font-mono text-[13px]">{formatNumber(row.kind.count)}</Td>
                  <Td align="right" className="font-mono text-[13px]">{row.kind.count ? formatDuration(row.kind.oldestWaitSec) : <EmptyValue />}</Td>
                  <Td align="right" className="font-mono text-[13px]">{row.running === null ? <EmptyValue>{NOT_APPLICABLE}</EmptyValue> : formatNumber(row.running)}</Td>
                  <Td><ShareBar value={row.kind.count} total={totalWaiting} /></Td>
                </tr>
              ))}
            </tbody>
          </DataTable>
          <div className="space-y-3 border-t border-border px-4 py-3 text-sm">
            <p><span className="font-mono text-xs text-muted-foreground">Advice </span>{data.queue.advice}</p>
            <dl className="grid gap-x-6 gap-y-1.5 sm:grid-cols-2">
              <div>
                <dt className="font-mono text-xs text-muted-foreground">Clips made, last hour</dt>
                <dd className="font-mono text-[13px]">
                  {lastHour.renders.count ? `${formatNumber(lastHour.renders.count)} · typical ${ms(lastHour.renders.p50Ms)} · slowest 5% ${ms(lastHour.renders.p95Ms)}` : 'None measured'}
                </dd>
              </div>
              <div>
                <dt className="font-mono text-xs text-muted-foreground">Recording checks, last hour</dt>
                <dd className="font-mono text-[13px]">
                  {lastHour.analyses.count ? `${formatNumber(lastHour.analyses.count)} · typical ${ms(lastHour.analyses.p50Ms)} · slowest 5% ${ms(lastHour.analyses.p95Ms)}` : 'None measured'}
                </dd>
              </div>
            </dl>
          </div>
        </Panel>
      </div>
      </Section>

      <SpeedSection data={data} />

      <Section title="Services and locations">
      <div className="grid gap-6 lg:grid-cols-2">
        <Panel
          as="h3"
          title="Connected services"
          meta="Whether the keys are saved, not a live test"
          actions={<Link href="/admin/integrations" className="text-xs text-muted-foreground underline-offset-2 hover:text-foreground hover:underline">Manage</Link>}
        >
          <ul className="divide-y divide-border">
            {[
              { label: 'Payments (Creem)', on: data.services.payments, off: 'No payments are taken and billing figures stay empty.' },
              { label: 'Email', on: data.services.email, off: 'No email goes out: confirmations, password resets, receipts.' },
              { label: 'File storage', on: data.services.storage, off: 'Cloud file storage has no keys yet.' },
            ].map((service) => (
              <li key={service.label} className="flex items-center justify-between gap-3 px-4 py-2.5 text-sm">
                <div className="min-w-0">
                  <div>{service.label}</div>
                  {!service.on && <div className="text-xs text-muted-foreground">{service.off}</div>}
                </div>
                <OnOff on={service.on} onLabel="Set up" offLabel="Not set up" />
              </li>
            ))}
            {data.disk && (
              <li className="flex items-center justify-between gap-3 px-4 py-2.5 text-sm">
                <div className="min-w-0">
                  <div>Server disk</div>
                  <div className="text-xs text-muted-foreground">
                    {Math.floor(data.disk.freeBytes / 1024 ** 3)} GB free of {Math.round(data.disk.totalBytes / 1024 ** 3)} GB. Uploads stop under {Math.round(data.disk.minFreeBytes / 1024 ** 3)} GB.
                  </div>
                </div>
                <OnOff on={data.disk.freeBytes >= data.disk.minFreeBytes} onLabel="Has room" offLabel="Nearly full" />
              </li>
            )}
          </ul>
        </Panel>

        <Panel as="h3" title="Location sources" meta="For the live map and sign-up countries">
          <ul className="divide-y divide-border">
            <li className="flex items-center justify-between gap-3 px-4 py-2.5 text-sm">
              <span>Country header from your CDN or proxy</span>
              {loc.proxyHeader && loc.signIns7d && !loc.located7d
                ? <StatusBadge tone="warning" size="sm" dot>None received</StatusBadge>
                : <OnOff on={loc.proxyHeader} onLabel="Trusted" offLabel="Not used" />}
            </li>
            <li className="flex items-center justify-between gap-3 px-4 py-2.5 text-sm">
              <div className="min-w-0">
                <div>Local IP range file</div>
                <div className="font-mono text-xs text-muted-foreground">
                  {loc.rangeFileLoaded ? `${formatNumber(loc.rangeCount)} ranges loaded` : loc.rangeFile ? 'Set, but could not be read' : 'Not set'}
                </div>
              </div>
              {loc.rangeFile && !loc.rangeFileLoaded
                ? <StatusBadge tone="warning" size="sm" dot>Not loaded</StatusBadge>
                : <OnOff on={loc.rangeFileLoaded} onLabel="Loaded" offLabel="Not used" />}
            </li>
          </ul>
          <p className="border-t border-border px-4 py-3 text-[13px] leading-relaxed text-muted-foreground">
            Only the two-letter country is kept, never the address.
            {!loc.proxyHeader && !loc.rangeFileLoaded && ' With neither source on, locations show as unknown.'}
            {(loc.proxyHeader || loc.rangeFileLoaded) && loc.signIns7d !== undefined && (loc.signIns7d === 0
              ? ' Nobody signed in during the last 7 days, so there is nothing to locate.'
              : ` ${formatNumber(loc.located7d ?? 0)} of ${formatNumber(loc.signIns7d)} sign-ins in the last 7 days have a country.${loc.located7d ? '' : ' Your proxy sends no country header, so add an IP range file or a CDN that sends one.'}`)}
          </p>
        </Panel>
      </div>
      </Section>
    </>
  );
}

/** Which routes and which worker steps are slow: the numbers every speed change is measured against. */
function SpeedSection({ data }: { data: HealthData }) {
  const routes = data.http?.routes ?? [];
  const stages = Object.entries(data.queue.stages ?? {})
    .filter(([, stat]) => stat.n > 0)
    .sort(([, a], [, b]) => (b.p95 ?? 0) - (a.p95 ?? 0))
    .slice(0, 20);
  // One scale per table, so the bars compare rows.
  const routeMax = Math.max(0, ...routes.map((row) => row.p95Ms));
  const stageMax = Math.max(0, ...stages.map(([, stat]) => stat.p95 ?? stat.p50 ?? 0));
  return (
    <details className="group">
      <summary className="flex min-h-10 w-fit cursor-pointer list-none items-center gap-2 rounded-md text-sm font-medium outline-none focus-visible:ring-2 focus-visible:ring-ring [&::-webkit-details-marker]:hidden">
        <ChevronRight aria-hidden className="h-4 w-4 text-muted-foreground transition-transform group-open:rotate-90 motion-reduce:transition-none" />
        Speed details
      </summary>
      <div className="mt-3 grid gap-6 xl:grid-cols-2">
        <Panel
          as="h3"
          title="Slowest requests"
          meta={data.http ? `Server ${data.http.instance}, last ${formatDuration(data.http.sinceSec)}, last 200 per route` : undefined}
        >
          {routes.length === 0 ? (
            <p className="px-4 py-3 text-sm text-muted-foreground">No requests measured since this server started.</p>
          ) : (
            <DataTable label="Slowest requests" compact>
              <thead>
                <tr>
                  <Th>Route</Th>
                  <Th align="right">Count</Th>
                  <Th align="right">Typical</Th>
                  <Th align="right">Slowest 5%</Th>
                  <Th className="w-[18%]"><span className="sr-only">Typical against slowest 5%</span></Th>
                  <Th align="right">Size</Th>
                  <Th align="right">Errors</Th>
                </tr>
              </thead>
              <tbody className="divide-y divide-border">
                {routes.map((row) => (
                  <tr key={row.route}>
                    <Td className="max-w-[18rem] truncate font-mono text-[12px]"><span title={row.route}>{row.route}</span></Td>
                    <Td align="right" className="font-mono text-[13px]">{formatNumber(row.count)}</Td>
                    <Td align="right" className="font-mono text-[13px]">{quick(row.p50Ms)}</Td>
                    <Td align="right" className={cn('font-mono text-[13px]', row.p95Ms >= SLOW_ROUTE_MS && 'text-warning')}>{quick(row.p95Ms)}</Td>
                    <Td><RangeBar typical={row.p50Ms} slow={row.p95Ms} max={routeMax} warn={row.p95Ms >= SLOW_ROUTE_MS} /></Td>
                    <Td align="right" className="font-mono text-[13px]">{bytes(row.p95Bytes) || <EmptyValue />}</Td>
                    <Td align="right" className={cn('font-mono text-[13px]', row.errorPct > 0 && 'text-destructive')}>{row.errorPct ? `${row.errorPct}%` : <EmptyValue />}</Td>
                  </tr>
                ))}
              </tbody>
            </DataTable>
          )}
        </Panel>

        <Panel as="h3" title="Worker steps" meta="Workers seen in the last 5 minutes, last 200 per step">
          {stages.length === 0 ? (
            <p className="px-4 py-3 text-sm text-muted-foreground">No worker has reported step times yet.</p>
          ) : (
            <DataTable label="Worker step times" compact>
              <thead>
                <tr>
                  <Th>Step</Th>
                  <Th align="right">Count</Th>
                  <Th align="right">Typical</Th>
                  <Th align="right">Slowest 5%</Th>
                  <Th className="w-[28%]"><span className="sr-only">Typical against slowest 5%</span></Th>
                </tr>
              </thead>
              <tbody className="divide-y divide-border">
                {stages.map(([stage, stat]) => (
                  <tr key={stage}>
                    <Td className={cn('font-mono text-[12px]', stage.endsWith('.failed') && 'text-destructive')}>{stage}</Td>
                    <Td align="right" className="font-mono text-[13px]">{formatNumber(stat.n)}</Td>
                    <Td align="right" className="font-mono text-[13px]">{quick(stat.p50)}</Td>
                    <Td align="right" className="font-mono text-[13px]">{quick(stat.p95)}</Td>
                    <Td><RangeBar typical={stat.p50 ?? 0} slow={stat.p95 ?? stat.p50 ?? 0} max={stageMax} /></Td>
                  </tr>
                ))}
              </tbody>
            </DataTable>
          )}
        </Panel>
      </div>
    </details>
  );
}
