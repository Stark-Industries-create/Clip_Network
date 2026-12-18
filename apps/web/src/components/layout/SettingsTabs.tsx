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

function TabLink({ tab, active, vertical }: { tab: Tab; active: boolean; vertical: boolean }) {
  const Icon = tab.icon;
  return (
    <Link
      href={tab.href}
      aria-current={active ? 'page' : undefined}
      className={`relative flex min-h-9 items-center gap-2 whitespace-nowrap rounded-md px-2.5 text-[13px] transition-colors duration-150 ease-out motion-reduce:transition-none focus-visible:outline-hidden focus-visible:ring-2 focus-visible:ring-ring pointer-coarse:min-h-11 ${
        active ? 'bg-secondary font-medium text-foreground' : 'text-muted-foreground hover:bg-secondary/60 hover:text-foreground'
      } ${vertical ? 'w-full' : ''}`}
    >
      <Icon aria-hidden className={`h-3.5 w-3.5 shrink-0 ${active ? 'text-primary' : ''}`} />
      {tab.label}
      {active && (
        <span aria-hidden className={vertical ? 'absolute inset-y-1.5 left-0 w-[2px] rounded-full bg-primary' : 'absolute inset-x-2.5 bottom-0.5 h-[2px] rounded-full bg-primary'} />
      )}
    </Link>
  );
}

/**
 * The frame of every settings page. On wide screens a menu on the left lists every setting under its group, always
 * in view, with the page beside it; below lg the same links are one row that scrolls sideways above the page.
 */
export function SettingsFrame({ children }: { children: React.ReactNode }) {
  const pathname = usePathname() ?? '';
  const isActive = (tab: Tab) => pathname === tab.href || pathname.startsWith(`${tab.href}/`);
  return (
    <div className="lg:grid lg:grid-cols-[13rem_minmax(0,1fr)] lg:gap-8">
      {/* Phones and tablets: one sideways row. */}
      <nav aria-label="Settings" className="-mx-1 mb-5 overflow-x-auto border-b border-border px-1 pb-2.5 lg:hidden">
        <ul className="flex w-max items-center gap-1">
          {GROUPS.map((group, index) => (
            <React.Fragment key={group.label}>
              {index > 0 && <li aria-hidden className="mx-1.5 h-5 w-px shrink-0 bg-border" />}
              {group.tabs.map((tab) => <li key={tab.href} className="shrink-0"><TabLink tab={tab} active={isActive(tab)} vertical={false} /></li>)}
            </React.Fragment>
          ))}
        </ul>
      </nav>
      {/* Wide screens: the grouped menu stays in view beside the page. */}
      <nav aria-label="Settings" className="hidden lg:block">
        <div className="sticky top-20 space-y-5">
          {GROUPS.map((group) => (
            <div key={group.label}>
              <p className="mb-1 px-2.5 text-xs font-medium text-muted-foreground">{group.label}</p>
              <ul className="space-y-0.5">
                {group.tabs.map((tab) => <li key={tab.href}><TabLink tab={tab} active={isActive(tab)} vertical /></li>)}
              </ul>
            </div>
          ))}
        </div>
      </nav>
      <div className="min-w-0">{children}</div>
    </div>
  );
}
