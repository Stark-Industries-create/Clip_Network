'use client';

import React from 'react';
import Link from 'next/link';
import { usePathname } from 'next/navigation';
import { CalendarDays, Link2, Megaphone, type LucideIcon } from 'lucide-react';

type Tab = { href: string; label: string; icon: LucideIcon };

/** Everything about sending clips out, under the rail's single Publish entry. */
const TABS: ReadonlyArray<Tab> = [
  { href: '/calendar', label: 'Calendar', icon: CalendarDays },
  { href: '/social-accounts', label: 'Accounts', icon: Link2 },
  { href: '/campaigns', label: 'Campaigns', icon: Megaphone },
];

/** The tab row at the top of each Publish page, styled like the settings tabs. Scrolls sideways on phones. */
export function PublishTabs() {
  const pathname = usePathname() ?? '';
  return (
    <nav aria-label="Publish" className="-mx-1 mb-5 overflow-x-auto border-b border-border px-1 pb-2.5">
      <ul className="flex w-max items-center gap-1">
        {TABS.map(({ href, label, icon: Icon }) => {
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
                {label}
                {active && <span aria-hidden className="absolute inset-x-2.5 bottom-0.5 h-[2px] rounded-full bg-foreground" />}
              </Link>
            </li>
          );
        })}
      </ul>
    </nav>
  );
}
