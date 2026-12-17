import React from 'react';
import Link from 'next/link';
import { AlertTriangle, Check, ChevronDown } from 'lucide-react';
import { cn } from '@/lib/utils';
import { clock, scoreTone } from '@/lib/clip-scores';
import { Button } from '@/components/ui/button';
import { revealFold } from './detail/Fold';
import { summarizeEditChecks, type CheckFixes, type EditCheck } from './edit-check';
import { FACTOR_LABELS, SOURCE_LABELS, TIER_LABELS, viralSummary, type ViralScore } from './viral-score';
import { momentReasons, riskBand, type RetentionRisk } from './retention-risk';
import { BEAT_LABELS, beatSpan, type StoryBeat } from './story-beats';

/**
 * The story's beats under the risk bars, on the same timeline, so a risky stretch reads against what is being
 * said there. A beat jumps the player to its start when the page offers it.
 */
function StoryBeatRow({ beats, totalSec, onSeek }: { beats: StoryBeat[]; totalSec: number; onSeek?: ((sec: number) => void) | undefined }) {
  return (
    <ol className="relative h-11" aria-label="Story beats">
      {beats.map((beat) => {
        const { left, width } = beatSpan(beat, totalSec);
        const name = `${BEAT_LABELS[beat.kind]}, ${clock(beat.startSec)} to ${clock(beat.endSec)}: ${beat.text}`;
        const tone = beat.kind === 'PEAK' ? 'border-foreground/40 bg-foreground/10 text-foreground' : 'border-border bg-muted/40 text-muted-foreground';
        const className = cn('absolute inset-y-0 flex min-w-0 items-center overflow-hidden rounded-[3px] border px-1.5 text-xs', tone);
        return (
          <li key={beat.kind} className="contents">
            {onSeek ? (
              <button type="button" onClick={() => onSeek(beat.startSec)} title={beat.text} aria-label={`Play from ${name}`}
                className={cn(className, 'hover:border-foreground/60 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring')}
                style={{ left: `${left}%`, width: `${width}%` }}>
                <span className="truncate">{BEAT_LABELS[beat.kind]}</span>
              </button>
            ) : (
              <span title={beat.text} aria-label={name} className={className} style={{ left: `${left}%`, width: `${width}%` }}>
                <span className="truncate">{BEAT_LABELS[beat.kind]}</span>
              </span>
            )}
          </li>
        );
      })}
    </ol>
  );
}

const BAR_TONE = { HIGH: 'bg-destructive', MEDIUM: 'bg-warning', LOW: 'bg-muted-foreground/30' } as const;

/**
 * Where viewers may swipe away: one bar per second, taller where the risk is higher, and the risky stretches
 * listed with their time. A time jumps the player there when the page offers it. Estimated from the edit.
 */
function RetentionRiskMap({ risk, beats, onSeek }: { risk: RetentionRisk; beats: StoryBeat[] | null; onSeek?: ((sec: number) => void) | undefined }) {
  const high = risk.moments.filter((moment) => moment.level === 'HIGH').length;
  const label = risk.moments.length
    ? `${risk.moments.length} risky ${risk.moments.length === 1 ? 'stretch' : 'stretches'}${high ? `, ${high} high` : ''}`
    : 'No risky stretches';
  return (
    <div className="space-y-2 border-b border-border px-5 py-4">
      <div className="flex items-baseline justify-between gap-4">
        <p className="text-sm font-medium">Swipe risk</p>
        <p className="text-xs text-muted-foreground">Estimated · {label}</p>
      </div>
      <div className="flex h-8 items-end gap-px" role="img" aria-label={`Swipe risk across the clip: ${label}`}>
        {risk.bins.map((value, index) => (
          <span key={index} className={cn('min-w-0 flex-1 rounded-[1px]', BAR_TONE[riskBand(value)])}
            style={{ height: `${Math.max(8, value)}%` }} />
        ))}
      </div>
      {beats && <StoryBeatRow beats={beats} totalSec={risk.bins.length * risk.binSec} onSeek={onSeek} />}
      <div className="flex justify-between font-mono text-xs text-muted-foreground" aria-hidden="true">
        <span>0:00</span><span>{clock(risk.bins.length * risk.binSec)}</span>
      </div>
      {risk.moments.length > 0 && (
        <ul className="space-y-1" aria-label="Risky stretches">
          {risk.moments.map((moment) => {
            const time = `${clock(moment.startSec)}–${clock(moment.endSec)}`;
            return (
              <li key={moment.startSec} className="flex gap-2 text-[13px] leading-relaxed">
                {onSeek ? (
                  <button type="button" onClick={() => onSeek(moment.startSec)}
                    className="-my-2.5 inline-flex min-h-11 w-20 shrink-0 items-center font-mono text-xs text-foreground underline underline-offset-4 hover:no-underline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring"
                    aria-label={`Play from ${clock(moment.startSec)}`}>{time}</button>
                ) : <span className="w-20 shrink-0 font-mono text-xs leading-[1.6rem] text-muted-foreground">{time}</span>}
                <span className="min-w-0 [overflow-wrap:anywhere]">
                  <span className={cn('font-medium', moment.level === 'HIGH' ? 'text-destructive' : 'text-warning')}>{moment.level === 'HIGH' ? 'High' : 'Medium'}</span>
                  <span className="text-muted-foreground"> · {momentReasons(moment)}</span>
                </span>
              </li>
            );
          })}
        </ul>
      )}
    </div>
  );
}

