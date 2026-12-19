'use client';

import React, { useCallback, useEffect, useState } from 'react';
import Link from 'next/link';
import { Download } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { useAuth } from '@/components/providers/AuthProvider';
import { API_BASE, apiRequest } from '@/lib/saas-types';
import { humanize, friendlyError } from '@/lib/humanize';
import { errorText, formatDate, type CampaignDetail, type CampaignReport } from '@/lib/campaigns';
import { ComplianceBadge } from './ComplianceBits';
import { workspaceHeader } from '@/lib/active-workspace';
import { Panel, StatStrip } from '@/components/ui/section';

function reportQuery(from: string, to: string, csv = false) {
  const params = new URLSearchParams();
  if (from) params.set('from', from);
  // Include the whole "to" day.
  if (to) params.set('to', `${to}T23:59:59.999Z`);
  if (csv) params.set('format', 'csv');
  const text = params.toString();
  return text ? `?${text}` : '';
}

export function ReportTab({ campaign }: { campaign: CampaignDetail }) {
  const { token, notify } = useAuth();
  const [from, setFrom] = useState('');
  const [to, setTo] = useState('');
  const [report, setReport] = useState<CampaignReport | null>(null);
  const [loadState, setLoadState] = useState<'loading' | 'ready' | 'error'>('loading');
  const [loadError, setLoadError] = useState('');
  const [downloading, setDownloading] = useState(false);

  const load = useCallback(async (range: { from: string; to: string }) => {
    if (!token) return;
    setLoadState('loading');
    const res = await apiRequest<CampaignReport>(`/api/v1/campaigns/${campaign.id}/report${reportQuery(range.from, range.to)}`, { token });
    if (res.ok && res.json.data) {
      setReport(res.json.data);
      setLoadState('ready');
    } else {
      setLoadError(errorText(res.json.error, 'Could not load the report.'));
      setLoadState('error');
    }
  }, [token, campaign.id]);

  useEffect(() => {
    void load({ from: '', to: '' });
  }, [load]);

  async function downloadCsv() {
    if (!token || downloading) return;
    setDownloading(true);
    try {
      const res = await fetch(`${API_BASE}/api/v1/campaigns/${campaign.id}/report${reportQuery(from, to, true)}`, {
        credentials: 'include',
        headers: workspaceHeader(),
      });
      if (!res.ok) {
        const json = (await res.json().catch(() => ({}))) as { error?: unknown };
        throw new Error(errorText(json.error, 'Could not download the report. Try again.'));
      }
      const blob = await res.blob();
      const disposition = res.headers.get('Content-Disposition') ?? '';
      const filename = /filename="([^"]+)"/.exec(disposition)?.[1] ?? 'campaign-report.csv';
      const url = URL.createObjectURL(blob);
      const link = document.createElement('a');
      link.href = url;
      link.download = filename;
      document.body.appendChild(link);
      link.click();
      link.remove();
      setTimeout(() => URL.revokeObjectURL(url), 1000);
    } catch (error) {
      notify(friendlyError(error instanceof Error ? error.message : '', 'Could not download the report. Check your connection and try again.'), 'error');
    } finally {
      setDownloading(false);
    }
  }

  const busy = loadState === 'loading';

  return (
    <div className="space-y-6">
      <form
        onSubmit={(e) => { e.preventDefault(); void load({ from, to }); }}
        className="flex flex-wrap items-end gap-3"
      >
        <div className="space-y-1">
          <Label htmlFor="report-from">Clips made from</Label>
          <Input id="report-from" type="date" value={from} onChange={(e) => setFrom(e.target.value)} />
        </div>
        <div className="space-y-1">
          <Label htmlFor="report-to">to</Label>
          <Input id="report-to" type="date" value={to} onChange={(e) => setTo(e.target.value)} />
        </div>
        <Button type="submit" size="sm" disabled={busy}>{busy ? 'Loading…' : 'Show report'}</Button>
        <Button type="button" size="sm" variant="outline" disabled={downloading} onClick={() => void downloadCsv()}>
          <Download className="mr-1 h-3.5 w-3.5" /> {downloading ? 'Downloading…' : 'Download CSV'}
        </Button>
      </form>

      {loadState === 'error' && (
        <div role="alert" className="flex items-center gap-3 text-sm">
          <span>{loadError}</span>
          <Button size="sm" variant="outline" onClick={() => void load({ from, to })}>Try again</Button>
        </div>
      )}
      {loadState === 'loading' && !report && <p role="status" className="text-sm text-muted-foreground">Loading report…</p>}

      {report && (
        <>
          {/* Brand check results, then what happened to the clips. */}
          <div className="space-y-3">
            <StatStrip stats={[
              { label: 'Clips checked', value: report.totals.clips },
              { label: 'Passed', value: report.totals.passed },
              { label: 'Needs review', value: report.totals.needsReview },
              { label: 'Failed', value: report.totals.failed },
            ]} />
            <StatStrip stats={[
              { label: 'Approved', value: report.totals.approved },
              { label: 'Posted', value: report.totals.published },
            ]} />
          </div>

          {report.totals.clips === 0 ? (
            <div className="rounded-lg border border-dashed border-border p-10 text-center text-xs text-muted-foreground">
              No clips have been checked against this campaign{from || to ? ' in these dates' : ' yet'}. Clips are checked once they are made, while the campaign is active.
            </div>
          ) : (
            <>
              <Panel title="By rule" bodyClassName="overflow-x-auto p-0">
                <table className="w-full text-xs">
                  <thead className="text-left text-muted-foreground">
                    <tr><th className="px-4 py-2 font-medium">Rule</th><th className="px-4 py-2 font-medium">Passed</th><th className="px-4 py-2 font-medium">Check by hand</th><th className="px-4 py-2 font-medium">Failed</th></tr>
                  </thead>
                  <tbody className="divide-y divide-border">
                    {report.rules.map((rule) => (
                      <tr key={rule.ruleId}>
                        <td className="px-4 py-2">{rule.label}</td>
                        <td className="px-4 py-2">{rule.passed}</td>
                        <td className="px-4 py-2">{rule.review}</td>
                        <td className="px-4 py-2">{rule.failed}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </Panel>

              <Panel title="Clips" count={report.clips.length} bodyClassName="overflow-x-auto p-0">
                <table className="w-full text-xs">
                  <thead className="text-left text-muted-foreground">
                    <tr>
                      <th className="px-4 py-2 font-medium">Clip</th><th className="px-4 py-2 font-medium">Creator</th>
                      <th className="px-4 py-2 font-medium">Made</th><th className="px-4 py-2 font-medium">Brand check</th>
                      <th className="px-4 py-2 font-medium">Score</th><th className="px-4 py-2 font-medium">Review</th>
                      <th className="px-4 py-2 font-medium">Problems</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-border">
                    {report.clips.map((clip) => (
                      <tr key={clip.clipId} className="align-top">
                        <td className="max-w-[16rem] px-4 py-2">
                          <Link className="text-primary hover:underline" href={`/clips/${clip.clipId}`}>{clip.title}</Link>
                        </td>
                        <td className="px-4 py-2">{clip.creator}</td>
                        <td className="whitespace-nowrap px-4 py-2">{formatDate(clip.createdAt)}</td>
                        <td className="px-4 py-2"><ComplianceBadge status={clip.status} /></td>
                        <td className="px-4 py-2 font-mono">{clip.score}</td>
                        <td className="px-4 py-2">{humanize(clip.approvalStatus)}</td>
                        <td className="max-w-[24rem] px-4 py-2 text-muted-foreground">{clip.problems.join(' ') || 'None'}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </Panel>
            </>
          )}
        </>
      )}
    </div>
  );
}
