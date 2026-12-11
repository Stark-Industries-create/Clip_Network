'use client';

import React from 'react';
import Link from 'next/link';
import { usePathname } from 'next/navigation';
import {
  Bell, Building2, Palette, CreditCard, Gauge, Gift, ImageIcon, KeyRound, Scissors, User, Users, type LucideIcon,
} from 'lucide-react';

type Tab = { href: string; label: string; icon: LucideIcon };

/**
 * Grouped by how often people come back to them: the workspace and its shared things first, then the
 * person's own account, then the plan, then the rarely touched advanced settings.
 */
const GROUPS: ReadonlyArray<{ label: string; tabs: ReadonlyArray<Tab> }> = [
  {
    label: 'Workspace',
    tabs: [
      { href: '/settings/workspace', label: 'Workspace', icon: Building2 },
      { href: '/settings/styles', label: 'Editing styles', icon: Palette },
      { href: '/settings/team', label: 'Team', icon: Users },
      { href: '/settings/media', label: 'Media library', icon: ImageIcon },
    ],
  },
  {
    label: 'You',
    tabs: [
      { href: '/settings/profile', label: 'Profile', icon: User },
      { href: '/settings/notifications', label: 'Notifications', icon: Bell },
    ],
  },
  {
    label: 'Plan',
    tabs: [
      { href: '/settings/billing', label: 'Plan & billing', icon: CreditCard },
      { href: '/settings/usage', label: 'Usage', icon: Gauge },
      { href: '/settings/invite', label: 'Invite creators', icon: Gift },
    ],
  },
  {
    label: 'Advanced',
    tabs: [
      { href: '/settings/clips', label: 'Clip choice', icon: Scissors },
      { href: '/settings/api-keys', label: 'API keys', icon: KeyRound },
    ],
  },
];

/** One tab row shared by every settings page, styled like the active sidebar item. Scrolls sideways on phones. */
export function SettingsTabs() {
  const pathname = usePathname() ?? '';
  return (
    <nav aria-label="Settings" className="-mx-1 mb-5 overflow-x-auto border-b border-border px-1 pb-2.5">
      <ul className="flex w-max items-center gap-1">
        {GROUPS.map((group, index) => (
          <React.Fragment key={group.label}>
            {index > 0 && <li aria-hidden className="mx-1.5 h-5 w-px shrink-0 bg-border" />}
            {group.tabs.map((tab) => {
              const active = pathname === tab.href || pathname.startsWith(`${tab.href}/`);
              const Icon = tab.icon;
              return (
                <li key={tab.href} className="shrink-0">
                  <Link
                    href={tab.href}
                    aria-current={active ? 'page' : undefined}
                    className={`relative inline-flex items-center gap-1.5 whitespace-nowrap rounded-lg px-2.5 py-1.5 text-[13px] transition-colors duration-150 ease-out motion-reduce:transition-none focus-visible:outline-hidden focus-visible:ring-2 focus-visible:ring-ring ${
                      active
                        ? 'bg-secondary font-medium text-foreground'
                        : 'text-muted-foreground hover:bg-secondary/60 hover:text-foreground'
                    }`}
                  >
                    <Icon aria-hidden className={`h-3.5 w-3.5 ${active ? 'text-primary' : ''}`} />
                    {tab.label}
                    {active && (
                      <span aria-hidden className="absolute inset-x-2.5 bottom-0.5 h-[2px] rounded-full bg-primary" />
                    )}
                  </Link>
                </li>
              );
            })}
          </React.Fragment>
        ))}
      </ul>
    </nav>
  );
}
