'use client';

import React from 'react';
import { ArrowRight, Check } from 'lucide-react';
import { grade, type Headline } from '@/lib/clip-scores';
import { cn } from '@/lib/utils';
import { TIER_LABELS, type ViralScore } from '@/components/clips/viral-score';

/** A score out of 100 as a ring, with the number in the middle. Screen readers hear the label and the number. */
function ScoreRing({ value, label, size = 88 }: { value: number; label: string; size?: number }) {
  const stroke = 8;
  const radius = (size - stroke) / 2;
  const circumference = 2 * Math.PI * radius;
  const clamped = Math.max(0, Math.min(100, value));
  const tone = clamped >= 80 ? 'text-success' : clamped >= 60 ? 'text-warning' : 'text-foreground/70';
  return (
    <div className="relative shrink-0" style={{ width: size, height: size }} role="img" aria-label={`${label}: ${Math.round(clamped)} out of 100`}>
      <svg width={size} height={size} viewBox={`0 0 ${size} ${size}`} className="-rotate-90" aria-hidden>
        <circle cx={size / 2} cy={size / 2} r={radius} fill="none" strokeWidth={stroke} className="stroke-secondary" />
        <circle cx={size / 2} cy={size / 2} r={radius} fill="none" strokeWidth={stroke} strokeLinecap="round"
          className={cn('stroke-current transition-[stroke-dashoffset] duration-700 ease-out motion-reduce:transition-none', tone)}
          strokeDasharray={circumference} strokeDashoffset={circumference * (1 - clamped / 100)} />
      </svg>
      <span aria-hidden className="absolute inset-0 flex flex-col items-center justify-center">
        <span className="font-display text-2xl font-bold leading-none tabular-nums">{Math.round(clamped)}</span>
        <span className="mt-0.5 font-mono text-[10px] text-muted-foreground">/ 100</span>
      </span>
    </div>
  );
}

/** One grade as a labelled bar with its letter. */
function GradeBar({ row }: { row: Headline }) {
  const tone = row.score >= 80 ? 'bg-success' : row.score >= 60 ? 'bg-warning' : 'bg-foreground/50';
  return (
    <li className="grid grid-cols-[3.5rem_minmax(0,1fr)_2rem] items-center gap-2 text-xs" title={row.reason ?? row.help}>
      <span className="text-muted-foreground">{row.label}</span>
      <span className="h-1.5 overflow-hidden rounded-full bg-secondary" aria-hidden>
        <span className={cn('block h-full rounded-full', tone)} style={{ width: `${Math.max(0, Math.min(100, row.score))}%` }} />
      </span>
      <span className="text-right font-mono">{grade(row.score)}<span className="sr-only"> ({Math.round(row.score)} of 100)</span></span>
    </li>
  );
}

/** A tile that opens the tab where its detail lives. */
function Tile({ title, onOpen, children, attention = false, className }: {
  title: string; onOpen?: () => void; children: React.ReactNode; attention?: boolean; className?: string;
}) {
  const body = (
    <>
      <span className="flex items-center justify-between gap-2">
        <span className="text-xs text-muted-foreground">{title}</span>
        {onOpen && <ArrowRight aria-hidden className="h-3.5 w-3.5 text-muted-foreground transition-transform duration-150 group-hover:translate-x-0.5 motion-reduce:transition-none" />}
      </span>
      {children}
    </>
  );
  const box = cn('group flex min-w-0 flex-col gap-3 rounded-lg border p-4 text-left surface',
    attention ? 'border-warning/50' : 'border-border', className);
  return onOpen ? (
    <button type="button" onClick={onOpen}
      className={cn(box, 'outline-none transition-colors duration-150 hover:bg-secondary/40 focus-visible:ring-2 focus-visible:ring-ring motion-reduce:transition-none')}>
      {body}
    </button>
  ) : <div className={box}>{body}</div>;
}

export interface GlanceProps {
  moment: { score: number; category: string; grades: Headline[] } | null;
  viral: ViralScore | null;
  /** Edit checks once the clip is made: how many passed and how many need a look. */
  checks: { passed: number; open: number } | null;
  brand: { word: string; wrong: boolean };
  posts: { total: number; posted: number; scheduled: number; failed: number };
  lengthSec: number | null;
  versions: number;
  onOpen: (tab: 'checks' | 'edit' | 'details' | 'titles') => void;
}

