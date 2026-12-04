'use client';

import React from 'react';
import Link from 'next/link';
import { usePathname } from 'next/navigation';

const ADMIN_TABS = [
  { href: '/admin', label: 'Overview' },
  { href: '/admin/users', label: 'People' },
  { href: '/admin/waitlist', label: 'Waitlist' },
  { href: '/admin/workspaces', label: 'Workspaces' },
  { href: '/admin/subscriptions', label: 'Revenue & plans' },
  { href: '/admin/operations', label: 'Clip processing' },
  { href: '/admin/support', label: 'Support' },
  { href: '/admin/security', label: 'Security & activity' },
  { href: '/admin/integrations', label: 'Connected services' },
];

export function AdminSubnav() {
  const pathname = usePathname();
  return (
    <nav aria-label="Admin sections" className="mb-6 flex flex-wrap gap-1.5 border-b border-border pb-3">
      {ADMIN_TABS.map((tab) => {
        const active = pathname === tab.href;
        return (
          <Link
            key={tab.href}
            href={tab.href}
            aria-current={active ? 'page' : undefined}
            className={`rounded-md px-3 py-1.5 text-xs font-medium transition-colors ${
              active
                ? 'bg-primary text-primary-foreground'
                : 'border border-border bg-card text-muted-foreground hover:text-foreground'
            }`}
          >
            {tab.label}
          </Link>
        );
      })}
    </nav>
  );
}
