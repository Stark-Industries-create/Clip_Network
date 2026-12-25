import Link from 'next/link';
import { clipsForRun } from '@clip-network/shared';
import { Progress } from '@/components/ui/progress';
import type { RunPlan } from '@/lib/replay-preview';
import { length } from './replay-length';

/**
 * What a run costs, before it starts: the time it uses, what is left after it, and the clips it can make. It follows
 * the part being chosen, so a shorter part visibly costs less. Nothing here is charged until the button is pressed.
 */
export function RunCost({ plan, lengthSec, blocked, upgradeTo }: {
  plan: RunPlan;
  /** Seconds this run checks: the chosen part, else the whole video. 0 when the length is not known. */
  lengthSec: number;
  /** The plan has no room for this run. */
  blocked: boolean;
  upgradeTo: string;
}) {
  const { clipsLeft } = plan;
  const free = plan.alreadyCharged === true;
  const left = plan.secondsLeft;
  const { most } = clipsForRun(lengthSec, plan.clipsPerRun ?? null, clipsLeft);
  const counted = !blocked && lengthSec > 0;
  return (
    <div className="space-y-2 text-sm">
      {counted ? (
        <>
          <p className="flex items-baseline justify-between gap-3">
            <span className="font-medium">{free ? 'Uses no more time' : <>Uses <span className="tabular-nums">{length(lengthSec)}</span></>}</span>
            {most > 0 && <span className="text-muted-foreground">Up to {most} {most === 1 ? 'clip' : 'clips'}</span>}
          </p>
          {!free && left !== undefined && left > 0 && (
            <Progress className="h-1" value={Math.min(100, (lengthSec / left) * 100)} label="Share of the time you have left this month" />
          )}
          <p className="text-muted-foreground">
            {free ? 'This month already counted this video.' : left !== undefined
              ? <><span className="tabular-nums">{left - lengthSec < 60 ? 'Nothing' : length(left - lengthSec)}</span> left this month after it.</> : 'It comes off your monthly hours.'}{' '}
            {clipsLeft} {clipsLeft === 1 ? 'clip' : 'clips'} left.
          </p>
        </>
      ) : (
        <p className={blocked ? 'text-warning' : 'text-muted-foreground'}>
          {plan.message}{!blocked && <> {clipsLeft} {clipsLeft === 1 ? 'clip' : 'clips'} left this month.</>}
          {blocked && <> <Link href={upgradeTo} className="whitespace-nowrap font-medium text-primary underline underline-offset-2">Upgrade</Link></>}
        </p>
      )}
    </div>
  );
}