/** The clip at a glance: scores as rings and bars, checks and posts as counts, each opening the tab with the detail. */
export function ClipAtAGlance({ moment, viral, checks, brand, posts, lengthSec, versions, onOpen }: GlanceProps) {
  const checkTotal = checks ? checks.passed + checks.open : 0;
  // Only one tile stands out, so the eye goes straight to the one thing to look at: edit checks first, then brand.
  const flagged: 'checks' | 'brand' | null = checks && checks.open > 0 ? 'checks' : brand.wrong ? 'brand' : null;
  return (
    <div className="grid gap-3 sm:grid-cols-2">
      {moment && (
        <Tile title="Moment score" className="sm:col-span-2">
          <div className="flex items-center gap-5">
            <ScoreRing value={moment.score} label="Moment score" />
            <div className="min-w-0 flex-1 space-y-2.5">
              <p className="text-sm font-medium">{moment.category}</p>
              {moment.grades.length > 0 && <ul className="space-y-2">{moment.grades.map((row) => <GradeBar key={row.key} row={row} />)}</ul>}
            </div>
          </div>
        </Tile>
      )}

      {viral && viral.total !== null && (
        <Tile title="Reach estimate" onOpen={() => onOpen('checks')}>
          <div className="flex items-center gap-4">
            <ScoreRing value={viral.total} label="Reach estimate" size={64} />
            <div className="min-w-0">
              <p className="text-sm font-medium">{viral.tier ? TIER_LABELS[viral.tier] : 'Not rated'}</p>
              <p className="text-xs text-muted-foreground">{viral.coverage}% measured</p>
            </div>
          </div>
        </Tile>
      )}

      {checks && checkTotal > 0 && (
        <Tile title="Edit check" onOpen={() => onOpen('checks')} attention={flagged === 'checks'}>
          <div>
            <p className="font-display text-2xl font-bold tabular-nums">{checks.passed}<span className="text-base font-normal text-muted-foreground"> / {checkTotal} passed</span></p>
            <div className="mt-2 flex h-2 gap-px overflow-hidden rounded-full bg-secondary" aria-hidden>
              {checks.passed > 0 && <span className="h-full bg-success" style={{ width: `${(checks.passed / checkTotal) * 100}%` }} />}
              {checks.open > 0 && <span className="h-full bg-warning" style={{ width: `${(checks.open / checkTotal) * 100}%` }} />}
            </div>
            {checks.open > 0
              ? <p className="mt-1.5 text-xs text-warning">{checks.open} worth a look</p>
              : <p className="mt-1.5 flex items-center gap-1 text-xs text-success"><Check aria-hidden className="h-3.5 w-3.5" /> All passed</p>}
          </div>
        </Tile>
      )}

      <Tile title="Brand check" onOpen={() => onOpen('checks')} attention={flagged === 'brand'}>
        <p className={cn('text-sm font-medium', brand.wrong ? 'text-warning' : '')}>{brand.word}</p>
      </Tile>

      <Tile title="Posts" onOpen={() => onOpen('titles')}>
        {posts.total ? (
          <div>
            <p className="font-display text-2xl font-bold tabular-nums">{posts.posted}<span className="text-base font-normal text-muted-foreground"> / {posts.total} posted</span></p>
            <div className="mt-2 flex h-2 gap-px overflow-hidden rounded-full bg-secondary" aria-hidden>
              {posts.posted > 0 && <span className="h-full bg-success" style={{ width: `${(posts.posted / posts.total) * 100}%` }} />}
              {posts.scheduled > 0 && <span className="h-full bg-foreground/50" style={{ width: `${(posts.scheduled / posts.total) * 100}%` }} />}
              {posts.failed > 0 && <span className="h-full bg-destructive" style={{ width: `${(posts.failed / posts.total) * 100}%` }} />}
            </div>
            <p className="mt-1.5 text-xs text-muted-foreground">
              {[posts.scheduled ? `${posts.scheduled} waiting` : '', posts.failed ? `${posts.failed} failed` : ''].filter(Boolean).join(' · ')
                || (posts.posted === posts.total ? 'Live everywhere it was set to go' : 'Titles and hashtags')}
            </p>
          </div>
        ) : <p className="text-sm text-muted-foreground">Not posted anywhere yet</p>}
      </Tile>

      <Tile title="Length and versions" onOpen={() => onOpen(versions > 1 ? 'edit' : 'details')}>
        <p className="font-display text-2xl font-bold tabular-nums">
          {lengthSec !== null ? `${Math.floor(lengthSec / 60)}:${String(Math.round(lengthSec % 60)).padStart(2, '0')}` : '–'}
          <span className="text-base font-normal text-muted-foreground"> · {versions} {versions === 1 ? 'version' : 'versions'}</span>
        </p>
      </Tile>
    </div>
  );
}