/**
 * Viral potential: the advisory number, what share of it was measured, then where the clip is weak
 * (with the time to look at) and every factor behind it, missing ones said plainly rather than filled in.
 */
function ViralPotential({ score }: { score: ViralScore }) {
  return (
    <div className="space-y-3 border-b border-border px-5 py-4">
      <div className="flex items-end justify-between gap-4">
        <div className="min-w-0">
          <p className="text-sm font-medium">Viral potential</p>
          <p className="text-xs text-muted-foreground">Advisory · {viralSummary(score)}</p>
        </div>
        {score.total !== null ? (
          <p className="shrink-0 text-right">
            {/* A low-confidence number stays quiet: it rests on too little to read as a verdict. */}
            <span className={cn('font-mono text-sm font-semibold tabular-nums', score.confidence === 'LOW' ? 'text-muted-foreground' : scoreTone(score.total))}>{score.total}</span>
            {score.tier && score.confidence !== 'LOW' && <span className="block text-xs text-muted-foreground">{TIER_LABELS[score.tier]}</span>}
          </p>
        ) : null}
      </div>
      {score.total === null && (
        <p className="text-[13px] leading-relaxed text-muted-foreground">
          Too little measured for a score yet. It needs the moment analysis or published viewing data.
        </p>
      )}
      {score.weaknesses.length > 0 && (
        <ul className="space-y-1.5" aria-label="Weak spots">
          {score.weaknesses.map((weak, index) => (
            <li key={`${weak.factor}-${index}`} className="flex gap-2 text-[13px] leading-relaxed">
              <span className="w-10 shrink-0 font-mono text-xs leading-[1.6rem] text-muted-foreground">
                {weak.atSec !== undefined ? clock(weak.atSec) : ''}
              </span>
              <span className="min-w-0 [overflow-wrap:anywhere]">
                <span className="font-medium">{FACTOR_LABELS[weak.factor]}</span>
                <span className="text-muted-foreground"> · {weak.detail}</span>
              </span>
            </li>
          ))}
        </ul>
      )}
      <details className="text-xs">
        <summary className="inline-flex min-h-11 cursor-pointer items-center text-muted-foreground hover:text-foreground focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring">
          Every factor
        </summary>
        <ul className="mt-1 divide-y divide-border">
          {score.factors.map((factor) => (
            <li key={factor.id} className="grid grid-cols-[1fr_auto] gap-x-3 gap-y-0.5 py-2">
              <span className="font-medium">{FACTOR_LABELS[factor.id]} <span className="font-normal text-muted-foreground">· weight {factor.weight}</span></span>
              <span className={cn('text-right font-mono tabular-nums', factor.score === null ? 'text-muted-foreground' : scoreTone(factor.score))}>
                {factor.score ?? '·'}
              </span>
              <span className="col-span-2 leading-relaxed text-muted-foreground [overflow-wrap:anywhere]">
                <span className={cn(factor.source === 'MISSING' && 'text-foreground')}>{SOURCE_LABELS[factor.source]}</span> · {factor.evidence}
              </span>
            </li>
          ))}
        </ul>
        <p className="mt-2 leading-relaxed text-muted-foreground">
          A starting estimate, not a forecast of views. Missing factors are left out of the total, not counted as passed.
        </p>
      </details>
    </div>
  );
}

/**
 * What the last render's edit plan shows about the clip: how soon the first word lands, whether the subject fills
 * the frame, how often the picture changes, how it ends and how many words each caption shows. Things to look at
 * come first and stand out; passed checks stay quiet. It describes the edit and does not hold the clip back.
 */
