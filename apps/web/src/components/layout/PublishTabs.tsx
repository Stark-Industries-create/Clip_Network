'use client';

import React from 'react';
import Link from 'next/link';
import { usePathname } from 'next/navigation';
import { CalendarDays, Film, Link2, Megaphone, MonitorPlay, type LucideIcon } from 'lucide-react';

type Tab = { href: string; label: string; icon: LucideIcon };

/** Everything about sending clips out, under the rail's single Publish entry. */
const TABS: ReadonlyArray<Tab> = [
  { href: '/calendar', label: 'Calendar', icon: CalendarDays },
  { href: '/social-accounts', label: 'Accounts', icon: Link2 },
  { href: '/campaigns', label: 'Campaigns', icon: Megaphone },
];

/** Clips and the recordings they come from, under the rail's single Clips entry. */
const CLIPS_TABS: ReadonlyArray<Tab> = [
  { href: '/clips', label: 'Clips', icon: Film },
  { href: '/sources', label: 'Recordings', icon: MonitorPlay },
];

/** The tab row at the top of each Publish page. */
export function PublishTabs() {
  return <SectionTabs label="Publish" tabs={TABS} />;
}

/** The tab row at the top of Clips and Recordings, so recordings are one click away from the clip list. */
export function ClipsTabs() {
  return <SectionTabs label="Clips and recordings" tabs={CLIPS_TABS} />;
}

/** A row of page tabs, styled like the settings tabs. Scrolls sideways on phones. */
function SectionTabs({ label, tabs }: { label: string; tabs: ReadonlyArray<Tab> }) {
  const pathname = usePathname() ?? '';
  return (
    <nav aria-label={label} className="-mx-1 mb-5 overflow-x-auto border-b border-border px-1 pb-2.5">
      <ul className="flex w-max items-center gap-1">
        {tabs.map(({ href, label: name, icon: Icon }) => {
          const active = pathname === href || pathname.startsWith(`${href}/`);
          return (
            <li key={href} className="shrink-0">
              <Link
                href={href}
                aria-current={active ? 'page' : undefined}
                className={`relative inline-flex items-center gap-1.5 whitespace-nowrap rounded-md px-2.5 py-1.5 text-[13px] transition-colors duration-150 ease-out motion-reduce:transition-none focus-visible:outline-hidden focus-visible:ring-2 focus-visible:ring-ring ${
                  active ? 'bg-secondary font-medium text-foreground' : 'text-muted-foreground hover:bg-secondary/60 hover:text-foreground'
                }`}
              >
                <Icon aria-hidden className="h-3.5 w-3.5" />
                {name}
                {active && <span aria-hidden className="absolute inset-x-2.5 bottom-0.5 h-[2px] rounded-full bg-foreground" />}
              </Link>
            </li>
          );
        })}
      </ul>
    </nav>
  );
}
