'use client';

import React, { useEffect, useRef, useState } from 'react';
import Link from 'next/link';
import { Button } from '@/components/ui/button';
import { Dialog } from '@/components/ui/dialog';
import { Progress } from '@/components/ui/progress';
import { Skeleton } from '@/components/ui/skeleton';
import { StyleField } from '@/components/styles/StylePicker';
import { PartField, WantedFields } from '@/components/RunOptions';
import { RunCost } from '@/components/RunCost';
import { length } from '@/components/replay-length';
import type { Segment } from '@/lib/replay-preview';
import { fileTitle, UPLOAD_RIGHTS_NOTE, videoFrames, type StartedUpload, type UploadChoices } from '@/lib/upload-recording';

/**
 * A chosen file. It is already on its way while the part, the style and what to look for are picked here, so the wait
 * for the upload is mostly over by the time "Get clips" is pressed. Nothing is used from the month before that press,
 * and Cancel takes the file back out of storage.
 */
export function UploadSetup({ file, upload, initial, progress, styleId, onStyle, error, overLimit, upgradeTo, busy, onStart, onCancel }: {
  file: File;
  /** The upload once the server took it; null for the moment before. */
  upload: StartedUpload | null;
  /** What was picked before the server turned it down. */
  initial?: UploadChoices;
  progress: number;
  styleId: string;
  onStyle: (id: string) => void;
  error: string;
  overLimit: boolean;
  upgradeTo: string;
  busy: boolean;
  onStart: (choices: UploadChoices, thumbnailUrl: string | null) => void;
  onCancel: () => void;
}) {
  const [segment, setSegment] = useState<Segment | null>(initial?.segment ?? null);
  const [wanted, setWanted] = useState(initial?.wanted ?? '');
  const [language, setLanguage] = useState(initial?.language ?? 'auto');
  const [frames, setFrames] = useState<string[]>([]);
  const [src, setSrc] = useState('');

  // The file plays from this computer: there is nothing to wait for before watching it.
  useEffect(() => {
    const url = URL.createObjectURL(file);
    setSrc(url);
    return () => URL.revokeObjectURL(url);
  }, [file]);
  useEffect(() => {
    let here = true;
    setFrames([]);
    void videoFrames(file, 6, (frame) => { if (here) setFrames((all) => [...all, frame]); }, () => here);
    return () => { here = false; };
  }, [file]);
  // A video longer than the plan takes starts on the first part that fits.
  const suggested = useRef(Boolean(initial));
  useEffect(() => {
    if (!upload || suggested.current) return;
    suggested.current = true;
    setSegment(upload.plan.suggestedSegment);
  }, [upload]);

  const plan = upload?.plan;
  const durationSec = upload?.durationSec ?? 0;
  const lengthSec = segment ? segment.endSec - segment.startSec : durationSec;
  const sent = progress >= 100;
  return (
    <Dialog open onClose={onCancel} title={fileTitle(file.name)} className="max-w-2xl"
      footer={(
        <>
          {/* Beside the button, so a refusal is seen wherever the dialog is scrolled to. */}
          {error && (
            <p role="alert" className="basis-full text-sm text-destructive">
              {error}{overLimit && <> <Link href={upgradeTo} className="whitespace-nowrap font-medium text-primary underline underline-offset-2">Upgrade</Link></>}
            </p>
          )}
          <div className="min-w-0 grow basis-64 sm:mr-6">
            {plan ? <RunCost plan={plan} lengthSec={lengthSec} blocked={false} upgradeTo={upgradeTo} /> : <Skeleton className="h-14 w-full rounded-md" />}
          </div>
          <Button variant="ghost" onClick={onCancel} disabled={busy}>Cancel</Button>
          <Button onClick={() => onStart({ segment, wanted, language, styleId }, frames[0] ?? null)} disabled={!plan} pending={busy}>
            {busy ? 'Starting…' : 'Get clips'}
          </Button>
        </>
      )}>
      <div className="space-y-6">
        <div className="space-y-2">
          <video src={src || undefined} controls playsInline preload="metadata" className="aspect-video max-h-[30dvh] w-full rounded-lg bg-black" aria-label="Your video" />
          <div className="flex items-center gap-3 text-xs text-muted-foreground">
            <Progress className="h-1 flex-1" value={upload ? progress : null} label="Upload" barClassName="duration-300" />
            <span className="shrink-0 tabular-nums">{sent ? 'Uploaded' : `Uploading ${progress}%`}{durationSec > 0 && ` · ${length(durationSec)}`}</span>
          </div>
        </div>
        {plan ? <PartField plan={plan} durationSec={durationSec} segment={segment} onChange={setSegment} frames={frames} upgradeTo={upgradeTo} />
          : <Skeleton className="h-28 w-full rounded-md" />}
        <WantedFields wanted={wanted} onWanted={setWanted} language={language} onLanguage={setLanguage} />
        <StyleField value={styleId} onChange={onStyle} disabled={busy} />
        <p className="text-xs text-muted-foreground">{UPLOAD_RIGHTS_NOTE}</p>
      </div>
    </Dialog>
  );
}
