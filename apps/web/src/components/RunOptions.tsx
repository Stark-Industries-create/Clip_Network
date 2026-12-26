'use client';

import React from 'react';
import Link from 'next/link';
import { useNextPlan } from '@/components/PlanLimit';
import { SPOKEN_LANGUAGE_CHOICES } from '@clip-network/shared';
import { Input } from '@/components/ui/input';
import { Select } from '@/components/ui/select';
import { MIN_PART_SEC, type RunPlan, type Segment } from '@/lib/replay-preview';
import { PartTimeline } from './PartTimeline';
import { length } from './replay-length';

/** Parts move in quarter minutes: fine enough to skip an intro, coarse enough to drag. */
const PART_STEP_SEC = 15;

/** Which part of the video to clip. Left out when the video is too short to leave anything out. */
export function PartField({ plan, durationSec, segment, onChange, frames, upgradeTo }: {
  plan: RunPlan; durationSec: number;
  /** The chosen part; null is the whole video. */
  segment: Segment | null;
  onChange: (segment: Segment | null) => void;
  frames?: string[]; upgradeTo: string;
}) {
  // The plan picked a part because the whole video does not fit; otherwise a part is the person's own choice.
  const planLimited = Boolean(plan.suggestedSegment);
  const next = useNextPlan();
  if (durationSec <= 0 || !(planLimited || (plan.verdict === 'OK' && durationSec >= 2 * MIN_PART_SEC))) return null;
  // The whole video is sent without a part, so the server clips it to its very end.
  const choose = (part: Segment) => onChange(!planLimited && part.startSec === 0 && part.endSec >= durationSec ? null : part);
  return (
    <div className="space-y-2">
      <PartTimeline part={segment ?? { startSec: 0, endSec: durationSec }} duration={durationSec} min={MIN_PART_SEC}
        max={Math.min(plan.maxSegmentSec || durationSec, durationSec)} step={PART_STEP_SEC} onChange={choose} frames={frames} />
      <p className="text-xs text-muted-foreground">
        {planLimited ? <>You can clip {length(plan.maxSegmentSec)} of it {plan.secondsLeft !== undefined && plan.maxSegmentSec >= plan.secondsLeft ? 'with the time left this month' : 'at a time'}.{' '}
          {next && <>{durationSec <= next.maxRecordingHours * 3600 ? `${next.name} clips all ${length(durationSec)} in one go.` : `${next.name} clips up to ${next.maxRecordingHours} hours in one go.`}{' '}</>}
          <Link href={upgradeTo} className="whitespace-nowrap font-medium text-foreground underline underline-offset-2">{next ? `Get ${next.name}` : 'Open billing'}</Link></>
          : plan.alreadyCharged ? 'Drag the ends to clip only a part.' : 'Drag the ends to clip only a part. A shorter part uses less of your month.'}
      </p>
    </div>
  );
}

/** What to look for, in the person's words, and the language spoken. */
export function WantedFields({ wanted, onWanted, language, onLanguage }: {
  wanted: string; onWanted: (value: string) => void; language: string; onLanguage: (value: string) => void;
}) {
  return (
    <div className="grid gap-4 sm:grid-cols-[minmax(0,1fr)_12rem]">
      <label className="block space-y-1.5 text-sm">
        <span className="font-medium">What to find <span className="font-normal text-muted-foreground">(optional)</span></span>
        <Input value={wanted} maxLength={300} onChange={(event) => onWanted(event.target.value)} className="h-10 text-sm" placeholder="The funniest moments" />
      </label>
      <label className="block space-y-1.5 text-sm">
        <span className="font-medium">Spoken language</span>
        <Select value={language} onChange={(event) => onLanguage(event.target.value)} className="h-10">
          {SPOKEN_LANGUAGE_CHOICES.map((choice) => <option key={choice.code} value={choice.code}>{choice.label}</option>)}
        </Select>
      </label>
    </div>
  );
}
