'use client';

import React from 'react';
import Link from 'next/link';
import { usePathname } from 'next/navigation';

const TABS: ReadonlyArray<{ href: string; label: string }> = [
  { href: '/settings/workspace', label: 'Workspace' },
  { href: '/settings/team', label: 'Team' },
  { href: '/settings/profile', label: 'Profile' },
  { href: '/settings/notifications', label: 'Notifications' },
  { href: '/settings/billing', label: 'Billing & plans' },
  { href: '/settings/usage', label: 'Usage' },
  { href: '/settings/api-keys', label: 'API keys' },
  { href: '/settings/clips', label: 'Clip choice' },
  { href: '/settings/styles', label: 'Editing styles' },
  { href: '/settings/media', label: 'Media library' },
];

/** One tab row shared by every settings page, styled like the active sidebar item. */
export function SettingsTabs() {
  const pathname = usePathname() ?? '';
  return (
    <nav aria-label="Settings" className="mb-6 border-b border-border pb-3">
      <ul className="flex flex-wrap gap-1">
        {TABS.map((tab) => {
          const active = pathname === tab.href || pathname.startsWith(`${tab.href}/`);
          return (
            <li key={tab.href}>
              <Link
                href={tab.href}
                aria-current={active ? 'page' : undefined}
                className={`relative inline-flex items-center rounded-lg px-3 py-1.5 text-[13px] transition-colors focus-visible:outline-hidden focus-visible:ring-2 focus-visible:ring-ring ${
                  active
                    ? 'bg-secondary font-medium text-foreground'
                    : 'text-muted-foreground hover:bg-secondary/60 hover:text-foreground'
                }`}
              >
                {tab.label}
                {active && (
                  <span aria-hidden className="absolute inset-x-3 bottom-0.5 h-[2px] rounded-full bg-primary" />
                )}
              </Link>
            </li>
          );
        })}
      </ul>
    </nav>
  );
}