export function EditCheckPanel({ clipId, checks, canEdit, viral = null, risk = null, beats = null, onSeek, fixes = null, onFix, fixing = false, styleTarget }: {
  /** Id of the edit style chooser on the same page, so a check that needs a style can jump straight to it. */
  styleTarget?: string | undefined;
  clipId: string; checks: EditCheck[]; canEdit: boolean; viral?: ViralScore | null;
  risk?: RetentionRisk | null; beats?: StoryBeat[] | null; onSeek?: (sec: number) => void;
  /** What one click fixes; the button shows only with an `onFix` and something to fix. */
  fixes?: CheckFixes | null; onFix?: () => void; fixing?: boolean;
}) {
  const { ordered, missing, open } = summarizeEditChecks(checks);
  // What a fix would change shows to editors; the button only when there is something to fix.
  const plan = canEdit ? fixes : null;
  const fixable = plan?.fixes.length && onFix ? plan : null;
  const fixOf = (id: EditCheck['id']) => fixable?.fixes.find((fix) => fix.id === id)?.change;
  const skipOf = (id: EditCheck['id']) => plan?.skipped.find((skip) => skip.id === id)?.reason;
  return (
    <div>
      {ordered.length > 0 && <ul className="divide-y divide-border">
        {ordered.map((check) => (
          <li key={check.id} className={cn('flex gap-3 px-5 py-3', !check.ok && 'border-l-2 border-l-warning bg-warning/5')}>
            {check.ok
              ? <Check className="mt-0.5 h-4 w-4 shrink-0 text-muted-foreground" aria-hidden="true" />
              : <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0 text-warning" aria-hidden="true" />}
            <div className="min-w-0 space-y-0.5">
              <p className={cn('text-sm font-medium', check.ok ? 'text-muted-foreground' : 'text-foreground')}>
                {check.label}<span className="sr-only">{check.ok ? ': passed' : ': worth a look'}</span>
              </p>
              <p className="text-[13px] leading-relaxed text-muted-foreground [overflow-wrap:anywhere]">{check.detail}</p>
              {!check.ok && fixOf(check.id) && (
                <p className="text-[13px] leading-relaxed [overflow-wrap:anywhere]"><span className="font-medium">Fix</span> · {fixOf(check.id)}</p>
              )}
              {!check.ok && !fixOf(check.id) && skipOf(check.id) && (
                <p className="text-[13px] leading-relaxed text-muted-foreground [overflow-wrap:anywhere]"><span className="font-medium text-foreground">Needs you</span> · {skipOf(check.id)}</p>
              )}
              {!check.ok && !fixOf(check.id) && styleTarget && canEdit && skipOf(check.id)?.endsWith('Pick an editing style.') && (
                // The chooser is a few panels down: one click takes the reader to the fix instead of hunting for it.
                <Button size="sm" variant="outline" className="mt-1.5" onClick={() => revealFold(styleTarget, true)}>Pick an edit style</Button>
              )}
            </div>
          </li>
        ))}
      </ul>}
      {missing.length > 0 && (
        <p className="border-t border-border px-5 py-3 text-[13px] leading-relaxed text-muted-foreground">
          {ordered.length ? (
            <><span className="font-medium text-foreground">Unchecked</span> · {missing.join(' · ')}</>
          ) : 'No measurements available. Watch the clip before approving.'}
        </p>
      )}
      <div className="flex flex-wrap items-center justify-between gap-x-4 gap-y-1 border-t border-border px-5 py-2">
        <p className="text-xs leading-relaxed text-muted-foreground">
          {fixable ? <span id="fix-checks-note">Fixing makes a new version. This one stays in the history.</span>
            : open > 0 && !canEdit ? 'Ask an editor to review the flagged items.' : 'Based on the edit plan. Check the story during playback.'}
        </p>
        {fixable && (
          <Button size="sm" variant="outline" onClick={onFix} disabled={fixing} aria-describedby="fix-checks-note">
            {fixing ? 'Making the new version…' : `Fix ${fixable.fixes.length === 1 ? 'this' : `these ${fixable.fixes.length}`}`}
          </Button>
        )}
        {open > 0 && canEdit && (
          <Link href={`/clips/${clipId}/edit`} className="inline-flex min-h-11 items-center text-sm font-medium text-foreground underline underline-offset-4 hover:no-underline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring">
            Fix in the editor
          </Link>
        )}
      </div>
      {/* Estimates to read, not things to fix: they stay one press away from the checks. */}
      {(viral || risk) && (
        <details className="group/estimates border-t border-border">
          <summary className="flex min-h-11 cursor-pointer list-none items-center gap-2 px-5 text-sm text-muted-foreground outline-none hover:text-foreground focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring [&::-webkit-details-marker]:hidden">
            <ChevronDown aria-hidden className="h-4 w-4 -rotate-90 transition-transform group-open/estimates:rotate-0 motion-reduce:transition-none" />
            {viral && risk ? 'Viral potential and swipe risk' : viral ? 'Viral potential' : 'Swipe risk'}
          </summary>
          <div className="border-t border-border [&>*:last-child]:border-b-0">
            {viral && <ViralPotential score={viral} />}
            {risk && <RetentionRiskMap risk={risk} beats={beats} onSeek={onSeek} />}
          </div>
        </details>
      )}
    </div>
  );
}
