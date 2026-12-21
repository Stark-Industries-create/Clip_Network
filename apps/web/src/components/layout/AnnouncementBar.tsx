'use client';

import React, { useEffect, useRef, useState } from 'react';
import Link from 'next/link';
import { Megaphone, X } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { useAuth } from '@/components/providers/AuthProvider';
import { announcementPlacement, loadPlacements, trackPlacement, type Placements } from '@/lib/marketing';

/**
 * The in-app message staff write under admin, Marketing, In-app messages: one line above the page with at most one
 * button and a close. It shows on every page until the person clicks it or closes it, on any device. Each sighting,
 * click and close is recorded once, which is the message's funnel in admin.
 */
export function AnnouncementBar() {
  const { token } = useAuth();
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
    if (!message || recorded.current === message.id) return;
    recorded.current = message.id;
    trackPlacement(token, announcementPlacement(message.id), 'SEEN');
  }, [message, token]);

  if (!message || closed) return null;
  const placement = announcementPlacement(message.id);

  function close() {
    setClosed(true);
    trackPlacement(token, placement, 'DISMISSED');
  }

  return (
    <div role="status" className="mx-auto mb-5 flex w-full max-w-3xl items-center gap-3 rounded-lg border border-border bg-card py-2 pl-4 pr-2 text-sm">
      <Megaphone aria-hidden className="h-4 w-4 shrink-0 text-muted-foreground" />
      <p className="min-w-0 flex-1 text-pretty">{message.message}</p>
      {message.actionLabel && message.actionPath && (
        <Button asChild size="sm" variant="secondary" className="shrink-0">
          <Link href={message.actionPath} onClick={() => { setClosed(true); trackPlacement(token, placement, 'CLICKED'); }}>
            {message.actionLabel}
          </Link>
        </Button>
      )}
      <button type="button" onClick={close} aria-label="Close this message"
        className="inline-flex h-8 w-8 shrink-0 items-center justify-center rounded-md text-muted-foreground outline-none hover:bg-secondary hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring">
        <X aria-hidden className="h-4 w-4" />
      </button>
    </div>
  );
}
