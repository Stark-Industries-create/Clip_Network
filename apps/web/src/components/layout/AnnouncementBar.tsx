'use client';

import React, { useEffect, useMemo, useRef, useState } from 'react';
import Link from 'next/link';
import { Crown, Megaphone, X } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { planNotice, type PlanNotice } from '@/lib/plan-notice';
import { openPlans } from '@/lib/plan-picker';
import { useAuth } from '@/components/providers/AuthProvider';
import { announcementPlacement, loadPlacements, trackPlacement, type Placements } from '@/lib/marketing';

/**
 * The in-app message staff write under admin, Marketing, In-app messages: one line above the page with at most one
 * button and a close. It shows on every page until the person clicks it or closes it, on any device. Each sighting,
 * click and close is recorded once, which is the message's funnel in admin.
 */
export function AnnouncementBar() {
  const { token, workspace, plans } = useAuth();
  const [planLine, closePlanLine] = useOpenPlanNotice(useMemo(() => planNotice(workspace, plans), [workspace, plans]));
  const [message, setMessage] = useState<Placements['announcement']>(null);
  const [closed, setClosed] = useState(false);
  const recorded = useRef<string | null>(null);

  useEffect(() => {
    if (!token) return;
    let live = true;
    void loadPlacements(token).then((data) => { if (live) setMessage(data?.announcement ?? null); });
    return () => { live = false; };
  }, [token]);

  useEffect(() => {
    // News about the plan goes first, so the message has not been seen yet; a reminder waits for the message.
    if (!message || (planLine && !planLine.reminder) || recorded.current === message.id) return;
    recorded.current = message.id;
    trackPlacement(token, announcementPlacement(message.id), 'SEEN');
  }, [message, planLine, token]);

  if (planLine && (!planLine.reminder || !message || closed)) {
    return <PlanLine notice={planLine} onClose={closePlanLine} />;
  }
  if (!message || closed) return null;
  const placement = announcementPlacement(message.id);

  function close() {
    setClosed(true);
    trackPlacement(token, placement, 'DISMISSED');
  }

  return (
    <NoticeBar message={message.message} onClose={close} action={message.actionLabel && message.actionPath
      ? { label: message.actionLabel, href: message.actionPath, onClick: () => { setClosed(true); trackPlacement(token, placement, 'CLICKED'); } } : null} />
  );
}

/** The line about the plan (lib/plan-notice.ts), until it is closed. It stays closed in this browser until there is a new one. */
function useOpenPlanNotice(notice: PlanNotice | null): [PlanNotice | null, () => void] {
  const key = notice && `clipnetwork.planNotice.${notice.id}`;
  const [openKey, setOpenKey] = useState<string | null>(null);
  useEffect(() => {
    let closed = false;
    try { closed = Boolean(key) && window.localStorage.getItem(key!) === 'closed'; } catch { /* shown */ }
    setOpenKey(closed ? null : key);
  }, [key]);
  return [openKey === key ? notice : null, () => {
    setOpenKey(null);
    try { if (key) window.localStorage.setItem(key, 'closed'); } catch { /* it shows again next time */ }
  }];
}

/** One small centred line about the plan. Its button opens the plans over the page. */
function PlanLine({ notice, onClose }: { notice: PlanNotice; onClose: () => void }) {
  return (
    <div role="status" className="mx-auto mb-5 flex w-fit max-w-full items-center gap-2 text-sm">
      <Crown aria-hidden className="h-4 w-4 shrink-0 text-muted-foreground" />
      <p className="min-w-0 text-pretty text-muted-foreground">
        {notice.message}{' '}
        <Link href={notice.href} className="whitespace-nowrap font-medium text-foreground underline underline-offset-4"
          onClick={() => { if (notice.detail) openPlans({ reason: notice.detail }); if (notice.reminder) onClose(); }}>{notice.actionLabel}</Link>
      </p>
      <Button type="button" variant="ghost" size="icon" onClick={onClose} aria-label="Close this message" className="h-8 w-8 shrink-0 text-muted-foreground">
        <X aria-hidden className="h-4 w-4" />
      </Button>
    </div>
  );
}

function NoticeBar({ message, action, onClose }: {
  message: string; action: { label: string; href: string; onClick?: () => void } | null; onClose: () => void;
}) {
  return (
    <div role="status" className="mx-auto mb-5 flex w-full max-w-3xl flex-wrap items-center gap-x-3 gap-y-2 rounded-lg border border-border bg-card py-2 pl-4 pr-2 text-sm sm:flex-nowrap">
      <Megaphone aria-hidden className="hidden h-4 w-4 shrink-0 text-muted-foreground sm:block" />
      <p className="min-w-0 flex-1 basis-3/4 text-pretty sm:basis-0">{message}</p>
      {action && (
        <Button asChild size="sm" variant="secondary" className="order-last shrink-0 sm:order-none">
          <Link href={action.href} onClick={action.onClick} {...(/^https:/i.test(action.href) ? { target: '_blank', rel: 'noopener noreferrer' } : {})}>{action.label}</Link>
        </Button>
      )}
      <Button type="button" variant="ghost" size="icon" onClick={onClose} aria-label="Close this message" className="h-8 w-8 shrink-0 text-muted-foreground">
        <X aria-hidden className="h-4 w-4" />
      </Button>
    </div>
  );
}
